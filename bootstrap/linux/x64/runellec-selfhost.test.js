'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const BOOT = path.join(REPO_ROOT, 'bootstrap');
const MODULE_BYTES_DIR = path.join(REPO_ROOT, 'compiler', 'experimental', 'module-bytes');
const STDLIB_DIR = path.join(REPO_ROOT, 'stdlib');
const DRIVER = path.join(__dirname, 'runellec-build.sh');
const RUNELLEC_SRC_PATH = path.join(__dirname, 'runellec.runelle');
const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };

const { profilePure } = require(path.join(REPO_ROOT, 'tools', 'profiler'));
const jc = require(path.join(MODULE_BYTES_DIR, 'json-corpus'));
const { validateElf, assertReadOnlyR13 } = require(path.join(MODULE_BYTES_DIR, 'linux-object-check'));

const FAULT_CODE = {
  Overflow: 2147483648n,
  Division: 2147483649n,
  Limit: 2147483650n,
  Bounds: 2147483651n,
};
const sha = b => createHash('sha256').update(b).digest('hex');

function encFrame(bytes) {
  const b = Buffer.alloc(264);
  b.writeUInt32LE(1, 0);
  b.writeUInt32LE(bytes.length, 4);
  Buffer.from(bytes).copy(b, 8);
  return b;
}

function runRaw(exe, input, wantStatus, cwd) {
  const r = spawnSync('/usr/bin/setpriv', ['--no-new-privs', '/usr/bin/prlimit',
    '--core=0', '--as=67108864', '--stack=2097152', '--cpu=5', '--fsize=262144', '--nofile=16', '--', exe],
    { cwd, env: { ...CLEAN_ENV, TMPDIR: cwd }, input, maxBuffer: 16 << 20, timeout: 15000 });
  if (r.error) throw r.error;
  assert.equal(r.stderr.length, 0, r.stderr.toString());
  assert.equal(r.status, wantStatus, `${exe} exited ${r.status}, want ${wantStatus}`);
  return r.stdout;
}

function buildStages(root, label, rcSrc, snapSrc, histSrc, seedJs, entrySrc, runtimeSrc) {
  const dir = path.join(root, label);
  fs.mkdirSync(dir);
  const env = { ...CLEAN_ENV, TMPDIR: dir };
  fs.writeFileSync(path.join(dir, 'entry.S'), entrySrc);
  fs.writeFileSync(path.join(dir, 'runtime.c'), runtimeSrc);
  execFileSync('cc', ['-c', 'entry.S', '-D__exit=_exit',
    ...['start', 'read', 'write', 'get', 'put', 'abort'].map(s => `-D_runelle_${s}=runelle_${s}`),
    '-o', 'entry.o'], { cwd: dir, env });
  execFileSync('cc', ['-O2', '-c', 'runtime.c', '-o', 'runtime.o'], { cwd: dir, env });
  const runtimeObj = path.join(dir, 'runtime.o');
  const entryObj = path.join(dir, 'entry.o');

  // Stage 0 seed (only step using Node).
  fs.writeFileSync(path.join(dir, 'seed.js'), seedJs);
  fs.writeFileSync(path.join(dir, 'hist.runelle'), histSrc);
  execFileSync(process.execPath, ['seed.js', 'hist.runelle', 'seed.bin'], { cwd: dir });
  const wrapLink = (name, raw) => {
    fs.writeFileSync(path.join(dir, name + '.raw'), raw);
    execFileSync('as', ['--64', '-o', name + '.o'], {
      cwd: dir, env,
      input: `.section .runelle,"ax",@progbits\n.globl _blobcode\n_blobcode:\n.incbin "${name}.raw"\n`,
    });
    execFileSync('cc', [runtimeObj, entryObj, name + '.o', '-Wl,-z,noexecstack', '-o', name], { cwd: dir, env });
    return path.join(dir, name);
  };
  const s0 = wrapLink('s0', fs.readFileSync(path.join(dir, 'seed.bin')));
  const hist = wrapLink('hist', runRaw(s0, histSrc, 0, dir));
  const s1 = wrapLink('s1', runRaw(hist, snapSrc, 0, dir));
  const s3 = wrapLink('s3', runRaw(s1, snapSrc, 0, dir));

  // Stages 1 -> 2 -> 3 of runellec: ZERO Node, ZERO Rust, ZERO GNU `as` in 2 & 3!
  const rc1Raw = runRaw(s3, rcSrc, 0, dir);
  const rc1 = wrapLink('rc1', rc1Raw);

  const rc2Obj = runRaw(rc1, rcSrc, 0, dir);
  const rc2ObjPath = path.join(dir, 'rc2.o');
  fs.writeFileSync(rc2ObjPath, rc2Obj);
  execFileSync('cc', [runtimeObj, entryObj, rc2ObjPath, '-Wl,-z,noexecstack', '-o', 'rc2'], { cwd: dir, env });
  const rc2Exe = path.join(dir, 'rc2');

  const rc3Obj = runRaw(rc2Exe, rcSrc, 0, dir);
  const rc3ObjPath = path.join(dir, 'rc3.o');
  fs.writeFileSync(rc3ObjPath, rc3Obj);
  execFileSync('cc', [runtimeObj, entryObj, rc3ObjPath, '-Wl,-z,noexecstack', '-o', 'rc3'], { cwd: dir, env });
  const rc3Exe = path.join(dir, 'rc3');

  const rc2Bin = fs.readFileSync(rc2Exe);
  const rc3Bin = fs.readFileSync(rc3Exe);
  assert(rc2Obj.equals(rc3Obj), 'runellec2.o !== runellec3.o');
  assert(rc2Bin.equals(rc3Bin), 'runellec2 !== runellec3');

  // Verify zero relocation records & non-exec stack.
  assert(!/R_X86_64_/.test(execFileSync('readelf', ['-rW', rc3ObjPath], { encoding: 'utf8', env })));
  assert.match(execFileSync('readelf', ['-lW', rc3Exe], { encoding: 'utf8', env }), /GNU_STACK.* RW /);

  return {
    dir, runtimeObj, entryObj, rc3Exe,
    digests: {
      rc1RawSha: sha(rc1Raw),
      rc2ObjSha: sha(rc2Obj),
      rc3ObjSha: sha(rc3Obj),
      rc2ExeSha: sha(rc2Bin),
      rc3ExeSha: sha(rc3Bin),
      rc1RawBytes: rc1Raw.length,
      rc3ObjBytes: rc3Obj.length,
      rc3ExeBytes: rc3Bin.length,
    },
  };
}

test('self-hosted runellec reaches bit-identical fixed point and compiles Mode A, Mode B stdlib, JSON, Parcel, geis, and all 11 fault programs',
  { skip: process.platform !== 'linux' || process.arch !== 'x64' }, () => {
    const rcSrc = fs.readFileSync(RUNELLEC_SRC_PATH);
    assert(rcSrc.length <= 65536, `runellec.runelle exceeds 65536 B: ${rcSrc.length}`);
    const snapSrc = fs.readFileSync(path.join(BOOT, 'compiler.runelle'));
    const histSrc = fs.readFileSync(path.join(BOOT, 'darwin', 'compiler-f8228236.runelle'));
    const seedJs = fs.readFileSync(path.join(BOOT, 'seed.js'));
    const entrySrc = Buffer.from(fs.readFileSync(path.join(BOOT, 'darwin', 'entry.S'), 'utf8').replace(/^\.endmacro$/gm, '.endm'));
    const runtimeSrc = fs.readFileSync(path.join(BOOT, 'darwin', 'runtime.c'));

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runellec-selfhost-'));
    try {
      // 1. Two independent clean builds proving runA === runB and rc2 === rc3.
      const runA = buildStages(tmp, 'runA', rcSrc, snapSrc, histSrc, seedJs, entrySrc, runtimeSrc);
      const runB = buildStages(tmp, 'runB', rcSrc, snapSrc, histSrc, seedJs, entrySrc, runtimeSrc);
      assert.deepEqual(runA.digests, runB.digests, 'runA and runB diverged!');

      const { rc3Exe, runtimeObj, entryObj } = runA;
      const cleanEnv = { ...CLEAN_ENV, TMPDIR: tmp };

      // 2. Mode A via runellec-build.sh under PATH=/usr/bin:/bin (comments, long idents, recursion, geis).
      const maSrcPath = path.join(tmp, 'modea.runelle');
      const maExePath = path.join(tmp, 'modea');
      const maObjPath = path.join(tmp, 'modea.o');
      fs.writeFileSync(maSrcPath, [
        '// Mode A self-hosting extensions: comments, long identifiers, geis',
        'system',
        'art factorial_checked_v1(n_value:Int)->Int {',
        '  geis lt(-1, n_value)',
        '  if eq(n_value, 0) {',
        '    put(0, 1)',
        '  } else {',
        '    put(0, mul(n_value, factorial_checked_v1(sub(n_value, 1))))',
        '  }',
        '  return get(0)',
        '}',
        'art main()->Int {',
        '  write(add(48, band(factorial_checked_v1(read()), 15)))',
        '  return 0',
        '}',
      ].join('\n'));
      execFileSync('/bin/sh', [DRIVER, '--runellec', rc3Exe, '--runtime-obj', runtimeObj, '--entry-obj', entryObj,
        '--in', maSrcPath, '--out', maExePath, '--emit-obj', maObjPath], { cwd: tmp, env: cleanEnv, timeout: 15000 });
      assert(!/R_X86_64_/.test(execFileSync('readelf', ['-rW', maObjPath], { encoding: 'utf8', env: cleanEnv })));
      assert.deepEqual(runRaw(maExePath, Buffer.from([3]), 0, tmp), Buffer.from('6')); // 3! = 6
      runRaw(maExePath, Buffer.from([13]), 3, tmp); // 13! overflows signed Int32 -> exit 3
      const maGeisPath = path.join(tmp, 'modea-geis.runelle');
      const maGeisExe = path.join(tmp, 'modea-geis');
      fs.writeFileSync(maGeisPath, 'system\n// geis guard\nart check_pos(x_val:Int)->Int { geis lt(0, x_val) return x_val }\nart main()->Int { write(add(64, check_pos(read()))) return 0 }\n');
      execFileSync('/bin/sh', [DRIVER, '--runellec', rc3Exe, '--runtime-obj', runtimeObj, '--entry-obj', entryObj,
        '--in', maGeisPath, '--out', maGeisExe], { cwd: tmp, env: cleanEnv, timeout: 15000 });
      assert.deepEqual(runRaw(maGeisExe, Buffer.from([1]), 0, tmp), Buffer.from('A'));
      runRaw(maGeisExe, Buffer.from([0]), 2, tmp); // geis traps with abort(2)!

      // 3. Mode A arithmetic overflow traps with exit 3.
      const maOvfPath = path.join(tmp, 'modea-ovf.runelle');
      const maOvfExe = path.join(tmp, 'modea-ovf');
      fs.writeFileSync(maOvfPath, 'system\nart main()->Int { return mul(-2147483648, -1) }\n');
      execFileSync('/bin/sh', [DRIVER, '--runellec', rc3Exe, '--runtime-obj', runtimeObj, '--entry-obj', entryObj,
        '--in', maOvfPath, '--out', maOvfExe], { cwd: tmp, env: cleanEnv, timeout: 15000 });
      runRaw(maOvfExe, Buffer.alloc(0), 3, tmp);

      // 4. Compile host_bench.c once for verifying all Mode B ELF64 objects.
      const hostO = path.join(tmp, 'host_bench.o');
      execFileSync('gcc', ['-std=c11', '-Wall', '-Werror', '-O2', '-c', path.join(MODULE_BYTES_DIR, 'bench', 'host_bench.c'), '-o', hostO], { env: cleanEnv });

      function verifyModeB(label, libPaths, entrySrc, jobs, { noIdiv = false, noCall = false, maxLenChk = Infinity, minJmpRcx = 0 } = {}) {
        const entryPath = path.join(tmp, `${label}-entry.runelle`);
        const objPath = path.join(tmp, `${label}.o`);
        const exePath = path.join(tmp, label);
        fs.writeFileSync(entryPath, entrySrc);
        execFileSync('/bin/sh', [
          DRIVER, '--runellec', rc3Exe,
          ...libPaths.flatMap(p => ['--lib', p]),
          '--in', entryPath, '--emit-obj', objPath,
        ], { cwd: tmp, env: cleanEnv, timeout: 15000 });
        const obj = fs.readFileSync(objPath);
        validateElf(obj, obj.subarray(496));
        const dis = execFileSync('objdump', ['-d', '-M', 'intel', objPath], { encoding: 'utf8', env: cleanEnv });
        assertReadOnlyR13(dis);
        if (noIdiv) assert(!/\bidiv\b/.test(dis), `${label} must emit zero idiv instructions`);
        if (noCall) assert(!/\bcall\b/.test(dis), `${label} must emit zero call instructions`);
        if (maxLenChk < Infinity) {
          const lc = (dis.match(/\[r13\+0x4\]/g) || []).length;
          assert(lc <= maxLenChk, `${label} expected <= ${maxLenChk} [r13+4] checks, got ${lc}`);
        }
        if (minJmpRcx > 0) {
          const jr = (dis.match(/jmp\s+rcx/g) || []).length;
          assert(jr >= minJmpRcx, `${label} expected >= ${minJmpRcx} jmp rcx jump tables, got ${jr}`);
        }
        execFileSync('gcc', [hostO, objPath, '-Wl,-z,noexecstack', '-o', exePath], { env: cleanEnv });

        const batch = Buffer.alloc(4 + jobs.length * 268);
        batch.writeUInt32LE(jobs.length, 0);
        jobs.forEach((j, i) => {
          batch.writeUInt32LE(j.fuel >>> 0, 4 + i * 268);
          encFrame(j.bytes).copy(batch, 8 + i * 268);
        });
        const bPath = path.join(tmp, `${label}.bin`);
        const dPath = path.join(tmp, `${label}.out`);
        fs.writeFileSync(bPath, batch);
        execFileSync(exePath, [bPath, '1', dPath], { env: cleanEnv, timeout: 15000 });
        const out = fs.readFileSync(dPath);
        assert.equal(out.length, jobs.length * 16);
        for (let i = 0; i < jobs.length; i++) {
          const val = out.readBigInt64LE(i * 16);
          const rem = out.readBigUInt64LE(i * 16 + 8);
          assert.equal(val, jobs[i].wantVal, `${label} value mismatch at ${jobs[i].name}: got ${val}, want ${jobs[i].wantVal}`);
          if (jobs[i].wantRem !== undefined) {
            assert.equal(rem, jobs[i].wantRem, `${label} fuel mismatch at ${jobs[i].name}: got ${rem}, want ${jobs[i].wantRem}`);
          }
        }
      }

      const toJobs = (entry, libPaths, inputs, fuels = [10000]) => {
        const sources = libPaths.map(p => fs.readFileSync(p, 'utf8'));
        const jobs = [];
        for (const [idx, bytes] of inputs.entries()) {
          for (const fuel of fuels) {
            const p = profilePure(entry, { sources, input: bytes, maxFuel: fuel, maxTraceEvents: 0 });
            jobs.push({
              name: `${idx}@${fuel}`,
              bytes,
              fuel,
              wantVal: p.fault ? FAULT_CODE[p.fault.code] : BigInt(typeof p.value === 'boolean' ? (p.value ? 1 : 0) : p.value),
              wantRem: BigInt(p.fuel.remaining),
            });
          }
        }
        return jobs;
      };

      // 5. Unchanged stdlib/json.runelle + STREAMING_JSON_ENTRY (103 corpus docs + exhaustive 0..250 fuel sweep, zero idiv/call).
      const jsonJobs = jc.JSON_CORPUS.map(tc => {
        const p = profilePure(jc.STREAMING_JSON_ENTRY, { sources: [jc.STDLIB_JSON], input: tc.bytes, maxFuel: 10000, maxTraceEvents: 0 });
        return { name: tc.name, bytes: tc.bytes, fuel: 10000, wantVal: p.fault ? FAULT_CODE[p.fault.code] : BigInt(p.value ? 1 : 0), wantRem: BigInt(p.fuel.remaining) };
      });
      verifyModeB('json', [jc.STDLIB_JSON_PATH], jc.STREAMING_JSON_ENTRY, jsonJobs, { noIdiv: true, noCall: true, maxLenChk: 1, minJmpRcx: 5 });

      const jsonCuts = [];
      for (const tc of [jc.JSON_CORPUS[0], jc.JSON_CORPUS[2], jc.JSON_CORPUS[10], jc.JSON_CORPUS[35], jc.JSON_CORPUS[79]]) {
        const full = profilePure(jc.STREAMING_JSON_ENTRY, { sources: [jc.STDLIB_JSON], input: tc.bytes, maxFuel: 10000, maxTraceEvents: 0 });
        const used = 10000 - full.fuel.remaining;
        const fuels = new Set();
        for (let f = 0; f <= 250; f++) fuels.add(f);
        for (const f of [used - 1, used, used + 1]) if (f >= 0) fuels.add(f);
        for (const f of fuels) {
          const p = profilePure(jc.STREAMING_JSON_ENTRY, { sources: [jc.STDLIB_JSON], input: tc.bytes, maxFuel: f, maxTraceEvents: 0 });
          jsonCuts.push({ name: `${tc.name}@${f}`, bytes: tc.bytes, fuel: f, wantVal: p.fault ? FAULT_CODE[p.fault.code] : BigInt(p.value ? 1 : 0), wantRem: BigInt(p.fuel.remaining) });
        }
      }
      verifyModeB('json-cuts', [jc.STDLIB_JSON_PATH], jc.STREAMING_JSON_ENTRY, jsonCuts, { noIdiv: true, noCall: true, maxLenChk: 1, minJmpRcx: 5 });

      // 6. SYNTHETIC_PARCEL (1,025 vectors + exhaustive 0..250 fuel sweep, zero idiv/call, 1 lenChk).
      const parcelLibs = jc.SYNTHETIC_PARCEL.libs.map((src, i) => {
        const p = path.join(tmp, `parcel-lib-${i}.runelle`);
        fs.writeFileSync(p, src);
        return p;
      });
      const pInputs = [];
      for (let n = 0; n <= 256; n++) pInputs.push(new Uint8Array(n).fill(255));
      const sample = Uint8Array.of(13, 34, 7);
      for (let i = 0; i < 3; i++) for (let b = 0; b <= 255; b++) { const c = sample.slice(); c[i] = b; pInputs.push(c); }
      verifyModeB('parcel', parcelLibs, jc.SYNTHETIC_PARCEL.entry, toJobs(jc.SYNTHETIC_PARCEL.entry, parcelLibs, pInputs), { noIdiv: true, noCall: true, maxLenChk: 1 });
      const parcelFuels = Array.from({ length: 251 }, (_, i) => i);
      verifyModeB('parcel-cuts', parcelLibs, jc.SYNTHETIC_PARCEL.entry,
        toJobs(jc.SYNTHETIC_PARCEL.entry, parcelLibs, [Uint8Array.of(13, 34, 7), Uint8Array.of(1, 2), Uint8Array.of()], parcelFuels),
        { noIdiv: true, noCall: true, maxLenChk: 1 });

      // 7. All 9/9 unchanged stdlib modules (json above + csv, utf8, bounds, scalar, ascii, decimal, math 22 exports, signed 4 exports).
      const lib = name => path.join(STDLIB_DIR, `${name}.runelle`);
      const stdCases = [
        ['csv', [lib('csv')], 'program input Bytes import csv.csv_init import csv.csv_step import csv.csv_finish fn st(s:Int,i:Int)->Int { return if lt(s,0) { s } else { csv_step(s,byte(input(),i)) } } return csv_finish(repeat(length(input()),csv_init(),st))',
          ['a,b,c', '"a,b",c', 'a\r\nb', '"unterm', 'a"b', ''].map(s => Buffer.from(s))],
        ['utf8', [lib('utf8')], 'program input Bytes import utf8.utf8_init import utf8.utf8_step import utf8.utf8_finish fn st(s:Int,i:Int)->Int { return if lt(s,0) { s } else { utf8_step(s,byte(input(),i)) } } return utf8_finish(repeat(length(input()),utf8_init(),st))',
          [Buffer.from('hi'), Buffer.from([0xc3, 0xa9]), Buffer.from([0xf0, 0x9f, 0x98, 0x80]), Buffer.from([0xc0, 0xaf]), Buffer.from([0xed, 0xa0, 0x80]), Buffer.from([0xe2, 0x82])]],
        ['bounds', [lib('bounds')], 'program input Bytes import bounds.validIndex import bounds.validSpan return if validIndex(byte(input(),0),length(input())) { if validSpan(1,2,length(input())) { 1 } else { 2 } } else { 0 }',
          [Buffer.from([1, 2, 3]), Buffer.from([0, 1]), Buffer.from([5, 1, 2])]],
        ['scalar', [lib('scalar')], 'program input Bytes import scalar.minimum import scalar.maximum import scalar.absolute import scalar.remainder return add(add(minimum(byte(input(),0),byte(input(),1)),maximum(byte(input(),0),byte(input(),1))),add(absolute(sub(0,byte(input(),0))),remainder(byte(input(),0),byte(input(),1))))',
          [Buffer.from([17, 5]), Buffer.from([3, 10]), Buffer.from([255, 7])]],
        ['ascii', [lib('ascii'), lib('bounds')], 'program input Bytes import ascii.isDigit import ascii.isAlpha import ascii.isSpace import ascii.isIdentStart import ascii.isIdentContinue return add(add(if isDigit(byte(input(),0)) { 1 } else { 0 },if isAlpha(byte(input(),0)) { 2 } else { 0 }),add(if isSpace(byte(input(),0)) { 4 } else { 0 },if isIdentContinue(byte(input(),0)) { 8 } else { 0 }))',
          ['0', 'a', 'Z', '_', ' ', '!', '\t'].map(s => Buffer.from(s))],
        ['decimal', [lib('decimal'), lib('ascii'), lib('bounds'), lib('scalar')], 'program input Bytes import decimal.appendDecimal import decimal.decodeDigit fn st(s:Int,i:Int)->Int { return appendDecimal(s,byte(input(),i),false) } return add(repeat(length(input()),0,st),decodeDigit(byte(input(),0)))',
          ['0', '42', '12345', '9x'].map(s => Buffer.from(s))],
      ];
      for (const [name, libs, entry, inputs] of stdCases) {
        verifyModeB(`std-${name}`, libs, entry, toJobs(entry, libs, inputs));
      }

      const encMath = (op, a = 0, b = 0, c = 0) => Uint8Array.of(op, a + 128, b + 128, c + 128);
      const mathEntry = [
        'program input Bytes',
        'import math.is_valid_range import math.min_int import math.max_int import math.abs_checked import math.sign_int',
        'import math.clamp_int import math.rem_int import math.gcd_int import math.pow_checked',
        'import math.min import math.max import math.abs import math.clamp import math.rem import math.gcd',
        'import math.lcm import math.pow import math.isqrt import math.fixedAdd import math.fixedSub import math.fixedMul import math.fixedDiv',
        'fn dispatchA(op:Int,a:Int,b:Int,c:Int)->Int { return if eq(op,0) { if is_valid_range(a,b) { 1 } else { 0 } } else { if eq(op,1) { min_int(a,b) } else { if eq(op,2) { max_int(a,b) } else { if eq(op,3) { abs_checked(a) } else { if eq(op,4) { sign_int(a) } else { if eq(op,5) { clamp_int(a,b,c) } else { if eq(op,6) { rem_int(a,b) } else { if eq(op,7) { gcd_int(a,b) } else { if eq(op,8) { pow_checked(a,b) } else { if eq(op,9) { min(a,b) } else { max(a,b) } } } } } } } } } } }',
        'fn dispatchB(op:Int,a:Int,b:Int,c:Int)->Int { return if eq(op,11) { abs(a) } else { if eq(op,12) { clamp(a,b,c) } else { if eq(op,13) { rem(a,b) } else { if eq(op,14) { gcd(a,b) } else { if eq(op,15) { lcm(a,b) } else { if eq(op,16) { pow(a,b) } else { if eq(op,17) { isqrt(a) } else { if eq(op,18) { fixedAdd(a,b) } else { if eq(op,19) { fixedSub(a,b) } else { if eq(op,20) { fixedMul(a,b,c) } else { fixedDiv(a,b,c) } } } } } } } } } } }',
        'fn dispatch(op:Int,a:Int,b:Int,c:Int)->Int { return if lt(op,11) { dispatchA(op,a,b,c) } else { dispatchB(op,a,b,c) } }',
        'return if lt(length(input()),4) { -999 } else { dispatch(byte(input(),0),sub(byte(input(),1),128),sub(byte(input(),2),128),sub(byte(input(),3),128)) }',
      ].join('\n');
      const mathInputs = [
        Uint8Array.of(1, 2), encMath(0, -5, 10), encMath(0, 10, -5), encMath(1, -12, 7), encMath(2, -12, 7),
        encMath(3, -42), encMath(4, -5), encMath(4, 0), encMath(4, 9), encMath(5, 5, 0, 10), encMath(5, 5, 10, 0),
        encMath(6, -17, 5), encMath(6, 7, 0), encMath(7, -48, 18), encMath(8, 3, 5), encMath(8, -1, 7),
        encMath(8, 2, -3), encMath(8, 2, 32), encMath(8, 10, 10), encMath(9, 12, -3), encMath(10, 12, -3),
        encMath(11, -128), encMath(12, 15, 0, 10), encMath(12, 5, 10, 0), encMath(13, -128, -1), encMath(14, 100, -75),
        encMath(15, 12, 18), encMath(15, 0, 18), encMath(16, 3, 10), encMath(16, 3, -1), encMath(17, -1),
        encMath(17, 0), encMath(17, 1), encMath(17, 121), encMath(17, 127), encMath(18, 100, -35),
        encMath(19, 100, -35), encMath(20, 100, 50, 2), encMath(20, 10, 10, 10), encMath(21, 100, 5, 2), encMath(21, 10, 0, 2),
      ];
      verifyModeB('std-math', [lib('math')], mathEntry, toJobs(mathEntry, [lib('math')], mathInputs));

      const encSigned = (op, a = 0, b = 0) => Uint8Array.of(op, a + 128, b + 128);
      const signedLibs = [lib('signed'), lib('decimal'), lib('ascii'), lib('bounds'), lib('scalar')];
      const signedEntry = [
        'program input Bytes import signed.parseByte import signed.finishDecimal import signed.decimalWidth import signed.decimalByte',
        'fn dispatch(op:Int,a:Int,b:Int)->Int { return if eq(op,0) { parseByte(a,b) } else { if eq(op,1) { finishDecimal(a,lt(b,0)) } else { if eq(op,2) { decimalWidth(a) } else { decimalByte(a,b) } } } }',
        'return if lt(length(input()),3) { -999 } else { dispatch(byte(input(),0),sub(byte(input(),1),128),sub(byte(input(),2),128)) }',
      ].join('\n');
      const signedInputs = [
        Uint8Array.of(0, 1), encSigned(0, -1, 48), encSigned(0, -12, 53), encSigned(0, -1, 65), encSigned(0, 1, 50),
        encSigned(1, -42, -1), encSigned(1, -42, 0), encSigned(2, 0), encSigned(2, 123), encSigned(2, -123),
        encSigned(3, -123, 0), encSigned(3, -123, 1), encSigned(3, -123, 2), encSigned(3, -123, 3), encSigned(3, -123, 4),
        encSigned(3, 0, 0), encSigned(3, 42, 0), encSigned(3, 42, 1),
      ];
      verifyModeB('std-signed', signedLibs, signedEntry, toJobs(signedEntry, signedLibs, signedInputs), { noIdiv: true });

      // 8. Optimization & SROA edge fixtures (jump tables + nested switch, short-circuit/hoist, rem2, struct/form SROA).
      const fuel40 = Array.from({ length: 41 }, (_, i) => i);
      const swNested = 'program input Bytes fn q(b:Int)->Int { return if eq(b,34) { 3 } else { if eq(b,35) { 0 } else { if eq(b,36) { 4 } else { -1 } } } } fn f(s:Int,b:Int)->Int { return if eq(s,1) { q(b) } else { if eq(s,2) { add(q(b),10) } else { if eq(s,3) { 30 } else { -2 } } } } return f(byte(input(),0),byte(input(),1))';
      verifyModeB('edge-sw-nested', [], swNested,
        toJobs(swNested, [], [Buffer.from([1, 34]), Buffer.from([1, 35]), Buffer.from([2, 36]), Buffer.from([3, 0]), Buffer.from([9, 34])], fuel40),
        { minJmpRcx: 2, noIdiv: true, noCall: true });

      const swWide = 'program input Bytes fn f(c:Int)->Int { return if eq(c,1) { 10 } else { if eq(c,5) { 20 } else { if eq(c,10) { 30 } else { 40 } } } } return f(byte(input(),0))';
      verifyModeB('edge-sw-wide', [], swWide, toJobs(swWide, [], [Buffer.from([1]), Buffer.from([5]), Buffer.from([10]), Buffer.from([2])]), { noIdiv: true });

      const scHoist = 'program input Bytes fn isw(b:Int)->Bool { return if eq(b,32) { true } else { if eq(b,10) { true } else { if eq(b,13) { true } else { eq(b,9) } } } } return if isw(byte(input(),0)) { 11 } else { 22 }';
      verifyModeB('edge-sc-hoist', [], scHoist,
        toJobs(scHoist, [], [Buffer.from(' '), Buffer.from('\n'), Buffer.from('\r'), Buffer.from('\t'), Buffer.from('x')], fuel40),
        { noIdiv: true, noCall: true });

      const rem2Prog = 'program input Bytes fn r2(x:Int)->Int { return sub(x,mul(div(x,2),2)) } return if eq(r2(sub(byte(input(),0),128)),1) { 1 } else { 0 }';
      verifyModeB('edge-rem2', [], rem2Prog,
        toJobs(rem2Prog, [], [Buffer.from([128]), Buffer.from([129]), Buffer.from([127]), Buffer.from([126]), Buffer.from([0]), Buffer.from([255])]),
        { noIdiv: true, noCall: true });

      const sroaForm = 'system input Bytes form Pair(a:Int,b:Int) art step(p:Pair,i:Int)->Pair { return if eq(i,2) { p } else { Pair(add(p.a,i),add(p.b,1)) } } return add(repeat(byte(input(),0),Pair(byte(input(),1),10),step).a,repeat(byte(input(),0),Pair(byte(input(),1),10),step).b)';
      verifyModeB('edge-sroa-form', [], sroaForm,
        toJobs(sroaForm, [], [Buffer.from([0, 5]), Buffer.from([3, 7]), Buffer.from([5, 1])], Array.from({ length: 51 }, (_, i) => i)),
        { noIdiv: true });

      // 9. Mode B spell-syntax geis guard program (passing + trapping).
      const geisEntry = 'system input Bytes art checked(v:Int)->Int { geis lt(0, v) return add(v, 10) } return checked(byte(input(), 0))';
      verifyModeB('geis-b', [], geisEntry, [
        { name: 'pass', bytes: Buffer.from([5]), fuel: 10000, wantVal: 15n },
        { name: 'trap', bytes: Buffer.from([0]), fuel: 10000, wantVal: FAULT_CODE.Limit },
      ]);

      // 10. All 11 fault programs (exact value + exact remaining fuel).
      for (const fp of jc.FAULT_PROGRAMS) {
        const libPaths = fp.libs.map((src, i) => {
          const p = path.join(tmp, `flt-${fp.name}-${i}.runelle`);
          fs.writeFileSync(p, src);
          return p;
        });
        verifyModeB(`flt-${fp.name}`, libPaths, fp.entry, toJobs(fp.entry, libPaths, [fp.input]));
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
