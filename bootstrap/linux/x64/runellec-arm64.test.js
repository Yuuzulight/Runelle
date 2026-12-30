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
const MODULE_BYTES_DIR = path.join(REPO_ROOT, 'compiler/experimental/module-bytes');
const STDLIB_DIR = path.join(REPO_ROOT, 'stdlib');
const ARM64_SRC_PATH = path.join(__dirname, 'runellec-arm64.runelle');
const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };

const { profilePure } = require(path.join(REPO_ROOT, 'tools/profiler'));
const mb = require(path.join(MODULE_BYTES_DIR, 'index'));
const { validateArm64MachO, validateArm64Elf, CPU_TYPE_ARM64, EM_AARCH64 } = require(path.join(MODULE_BYTES_DIR, 'arm64-target'));
const { executeArm64 } = require(path.join(MODULE_BYTES_DIR, 'arm64-decode'));
const jc = require(path.join(MODULE_BYTES_DIR, 'json-corpus'));

const sha = b => createHash('sha256').update(b).digest('hex');

function runRaw(exe, input, wantStatus, cwd) {
  const r = spawnSync('/usr/bin/setpriv', ['--no-new-privs', '/usr/bin/prlimit',
    '--core=0', '--as=67108864', '--stack=2097152', '--cpu=5', '--fsize=262144', '--nofile=16', '--', exe],
    { cwd, env: { ...CLEAN_ENV, TMPDIR: cwd }, input, maxBuffer: 16 << 20, timeout: 15000 });
  if (r.error) throw r.error;
  assert.equal(r.stderr.length, 0, r.stderr.toString());
  assert.equal(r.status, wantStatus, `${exe} exited ${r.status}, want ${wantStatus}`);
  return r.stdout;
}

function buildArm64Compiler(root, label, armSrc, snapSrc, histSrc, seedJs, entrySrc, runtimeSrc) {
  const dir = path.join(root, label);
  fs.mkdirSync(dir);
  const env = { ...CLEAN_ENV, TMPDIR: dir };
  fs.writeFileSync(path.join(dir, 'entry.S'), entrySrc);
  fs.writeFileSync(path.join(dir, 'runtime.c'), runtimeSrc);
  execFileSync('cc', ['-c', 'entry.S', '-D__exit=_exit',
    ...['start', 'read', 'write', 'get', 'put', 'abort'].map(s => `-D_runelle_${s}=runelle_${s}`),
    '-o', 'entry.o'], { cwd: dir, env, timeout: 15000 });
  execFileSync('cc', ['-O2', '-c', 'runtime.c', '-o', 'runtime.o'], { cwd: dir, env, timeout: 15000 });
  const runtimeObj = path.join(dir, 'runtime.o');
  const entryObj = path.join(dir, 'entry.o');

  // Stage 0 seed (only step using Node) -> stage3 (#219).
  fs.writeFileSync(path.join(dir, 'seed.js'), seedJs);
  fs.writeFileSync(path.join(dir, 'hist.runelle'), histSrc);
  execFileSync(process.execPath, ['seed.js', 'hist.runelle', 'seed.bin'], { cwd: dir, timeout: 15000 });
  const wrapLink = (name, raw) => {
    fs.writeFileSync(path.join(dir, name + '.raw'), raw);
    execFileSync('as', ['--64', '-o', name + '.o'], {
      cwd: dir, env, timeout: 15000,
      input: `.section .runelle,"ax",@progbits\n.globl _blobcode\n_blobcode:\n.incbin "${name}.raw"\n`,
    });
    execFileSync('cc', [runtimeObj, entryObj, name + '.o', '-Wl,-z,noexecstack', '-o', name], { cwd: dir, env, timeout: 15000 });
    return path.join(dir, name);
  };
  const s0 = wrapLink('s0', fs.readFileSync(path.join(dir, 'seed.bin')));
  const hist = wrapLink('hist', runRaw(s0, histSrc, 0, dir));
  const s1 = wrapLink('s1', runRaw(hist, snapSrc, 0, dir));
  const s3 = wrapLink('s3', runRaw(s1, snapSrc, 0, dir));

  // Stage 1: stage3 (#219) compiles runellec-arm64.runelle under PATH=/usr/bin:/bin (ZERO JS/Rust).
  const rc1Raw = runRaw(s3, armSrc, 0, dir);
  const rc1Exe = wrapLink('rc_arm64_1', rc1Raw);

  // Stages 2 -> 3: runellec-arm64 self-emits ELF64 .o directly (ZERO JS, ZERO Rust, ZERO GNU `as`)!
  const rc2Obj = runRaw(rc1Exe, armSrc, 0, dir);
  const rc2ObjPath = path.join(dir, 'rc_arm64_2.o');
  fs.writeFileSync(rc2ObjPath, rc2Obj);
  execFileSync('cc', [runtimeObj, entryObj, rc2ObjPath, '-Wl,-z,noexecstack', '-o', 'rc_arm64_2'], { cwd: dir, env, timeout: 15000 });
  const rc2Exe = path.join(dir, 'rc_arm64_2');

  const rc3Obj = runRaw(rc2Exe, armSrc, 0, dir);
  const rc3ObjPath = path.join(dir, 'rc_arm64_3.o');
  fs.writeFileSync(rc3ObjPath, rc3Obj);
  execFileSync('cc', [runtimeObj, entryObj, rc3ObjPath, '-Wl,-z,noexecstack', '-o', 'rc_arm64_3'], { cwd: dir, env, timeout: 15000 });
  const rc3Exe = path.join(dir, 'rc_arm64_3');

  const rc2Bin = fs.readFileSync(rc2Exe);
  const rc3Bin = fs.readFileSync(rc3Exe);
  assert(rc2Obj.equals(rc3Obj), 'rc_arm64_2.o !== rc_arm64_3.o');
  assert(rc2Bin.equals(rc3Bin), 'rc_arm64_2 !== rc_arm64_3');
  assert(!/R_X86_64_/.test(execFileSync('readelf', ['-rW', rc3ObjPath], { encoding: 'utf8', env, timeout: 15000 })));
  assert.match(execFileSync('readelf', ['-lW', rc3Exe], { encoding: 'utf8', env, timeout: 15000 }), /GNU_STACK.* RW /);

  return {
    dir, rc1Exe, rc3Exe,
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

function extractMachoText(obj) {
  const sec = 32 + 72;
  const textSize = Number(obj.readBigUInt64LE(sec + 40));
  const textOff = obj.readUInt32LE(sec + 48);
  return obj.subarray(textOff, textOff + textSize);
}

function extractElfText(obj) {
  const textSize = Number(obj.readBigUInt64LE(64 + 64 + 32));
  return obj.subarray(496, 496 + textSize);
}

function expectedFromPure(p) {
  if (p.fault) {
    const code = { Overflow: 0x80000000n, Division: 0x80000001n, Limit: 0x80000002n, Bounds: 0x80000003n }[p.fault.code];
    return { ok: false, fault: p.fault.code, raw: code, remaining: p.fuel.remaining };
  }
  const raw = BigInt(typeof p.value === 'boolean' ? (p.value ? 1 : 0) : p.value);
  return { ok: true, value: p.value, raw, remaining: p.fuel.remaining };
}

test('self-hosted runellec-arm64 reaches fixed point and achieves 1,723/1,723 AArch64 emulator parity + full stdlib & geis',
  { skip: process.platform !== 'linux' || process.arch !== 'x64' }, () => {
    const armSrc = fs.readFileSync(ARM64_SRC_PATH);
    assert(armSrc.length <= 65536, `runellec-arm64.runelle exceeds 65536 B: ${armSrc.length}`);
    const snapSrc = fs.readFileSync(path.join(BOOT, 'compiler.runelle'));
    const histSrc = fs.readFileSync(path.join(BOOT, 'darwin', 'compiler-f8228236.runelle'));
    const seedJs = fs.readFileSync(path.join(BOOT, 'seed.js'));
    const entrySrc = Buffer.from(fs.readFileSync(path.join(BOOT, 'darwin', 'entry.S'), 'utf8').replace(/^\.endmacro$/gm, '.endm'));
    const runtimeSrc = fs.readFileSync(path.join(BOOT, 'darwin', 'runtime.c'));

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runellec-arm64-'));
    try {
      // 1. Two independent clean builds proving runA === runB and rc_arm64_2 === rc_arm64_3.
      const runA = buildArm64Compiler(tmp, 'runA', armSrc, snapSrc, histSrc, seedJs, entrySrc, runtimeSrc);
      const runB = buildArm64Compiler(tmp, 'runB', armSrc, snapSrc, histSrc, seedJs, entrySrc, runtimeSrc);
      assert.deepEqual(runA.digests, runB.digests, 'runA and runB diverged!');

      const { rc1Exe, rc3Exe } = runA;
      const stats = {};

      function compileArm64Self(label, entry, libs) {
        const combined = [...libs, entry].join('\n') + '\n';
        const machoObj = runRaw(rc3Exe, combined, 0, tmp);
        const elfObj = runRaw(rc3Exe, '// target: arm64-elf\n' + combined, 0, tmp);
        const explicitMacho = runRaw(rc3Exe, '// target: arm64-macho\n' + combined, 0, tmp);
        assert(machoObj.equals(explicitMacho), `${label}: explicit arm64-macho differs from default`);

        // Confirm stage3-compiled rc1Exe emits bit-identical Mach-O and ELF64 .o!
        if (label === 'json' || label === 'parcel') {
          assert(runRaw(rc1Exe, combined, 0, tmp).equals(machoObj), `${label}: rc1 vs rc3 Mach-O mismatch`);
          assert(runRaw(rc1Exe, '// target: arm64-elf\n' + combined, 0, tmp).equals(elfObj), `${label}: rc1 vs rc3 ELF64 mismatch`);
        }

        const machoText = extractMachoText(machoObj);
        const elfText = extractElfText(elfObj);
        assert(machoText.equals(elfText), `${label}: Mach-O and ELF64 .text differ`);

        const mInfo = validateArm64MachO(machoObj, machoText);
        const eInfo = validateArm64Elf(elfObj, elfText);
        assert.equal(mInfo.cputype, CPU_TYPE_ARM64);
        assert.equal(mInfo.symbol, '_runelle_bytes');
        assert.equal(mInfo.relocations, 0);
        assert.equal(eInfo.machine, EM_AARCH64);
        assert.equal(eInfo.symbol, 'runelle_bytes');
        assert.equal(eInfo.relocations, 0);

        if (label === 'json' || label === 'parcel') {
          const elfPath = path.join(tmp, `${label}.arm64.o`);
          fs.writeFileSync(elfPath, elfObj);
          const eh = execFileSync('readelf', ['-h', '-S', '-s', '-rW', elfPath], { encoding: 'utf8', env: { ...CLEAN_ENV, TMPDIR: tmp }, timeout: 15000 });
          assert.match(eh, /Machine:\s+AArch64/);
          assert.match(eh, /Type:\s+REL/);
          assert.match(eh, /\.note\.GNU-stack/);
          assert.match(eh, /FUNC\s+GLOBAL\s+DEFAULT\s+1\s+runelle_bytes/);
          assert.match(eh, /There are no relocations in this file\./);
        }

        stats[label] = {
          textBytes: machoText.length,
          machoBytes: machoObj.length,
          elfBytes: elfObj.length,
        };
        return { text: machoText, machoObj, elfObj };
      }

      // 2. Core 1,723/1,723 parity suite (exact same 614 json + 66 faults + 1,043 parcel vectors as arm64-target.test.js).
      function verifySuiteVsWasm(name, entry, libs, jobs) {
        const { text } = compileArm64Self(name, entry, libs);
        const wasm = mb.bindWasmModuleBytes(entry, libs);
        const retType = mb.lowerModuleBytes(entry, libs).frames.at(-1).type;
        for (const job of jobs) {
          const arm = executeArm64(text, job.fuel, job.frame, retType);
          const w = wasm.executeFrame(job.frame, job.fuel);
          assert.deepEqual(arm, w, `${name} ${job.label}: selfhost arm64 vs wasm`);
        }
        return jobs.length;
      }

      let coreTotal = 0;

      // 2a. Streaming JSON (614 observations)
      const jsonJobs = [];
      for (const tc of jc.JSON_CORPUS) {
        const frame = mb.encodeFrame(tc.bytes);
        const full = profilePure(jc.STREAMING_JSON_ENTRY, { sources: [jc.STDLIB_JSON], input: tc.bytes, maxFuel: 10000, maxTraceEvents: 0 });
        const used = full.fuel.used;
        const fuels = [...new Set([0, Math.max(0, used - 1), used, Math.min(10000, used + 1), 10000, 10001])];
        for (const fuel of fuels) jsonJobs.push({ label: `${tc.name}@${fuel}`, frame, fuel });
      }
      const jsonCount = verifySuiteVsWasm('json', jc.STREAMING_JSON_ENTRY, [jc.STDLIB_JSON], jsonJobs);
      assert.equal(jsonCount, 614);
      coreTotal += jsonCount;

      // 2b. All 11 FAULT_PROGRAMS (66 observations)
      let faultCount = 0;
      for (const fp of jc.FAULT_PROGRAMS) {
        const frame = mb.encodeFrame(fp.input);
        const full = profilePure(fp.entry, { sources: fp.libs, input: fp.input, maxFuel: 10000, maxTraceEvents: 0 });
        const used = full.fuel.used;
        const fuels = [...new Set([0, Math.max(0, used - 1), used, Math.min(10000, used + 1), 10000, 10001])];
        faultCount += verifySuiteVsWasm('fault:' + fp.name, fp.entry, fp.libs,
          fuels.map(fuel => ({ label: `${fp.name}@${fuel}`, frame, fuel })));
      }
      assert.equal(faultCount, 66);
      coreTotal += faultCount;

      // 2c. Synthetic parcel (1,043 observations)
      const parcelJobs = [];
      for (let n = 0; n <= 256; n++) {
        parcelJobs.push({ label: `len-${n}`, frame: mb.encodeFrame(new Uint8Array(n).fill(255)), fuel: 10000 });
      }
      const sample = Uint8Array.of(13, 34, 7);
      for (let i = 0; i < 3; i++) {
        for (let b = 0; b <= 255; b++) {
          const inp = sample.slice();
          inp[i] = b;
          parcelJobs.push({ label: `sub-${i}-${b}`, frame: mb.encodeFrame(inp), fuel: 10000 });
        }
      }
      for (const fuel of [0, 5, 6, 7, 63, 64, 65, 10000, 10001]) {
        parcelJobs.push({ label: `sample@${fuel}`, frame: mb.encodeFrame(sample), fuel });
        parcelJobs.push({ label: `empty@${fuel}`, frame: mb.encodeFrame(new Uint8Array(0)), fuel });
      }
      const parcelCount = verifySuiteVsWasm('parcel', jc.SYNTHETIC_PARCEL.entry, jc.SYNTHETIC_PARCEL.libs, parcelJobs);
      assert.equal(parcelCount, 1043);
      coreTotal += parcelCount;
      assert.equal(coreTotal, 1723);

      // 3. Unchanged stdlib modules: csv, utf8, bounds, scalar, ascii, decimal.
      const readStd = name => fs.readFileSync(path.join(STDLIB_DIR, `${name}.runelle`), 'utf8');
      const stdCases = [
        ['csv', [readStd('csv')], 'Bool',
          'program input Bytes import csv.csv_init import csv.csv_step import csv.csv_finish fn st(s:Int,i:Int)->Int { return if lt(s,0) { s } else { csv_step(s,byte(input(),i)) } } return csv_finish(repeat(length(input()),csv_init(),st))',
          ['a,b,c', '"a,b",c', 'a\r\nb', '"unterm', 'a"b', ''].map(s => Buffer.from(s))],
        ['utf8', [readStd('utf8')], 'Bool',
          'program input Bytes import utf8.utf8_init import utf8.utf8_step import utf8.utf8_finish fn st(s:Int,i:Int)->Int { return if lt(s,0) { s } else { utf8_step(s,byte(input(),i)) } } return utf8_finish(repeat(length(input()),utf8_init(),st))',
          [Buffer.from('hi'), Buffer.from([0xc3, 0xa9]), Buffer.from([0xf0, 0x9f, 0x98, 0x80]), Buffer.from([0xc0, 0xaf]), Buffer.from([0xed, 0xa0, 0x80]), Buffer.from([0xe2, 0x82])]],
        ['bounds', [readStd('bounds')], 'Int',
          'program input Bytes import bounds.validIndex import bounds.validSpan return if validIndex(byte(input(),0),length(input())) { if validSpan(1,2,length(input())) { 1 } else { 2 } } else { 0 }',
          [Buffer.from([1, 2, 3]), Buffer.from([0, 1]), Buffer.from([5, 1, 2])]],
        ['scalar', [readStd('scalar')], 'Int',
          'program input Bytes import scalar.minimum import scalar.maximum import scalar.absolute import scalar.remainder return add(add(minimum(byte(input(),0),byte(input(),1)),maximum(byte(input(),0),byte(input(),1))),add(absolute(sub(0,byte(input(),0))),remainder(byte(input(),0),byte(input(),1))))',
          [Buffer.from([17, 5]), Buffer.from([3, 10]), Buffer.from([255, 7])]],
        ['ascii', [readStd('ascii'), readStd('bounds')], 'Int',
          'program input Bytes import ascii.isDigit import ascii.isAlpha import ascii.isSpace import ascii.isIdentStart import ascii.isIdentContinue return add(add(if isDigit(byte(input(),0)) { 1 } else { 0 },if isAlpha(byte(input(),0)) { 2 } else { 0 }),add(if isSpace(byte(input(),0)) { 4 } else { 0 },if isIdentContinue(byte(input(),0)) { 8 } else { 0 }))',
          ['0', 'a', 'Z', '_', ' ', '!', '\t'].map(s => Buffer.from(s))],
        ['decimal', [readStd('decimal'), readStd('ascii'), readStd('bounds'), readStd('scalar')], 'Int',
          'program input Bytes import decimal.appendDecimal import decimal.decodeDigit fn st(s:Int,i:Int)->Int { return appendDecimal(s,byte(input(),i),false) } return add(repeat(length(input()),0,st),decodeDigit(byte(input(),0)))',
          ['0', '42', '12345', '9x'].map(s => Buffer.from(s))],
      ];
      let stdObs = 0;
      for (const [name, libs, retType, entry, inputs] of stdCases) {
        const { text } = compileArm64Self(`std-${name}`, entry, libs);
        for (const [idx, bytes] of inputs.entries()) {
          const frame = mb.encodeFrame(bytes);
          const full = profilePure(entry, { sources: libs, input: bytes, maxFuel: 10000, maxTraceEvents: 0 });
          const used = full.fuel.used;
          const fuels = [...new Set([0, Math.max(0, used - 1), used, 10000, 10001])];
          for (const fuel of fuels) {
            const p = fuel === 10001
              ? { fault: { code: 'Limit' }, fuel: { remaining: 0 } }
              : profilePure(entry, { sources: libs, input: bytes, maxFuel: fuel, maxTraceEvents: 0 });
            const arm = executeArm64(text, fuel, frame, retType);
            assert.deepEqual(arm, expectedFromPure(p), `std-${name} #${idx}@${fuel}`);
            stdObs++;
          }
        }
      }
      assert(stdObs >= 100, `expected >= 100 stdlib obs, got ${stdObs}`);

      // 4. Mode B spell-syntax geis guard program (passing + trapping, exact value & remaining fuel).
      const geisEntry = 'system input Bytes art checked(v:Int)->Int { geis lt(0, v) return add(v, 10) } return checked(byte(input(), 0))';
      const geisBuilt = compileArm64Self('geis-b', geisEntry, []);
      const gPass = executeArm64(geisBuilt.text, 10000, mb.encodeFrame(Buffer.from([5])), 'Int');
      assert.deepEqual(gPass, { ok: true, value: 15, raw: 15n, remaining: 9990 });
      const gTrap = executeArm64(geisBuilt.text, 10000, mb.encodeFrame(Buffer.from([0])), 'Int');
      assert.deepEqual(gTrap, { ok: false, fault: 'Limit', raw: 0x80000002n, remaining: 9993 });

      // 5. Edge cases: 8-param ABI, signed div/mul/not/large-imm compares, stack push/pop.
      const edgeEntry = [
        'program input Bytes',
        'fn mix8(a:Int,b:Int,c:Int,d:Int,e:Int,f:Int,g:Int,h:Int)->Int {',
        '  return if not(eq(a, -1)) {',
        '    add(sub(mul(add(a, b), sub(c, d)), div(e, if eq(f, 0) { 1 } else { f })),',
        '      if not(lt(g, 50000)) { h } else { div(sub(0, add(g, h)), -1) })',
        '  } else { -2147483648 }',
        '}',
        'return mix8(sub(byte(input(),0), 1), byte(input(),1), byte(input(),2), byte(input(),3),',
        '  sub(0, byte(input(),4)), sub(byte(input(),5), 2), mul(byte(input(),6), 1000), byte(input(),7))',
      ].join('\n');
      const edgeBuilt = compileArm64Self('edge-abi', edgeEntry, []);
      const edgeInputs = [
        Buffer.from([0, 2, 10, 3, 7, 4, 10, 5]),     // a = -1 -> INT32_MIN return (negative sign-extend check!)
        Buffer.from([5, 2, 10, 3, 7, 4, 60, 9]),     // g = 60000 >= 50000
        Buffer.from([5, 2, 10, 3, 7, 1, 10, 9]),     // f = -1 -> div(-7, -1) = 7
        Buffer.from([5, 2, 10, 3, 7, 2, 10, 9]),     // f = 0 -> div(-7, 1) = -7
      ];
      let edgeObs = 0;
      for (const [idx, bytes] of edgeInputs.entries()) {
        const frame = mb.encodeFrame(bytes);
        const full = profilePure(edgeEntry, { sources: [], input: bytes, maxFuel: 10000, maxTraceEvents: 0 });
        for (const fuel of [...new Set([0, Math.max(0, full.fuel.used - 1), full.fuel.used, 10000, 10001])]) {
          const p = fuel === 10001
            ? { fault: { code: 'Limit' }, fuel: { remaining: 0 } }
            : profilePure(edgeEntry, { sources: [], input: bytes, maxFuel: fuel, maxTraceEvents: 0 });
          const arm = executeArm64(edgeBuilt.text, fuel, frame, 'Int');
          assert.deepEqual(arm, expectedFromPure(p), `edge-abi #${idx}@${fuel}`);
          edgeObs++;
        }
      }

      // 6. Structural mutation checks on emitted Mach-O & ELF64 objects.
      const badMacho = Buffer.from(geisBuilt.machoObj); badMacho[0] ^= 1;
      assert.throws(() => validateArm64MachO(badMacho), /magic/);
      const badCpu = Buffer.from(geisBuilt.machoObj); badCpu[4] ^= 1;
      assert.throws(() => validateArm64MachO(badCpu), /CPU_TYPE_ARM64/);
      const badElf = Buffer.from(geisBuilt.elfObj); badElf[18] ^= 1;
      assert.throws(() => validateArm64Elf(badElf), /EM_AARCH64/);

      if (process.env.PRINT_ARM64_SUMMARY) {
        console.log(JSON.stringify({
          srcBytes: armSrc.length,
          srcSha: sha(armSrc),
          digests: runA.digests,
          coreTotal,
          jsonCount,
          faultCount,
          parcelCount,
          stdObs,
          geisObs: 2,
          edgeObs,
          stats,
        }, null, 2));
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
