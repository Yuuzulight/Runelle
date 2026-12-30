'use strict';

// Executable Runelle Language Spec v1.0 & Native Binary ABI v1.0 Conformance Suite.
// Loads docs/abi-v1-manifest.json and executes live verification against the real
// Runelle compilers, cross-target emitters, self-hosted runellec3 toolchain,
// AArch64 binary emulator, AVX2 SIMD assembler, and reference evaluator.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const DOCS_DIR = path.join(REPO_ROOT, 'docs');
const BOOT_DIR = path.join(REPO_ROOT, 'bootstrap');
const LINUX_X64_DIR = path.join(BOOT_DIR, 'linux', 'x64');
const MODULE_BYTES_DIR = path.join(REPO_ROOT, 'compiler', 'experimental', 'module-bytes');
const SIMD_X64_DIR = path.join(REPO_ROOT, 'compiler', 'experimental', 'simd-x64');
const CUDA_KIT_DIR = path.join(REPO_ROOT, 'compiler', 'cuda-kit');
const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };

const manifest = JSON.parse(
  fs.readFileSync(path.join(DOCS_DIR, 'abi-v1-manifest.json'), 'utf8')
);
const specDoc = fs.readFileSync(path.join(DOCS_DIR, 'SPEC_V1_FREEZE.md'), 'utf8');
const abiDoc = fs.readFileSync(path.join(DOCS_DIR, 'ABI_V1.md'), 'utf8');

const pure = require(path.join(REPO_ROOT, 'runelle', 'pure'));
const { check: checkJob, Fault } = require(path.join(REPO_ROOT, 'runelle', 'check'));
const { MAX_FUEL, MAX_REPEAT, INT32_MIN, INT32_MAX } = require(path.join(REPO_ROOT, 'ir', 'schema'));
const { profilePure } = require(path.join(REPO_ROOT, 'tools', 'profiler'));
const mb = require(path.join(MODULE_BYTES_DIR, 'index'));
const { compileLinuxModuleBytesOptV3 } = require(path.join(MODULE_BYTES_DIR, 'linux-x64-opt-v3'));
const { executeArm64 } = require(path.join(MODULE_BYTES_DIR, 'arm64-decode'));
const simd = require(path.join(SIMD_X64_DIR, 'index'));
const cudaKit = require(path.join(CUDA_KIT_DIR, 'index'));

const IS_LINUX_X64 = process.platform === 'linux' && process.arch === 'x64';
const sha256 = buf => createHash('sha256').update(buf).digest('hex');

const FAULT_ABI_BIGINT = Object.freeze({
  Overflow: BigInt(manifest.faults.canonical.Overflow.nativeAbiDecimal),
  Division: BigInt(manifest.faults.canonical.Division.nativeAbiDecimal),
  Limit: BigInt(manifest.faults.canonical.Limit.nativeAbiDecimal),
  Bounds: BigInt(manifest.faults.canonical.Bounds.nativeAbiDecimal),
});

function runSandboxed(exe, input, wantStatus, cwd) {
  const r = spawnSync(
    '/usr/bin/timeout',
    [
      '15s',
      '/usr/bin/setpriv',
      '--no-new-privs',
      '/usr/bin/prlimit',
      '--core=0',
      '--as=67108864',
      '--stack=2097152',
      '--cpu=5',
      '--fsize=524288',
      '--nofile=16',
      '--',
      exe,
    ],
    {
      cwd,
      env: { ...CLEAN_ENV, TMPDIR: cwd },
      input,
      timeout: 16000,
      killSignal: 'SIGKILL',
      maxBuffer: 16 << 20,
    }
  );
  if (r.error) throw r.error;
  assert.equal(r.stderr.length, 0, `${exe} unexpected stderr: ${r.stderr.toString()}`);
  assert.equal(r.status, wantStatus, `${exe} exited ${r.status}, want ${wantStatus}`);
  return r.stdout;
}

function decodeObservation(rawVal, remFuel, type) {
  for (const [name, code] of Object.entries(FAULT_ABI_BIGINT)) {
    if (rawVal === code) {
      return { ok: false, fault: name, raw: rawVal, remaining: Number(remFuel) };
    }
  }
  return {
    ok: true,
    value: type === 'Bool' ? rawVal !== 0n : Number(rawVal),
    raw: rawVal,
    remaining: Number(remFuel),
  };
}

let shared = null;

before(() => {
  if (!IS_LINUX_X64) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-spec-abi-v1-'));
  const env = { ...CLEAN_ENV, TMPDIR: dir };

  // Build C runtime.o and entry.o for self-hosted runellec3 toolchain.
  const entrySrc = fs
    .readFileSync(path.join(BOOT_DIR, 'darwin', 'entry.S'), 'utf8')
    .replace(/^\.endmacro$/gm, '.endm');
  const runtimeSrc = fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'runtime.c'));
  fs.writeFileSync(path.join(dir, 'entry.S'), entrySrc);
  fs.writeFileSync(path.join(dir, 'runtime.c'), runtimeSrc);
  execFileSync(
    'cc',
    [
      '-c',
      'entry.S',
      '-D__exit=_exit',
      ...['start', 'read', 'write', 'get', 'put', 'abort'].map(s => `-D_runelle_${s}=runelle_${s}`),
      '-o',
      'entry.o',
    ],
    { cwd: dir, env, timeout: 15000 }
  );
  execFileSync('cc', ['-O2', '-c', 'runtime.c', '-o', 'runtime.o'], { cwd: dir, env, timeout: 15000 });
  const runtimeObj = path.join(dir, 'runtime.o');
  const entryObj = path.join(dir, 'entry.o');

  // Build hardware-enforced mprotect(PROT_READ) Mode B observation harness.
  const hostObj = path.join(dir, 'modeb_host.o');
  execFileSync('gcc', ['-std=c11', '-Wall', '-Werror', '-O2', '-c', '-x', 'c', '-', '-o', hostObj], {
    cwd: dir,
    env,
    timeout: 15000,
    input: `
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
typedef struct { int64_t result; uint64_t remaining; } obs;
extern obs runelle_bytes(uint32_t fuel, const uint8_t *frame);
int main(void) {
  uint32_t count = 0;
  if (fread(&count, 4, 1, stdin) != 1) return 2;
  uint8_t *page = mmap(NULL, 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  if (page == MAP_FAILED) return 3;
  for (uint32_t i = 0; i < count; i++) {
    uint32_t fuel = 0;
    uint8_t local[264];
    if (fread(&fuel, 4, 1, stdin) != 1) return 4;
    if (fread(local, 1, 264, stdin) != 264) return 5;
    if (mprotect(page, 4096, PROT_READ | PROT_WRITE) != 0) return 6;
    memcpy(page, local, 264);
    if (mprotect(page, 4096, PROT_READ) != 0) return 7;
    obs o = runelle_bytes(fuel, page);
    fwrite(&o, sizeof o, 1, stdout);
  }
  return 0;
}`,
  });

  // Bootstrap stage3 (#219) -> rc1 -> rc2 === rc3 (self-hosted bit-identical fixed point).
  const seedJs = fs.readFileSync(path.join(BOOT_DIR, 'seed.js'));
  const histSrc = fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'compiler-f8228236.runelle'));
  const snapSrc = fs.readFileSync(path.join(BOOT_DIR, 'compiler.runelle'));
  const rcSrc = fs.readFileSync(path.join(LINUX_X64_DIR, 'runellec.runelle'));

  fs.writeFileSync(path.join(dir, 'seed.js'), seedJs);
  fs.writeFileSync(path.join(dir, 'hist.runelle'), histSrc);
  execFileSync(process.execPath, ['seed.js', 'hist.runelle', 'seed.bin'], { cwd: dir, timeout: 15000 });

  const wrapLink = (name, raw) => {
    fs.writeFileSync(path.join(dir, `${name}.raw`), raw);
    execFileSync('as', ['--64', '-o', `${name}.o`], {
      cwd: dir,
      env,
      timeout: 15000,
      input: `.section .runelle,"ax",@progbits\n.globl _blobcode\n_blobcode:\n.incbin "${name}.raw"\n`,
    });
    execFileSync('cc', [runtimeObj, entryObj, `${name}.o`, '-Wl,-z,noexecstack', '-o', name], {
      cwd: dir,
      env,
      timeout: 15000,
    });
    return path.join(dir, name);
  };

  const s0 = wrapLink('s0', fs.readFileSync(path.join(dir, 'seed.bin')));
  const hist = wrapLink('hist', runSandboxed(s0, histSrc, 0, dir));
  const s1 = wrapLink('s1', runSandboxed(hist, snapSrc, 0, dir));
  const stage3 = wrapLink('stage3', runSandboxed(s1, snapSrc, 0, dir));

  const rc1 = wrapLink('rc1', runSandboxed(stage3, rcSrc, 0, dir));
  const rc2Obj = runSandboxed(rc1, rcSrc, 0, dir);
  fs.writeFileSync(path.join(dir, 'rc2.o'), rc2Obj);
  execFileSync('cc', [runtimeObj, entryObj, 'rc2.o', '-Wl,-z,noexecstack', '-o', 'rc2'], { cwd: dir, env, timeout: 15000 });
  const rc2Exe = path.join(dir, 'rc2');

  const rc3Obj = runSandboxed(rc2Exe, rcSrc, 0, dir);
  fs.writeFileSync(path.join(dir, 'rc3.o'), rc3Obj);
  execFileSync('cc', [runtimeObj, entryObj, 'rc3.o', '-Wl,-z,noexecstack', '-o', 'rc3'], { cwd: dir, env, timeout: 15000 });
  const rc3Exe = path.join(dir, 'rc3');

  assert(rc2Obj.equals(rc3Obj), 'Self-hosted fixed point violated: rc2.o !== rc3.o');

  // Compile self-hosted Win64, ARM64, and AVX2 SIMD compilers via rc3 (zero JS, zero GNU as).
  const compileSelfTool = (name, srcPath) => {
    const src = fs.readFileSync(srcPath);
    const obj = runSandboxed(rc3Exe, src, 0, dir);
    const objPath = path.join(dir, `${name}.o`);
    fs.writeFileSync(objPath, obj);
    execFileSync('cc', [runtimeObj, entryObj, objPath, '-Wl,-z,noexecstack', '-o', name], {
      cwd: dir,
      env,
      timeout: 15000,
    });
    return path.join(dir, name);
  };

  const rcWin64 = compileSelfTool('rc_win64', path.join(LINUX_X64_DIR, 'runellec-win64.runelle'));
  const rcArm64 = compileSelfTool('rc_arm64', path.join(LINUX_X64_DIR, 'runellec-arm64.runelle'));
  const rcSimd = compileSelfTool('rc_simd', path.join(LINUX_X64_DIR, 'runellec-simd.runelle'));

  shared = { dir, env, runtimeObj, entryObj, hostObj, rc3Exe, rcWin64, rcArm64, rcSimd };
});

after(() => {
  if (shared?.dir) {
    fs.rmSync(shared.dir, { recursive: true, force: true });
  }
});

function linkAndExecuteModeB(name, objBuf, jobs, returnType) {
  const objPath = path.join(shared.dir, `${name}.o`);
  const exePath = path.join(shared.dir, `${name}.exe`);
  fs.writeFileSync(objPath, objBuf);
  execFileSync('gcc', [shared.hostObj, objPath, '-Wl,-z,noexecstack,--fatal-warnings', '-o', exePath], {
    cwd: shared.dir,
    env: shared.env,
    timeout: 15000,
  });

  // Verify linked executable has non-executable GNU_STACK RW.
  const phdrs = execFileSync('readelf', ['-lW', exePath], { encoding: 'utf8', env: shared.env });
  assert.match(phdrs, /GNU_STACK\s+.* RW /, `${name}: linked exe must have GNU_STACK RW`);

  const req = Buffer.alloc(4 + jobs.length * 268);
  req.writeUInt32LE(jobs.length, 0);
  for (let i = 0; i < jobs.length; i++) {
    req.writeUInt32LE(jobs[i].fuel >>> 0, 4 + i * 268);
    Buffer.from(mb.encodeFrame(jobs[i].bytes)).copy(req, 8 + i * 268);
  }
  const out = runSandboxed(exePath, req, 0, shared.dir);
  assert.equal(out.length, jobs.length * 16);
  return jobs.map((_, i) =>
    decodeObservation(out.readBigInt64LE(16 * i), out.readBigUInt64LE(16 * i + 8), returnType)
  );
}

// ============================================================================
// 1. Dialect Bijection & Bit-Identical Codegen Conformance
// ============================================================================
test('1. Dialect Bijection & Bit-Identical Codegen (opt-v3 + self-hosted runellec3 + pure JS)',
  { skip: !IS_LINUX_X64 }, async t => {
    const stdLib = [
      'module Tariff',
      'const RATE:Int = 5;',
      'export fn weight(x:Int)->Int { return mul(x, RATE) }',
    ].join('\n');

    const spellLib = [
      'domain Tariff',
      'rune RATE:Int = 5;',
      'export art weight(x:Int)->Int { return mul(x, RATE) }',
    ].join('\n');

    const spellLibInvokeBuiltin = [
      'domain Tariff',
      'rune RATE:Int = 5;',
      'export art weight(x:Int)->Int { return invoke mul(x, RATE) }',
    ].join('\n');

    const stdEntry = [
      'program input Bytes',
      'import Tariff.weight',
      'const BIAS:Int = 11;',
      'struct Acc(sum:Int, cnt:Int)',
      'fn step(a:Acc, i:Int)->Acc { return Acc(add(a.sum, weight(byte(input(), i))), add(a.cnt, 1)) }',
      'return add(repeat(length(input()), Acc(BIAS, 0), step).sum, repeat(length(input()), Acc(BIAS, 0), step).cnt)',
    ].join('\n');

    const spellEntry = [
      'system input Bytes',
      'access Tariff.weight',
      'rune BIAS:Int = 11;',
      'form Acc(sum:Int, cnt:Int)',
      'art step(a:Acc, i:Int)->Acc { return Acc(add(a.sum, invoke weight(byte(input(), i))), add(a.cnt, 1)) }',
      'return add(repeat(length(input()), Acc(BIAS, 0), step).sum, repeat(length(input()), Acc(BIAS, 0), step).cnt)',
    ].join('\n');

    // Pure JS + opt-v3 additionally supports `generate` constructor prefix and `invoke` on scalar built-in ops.
    const spellEntryWithGenerate = [
      'system input Bytes',
      'access Tariff.weight',
      'rune BIAS:Int = 11;',
      'form Acc(sum:Int, cnt:Int)',
      'art step(a:Acc, i:Int)->Acc { return generate Acc(invoke add(a.sum, invoke weight(byte(input(), i))), invoke add(a.cnt, 1)) }',
      'return invoke add(repeat(length(input()), generate Acc(BIAS, 0), step).sum, repeat(length(input()), generate Acc(BIAS, 0), step).cnt)',
    ].join('\n');

    const vectors = [
      { bytes: Uint8Array.of(), fuel: 10000 },
      { bytes: Uint8Array.of(1, 2, 3), fuel: 10000 },
      { bytes: Uint8Array.of(10, 20, 30, 40), fuel: 10000 },
      { bytes: Uint8Array.of(255, 128), fuel: 10000 },
      { bytes: Uint8Array.of(1, 2, 3), fuel: 50 },
      { bytes: Uint8Array.of(1, 2, 3), fuel: 0 },
    ];

    await t.test('linux-x64-opt-v3 emits 100% bit-identical ELF64 .o for Standard vs Spell (incl. generate + invoke)', () => {
      const stdBuilt = compileLinuxModuleBytesOptV3(stdEntry, [stdLib], 'linux-x64', { profile: 'extended' });
      const spellBuilt = compileLinuxModuleBytesOptV3(spellEntry, [spellLib], 'linux-x64', { profile: 'extended' });
      const genBuilt = compileLinuxModuleBytesOptV3(spellEntryWithGenerate, [spellLibInvokeBuiltin], 'linux-x64', { profile: 'extended' });

      assert(stdBuilt.object.equals(spellBuilt.object), 'opt-v3 Standard vs Spell ELF64 .o MUST be bit-identical');
      assert(stdBuilt.object.equals(genBuilt.object), 'opt-v3 Standard vs Spell+generate ELF64 .o MUST be bit-identical');

      mb.validateElf(stdBuilt.object, stdBuilt.text, manifest.limits.modeBExtended.maxTextBytes);
      const stdRes = linkAndExecuteModeB('biject-v3-std', stdBuilt.object, vectors, 'Int');
      const spellRes = linkAndExecuteModeB('biject-v3-spell', spellBuilt.object, vectors, 'Int');
      assert.deepEqual(stdRes, spellRes);

      for (let i = 0; i < vectors.length; i++) {
        const pStd = profilePure(stdEntry, { sources: [stdLib], input: vectors[i].bytes, maxFuel: vectors[i].fuel, maxTraceEvents: 0 });
        const pSpell = profilePure(spellEntryWithGenerate, { sources: [spellLibInvokeBuiltin], input: vectors[i].bytes, maxFuel: vectors[i].fuel, maxTraceEvents: 0 });
        assert.equal(pStd.value, pSpell.value);
        assert.equal(pStd.fault?.code, pSpell.fault?.code);
        assert.equal(pStd.fuel.remaining, pSpell.fuel.remaining);
        assert.equal(stdRes[i].remaining, pStd.fuel.remaining);
        if (pStd.fault) {
          assert.equal(stdRes[i].ok, false);
          assert.equal(stdRes[i].fault, pStd.fault.code);
        } else {
          assert.equal(stdRes[i].ok, true);
          assert.equal(stdRes[i].value, pStd.value);
        }
      }
    });

    await t.test('self-hosted runellec3 emits 100% bit-identical ELF64 .o for Standard vs Spell + exact runtime parity', () => {
      const stdObj = runSandboxed(shared.rc3Exe, Buffer.from(stdLib + '\n' + stdEntry + '\n'), 0, shared.dir);
      const spellObj = runSandboxed(shared.rc3Exe, Buffer.from(spellLib + '\n' + spellEntry + '\n'), 0, shared.dir);

      assert(stdObj.equals(spellObj), 'runellec3 Standard vs Spell ELF64 .o MUST be 100% bit-identical');
      mb.validateElf(stdObj, stdObj.subarray(manifest.targets['linux-x64'].container.textOffset));

      const stdRes = linkAndExecuteModeB('biject-rc3-std', stdObj, vectors, 'Int');
      const spellRes = linkAndExecuteModeB('biject-rc3-spell', spellObj, vectors, 'Int');
      assert.deepEqual(stdRes, spellRes);

      for (let i = 0; i < vectors.length; i++) {
        const p = profilePure(stdEntry, { sources: [stdLib], input: vectors[i].bytes, maxFuel: vectors[i].fuel, maxTraceEvents: 0 });
        assert.equal(stdRes[i].remaining, p.fuel.remaining);
        if (p.fault) {
          assert.equal(stdRes[i].ok, false);
          assert.equal(stdRes[i].fault, p.fault.code);
        } else {
          assert.equal(stdRes[i].ok, true);
          assert.equal(stdRes[i].value, p.value);
        }
      }
    });

    await t.test('runellec3 Mode A and Mode B geis guards enforce deterministic trap semantics', () => {
      // Mode B geis: pass returns exact value + remaining fuel; false traps with Limit preserving fuel.
      const geisModeB = 'system input Bytes art guard(v:Int)->Int { geis lt(0, v) return add(v, 10) } return guard(byte(input(), 0))';
      const geisObj = runSandboxed(shared.rc3Exe, Buffer.from(geisModeB), 0, shared.dir);
      mb.validateElf(geisObj, geisObj.subarray(496));
      const obs = linkAndExecuteModeB(
        'biject-geis-modeb',
        geisObj,
        [
          { bytes: Uint8Array.of(5), fuel: 10000 },
          { bytes: Uint8Array.of(0), fuel: 10000 },
        ],
        'Int'
      );
      assert.deepEqual(obs[0], { ok: true, value: 15, raw: 15n, remaining: 9990 });
      assert.deepEqual(obs[1], {
        ok: false,
        fault: 'Limit',
        raw: FAULT_ABI_BIGINT.Limit,
        remaining: 9993,
      });

      // Mode A geis: true succeeds with exit 0; false traps via abort(2) -> exit 2.
      const geisModeA = 'system\nart ok(x:Int)->Int { geis lt(0, x) return x }\nart main()->Int { write(add(64, ok(read()))) return 0 }\n';
      const maObj = runSandboxed(shared.rc3Exe, Buffer.from(geisModeA), 0, shared.dir);
      const maObjPath = path.join(shared.dir, 'geis-ma.o');
      const maExePath = path.join(shared.dir, 'geis-ma');
      fs.writeFileSync(maObjPath, maObj);
      execFileSync('cc', [shared.runtimeObj, shared.entryObj, maObjPath, '-Wl,-z,noexecstack', '-o', maExePath], {
        cwd: shared.dir,
        env: shared.env,
        timeout: 15000,
      });
      assert.deepEqual(runSandboxed(maExePath, Buffer.from([1]), 0, shared.dir), Buffer.from('A'));
      runSandboxed(maExePath, Buffer.from([0]), manifest.faults.modeAExitCodes.boundsOrGeisOrAbort2, shared.dir);
    });

    await t.test('Pure JS & Host-Job full bijection (enum/element, impl/grant, requires/geis, let/bind, drop/release, themed rejection)', () => {
      const pureStd = [
        'program',
        'enum Opt(None, Some: Int)',
        'trait Ord { fn lt_t(Self, Self) -> Bool }',
        'fn lt_i(a:Int, b:Int)->Bool requires lt(-100, a) { return lt(a, b) }',
        'impl Ord for Int = lt_i;',
        'fn pick<T: Ord>(a:T, b:T)->T { return if Ord.lt_t(a, b) { b } else { a } }',
        'return match(Opt.Some(pick<Int>(3, 9))) { None() -> 0, Some(v) -> v }',
      ].join('\n');
      const pureSpell = [
        'system',
        'element Opt(None, Some: Int)',
        'trait Ord { art lt_t(Self, Self) -> Bool }',
        'art lt_i(a:Int, b:Int)->Bool geis lt(-100, a) { return invoke lt(a, b) }',
        'grant Ord for Int = lt_i;',
        'art pick<T: Ord>(a:T, b:T)->T { return if Ord.lt_t(a, b) { b } else { a } }',
        'return match(generate Opt.Some(invoke pick<Int>(3, 9))) { None() -> 0, Some(v) -> v }',
      ].join('\n');

      assert.equal(pure.run(pureStd), 9);
      assert.equal(pure.run(pureSpell), 9);
      assert.deepEqual(pure.parse(pureStd).functions.get('lt_i').requires, pure.parse(pureSpell).functions.get('lt_i').requires);

      // Themed pure files MUST reject raw `requires` and `authority` (`Reserved`).
      for (const kw of manifest.themedRejectedKeywords) {
        const badSrc = kw === 'requires'
          ? 'system art f(x:Int)->Int requires lt(0, x) { return x } return f(1)'
          : 'system art authority(x:Int)->Int { return x } return authority(1)';
        assert.throws(() => pure.parse(badSrc), err => err instanceof Fault && err.detail.code === 'Reserved');
      }

      // Host-job let/drop <-> bind/release bijection.
      const jobStd = [
        'fn keep(x: Owned<PrivateText>) -> Owned<PrivateText> { return move x }',
        'job flow(r: Host.Read<Text>) -> Result<Owned<PrivateText>, Fault>',
        '  limit { elapsed = 1s, live = 1KiB, calls = 2, tokens = 0 } {',
        '  let a = await r.read(max = 64B)?',
        '  let b = keep(move a)',
        '  let c = await r.read(max = 64B)?',
        '  drop b',
        '  return Ok(move c)',
        '}',
      ].join('\n');
      const jobSpell = [
        'art keep(x: Owned<PrivateText>) -> Owned<PrivateText> { return move x }',
        'job flow(r: Host.Read<Text>) -> Result<Owned<PrivateText>, Fault>',
        '  limit { elapsed = 1s, live = 1KiB, calls = 2, tokens = 0 } {',
        '  bind a = await r.read(max = 64B)?',
        '  bind b = keep(move a)',
        '  bind c = await r.read(max = 64B)?',
        '  release b',
        '  return Ok(move c)',
        '}',
      ].join('\n');
      assert.deepEqual(checkJob(jobStd), checkJob(jobSpell));
    });
  });

// ============================================================================
// 2. Fault Code & Evaluation-Order Lock Test
// ============================================================================
test('2. Fault Code & Evaluation-Order Lock (Ok, Overflow, Division, Limit, Bounds + precedence)',
  { skip: !IS_LINUX_X64 }, async t => {
    const F = manifest.faults.canonical;
    assert.equal(F.Ok.code, 0);
    assert.equal(F.Overflow.code, 1);
    assert.equal(F.Division.code, 2);
    assert.equal(F.Limit.code, 3);
    assert.equal(F.Bounds.code, 4);
    assert.equal(BigInt(F.Overflow.nativeAbiHex), FAULT_ABI_BIGINT.Overflow);
    assert.equal(BigInt(F.Division.nativeAbiHex), FAULT_ABI_BIGINT.Division);
    assert.equal(BigInt(F.Limit.nativeAbiHex), FAULT_ABI_BIGINT.Limit);
    assert.equal(BigInt(F.Bounds.nativeAbiHex), FAULT_ABI_BIGINT.Bounds);

    function runBothCompilers(label, entry, libs, jobs, returnType = 'Int') {
      const v3 = compileLinuxModuleBytesOptV3(entry, libs, 'linux-x64');
      const rc3Input = libs.length ? libs.join('\n') + '\n' + entry + '\n' : entry + '\n';
      const rc3Obj = runSandboxed(shared.rc3Exe, Buffer.from(rc3Input), 0, shared.dir);
      const wasm = mb.bindWasmModuleBytes(entry, libs);

      const v3Res = linkAndExecuteModeB(`flt-v3-${label}`, v3.object, jobs, returnType);
      const rc3Res = linkAndExecuteModeB(`flt-rc3-${label}`, rc3Obj, jobs, returnType);

      for (let i = 0; i < jobs.length; i++) {
        const wRes = wasm.execute(jobs[i].bytes, jobs[i].fuel);
        assert.deepEqual(v3Res[i], wRes, `${label}#${i} opt-v3 vs wasm`);
        assert.deepEqual(rc3Res[i], wRes, `${label}#${i} runellec3 vs wasm`);
        if (jobs[i].fuel <= MAX_FUEL) {
          const p = profilePure(entry, { sources: libs, input: jobs[i].bytes, maxFuel: jobs[i].fuel, maxTraceEvents: 0 });
          assert.equal(v3Res[i].remaining, p.fuel.remaining, `${label}#${i} remaining fuel`);
          if (p.fault) {
            assert.equal(v3Res[i].ok, false);
            assert.equal(v3Res[i].fault, p.fault.code);
            assert.equal(v3Res[i].raw, FAULT_ABI_BIGINT[p.fault.code]);
          } else {
            assert.equal(v3Res[i].ok, true);
            assert.equal(v3Res[i].value, p.value);
          }
        }
      }
      return v3Res;
    }

    await t.test('All 5 canonical fault codes (Ok, Overflow incl. INT_MIN/-1 & INT_MIN*-1 & INT_MIN%-1, Division, Limit, Bounds)', () => {
      // 0 = Ok (extrema sign-extension & unsigned byte 255)
      const okProg = 'program input Bytes return add(sub(-2147483648, 0), byte(input(), 0))';
      const okRes = runBothCompilers('ok-extrema', okProg, [], [
        { bytes: Uint8Array.of(0), fuel: 10000 },
        { bytes: Uint8Array.of(255), fuel: 10000 },
      ]);
      assert.equal(okRes[0].value, INT32_MIN);
      assert.equal(okRes[1].value, INT32_MIN + 255);

      // 1 = Overflow (add, sub, mul INT_MIN*-1, div INT_MIN/-1, rem INT_MIN%-1)
      const ovfCases = [
        ['ovf-add', 'program input Bytes return add(2147483647, byte(input(), 0))', Uint8Array.of(1)],
        ['ovf-sub', 'program input Bytes return sub(-2147483648, byte(input(), 0))', Uint8Array.of(1)],
        ['ovf-mul-min', 'program input Bytes return mul(-2147483648, sub(0, byte(input(), 0)))', Uint8Array.of(1)],
        ['ovf-div-min', 'program input Bytes return div(-2147483648, sub(0, byte(input(), 0)))', Uint8Array.of(1)],
        ['ovf-rem-min', 'program input Bytes fn rem(a:Int, b:Int)->Int { return sub(a, mul(div(a, b), b)) } return rem(-2147483648, sub(0, byte(input(), 0)))', Uint8Array.of(1)],
      ];
      for (const [name, src, bytes] of ovfCases) {
        const [r] = runBothCompilers(name, src, [], [{ bytes, fuel: 10000 }]);
        assert.equal(r.ok, false);
        assert.equal(r.fault, 'Overflow');
        assert.equal(r.raw, FAULT_ABI_BIGINT.Overflow);
        assert(r.remaining > 0, `${name}: Overflow must preserve remaining fuel`);
      }

      // 2 = Division (x / 0 including INT_MIN / 0 -> Division, not Overflow)
      for (const [name, src] of [
        ['div-zero', 'program input Bytes return div(1, byte(input(), 0))'],
        ['div-min-zero', 'program input Bytes return div(-2147483648, byte(input(), 0))'],
      ]) {
        const [r] = runBothCompilers(name, src, [], [{ bytes: Uint8Array.of(0), fuel: 10000 }]);
        assert.equal(r.ok, false);
        assert.equal(r.fault, 'Division');
        assert.equal(r.raw, FAULT_ABI_BIGINT.Division);
        assert(r.remaining > 0, `${name}: Division must preserve remaining fuel`);
      }

      // 3 = Limit: exact boundary sweep used-1 / used / used+1, outer >10000, and repeat preserveFuel!
      const sumProg = 'program input Bytes fn step(s:Int, i:Int)->Int { return add(s, byte(input(), i)) } return repeat(length(input()), 0, step)';
      const inp = Uint8Array.of(3, 5, 7);
      const full = profilePure(sumProg, { input: inp, maxFuel: 10000, maxTraceEvents: 0 });
      const used = full.fuel.used;
      const limSweep = runBothCompilers('lim-sweep', sumProg, [], [
        { bytes: inp, fuel: used - 1 },
        { bytes: inp, fuel: used },
        { bytes: inp, fuel: used + 1 },
        { bytes: inp, fuel: MAX_FUEL + 1 },
      ]);
      assert.deepEqual(limSweep[0], { ok: false, fault: 'Limit', raw: FAULT_ABI_BIGINT.Limit, remaining: 0 });
      assert.deepEqual(limSweep[1], { ok: true, value: 15, raw: 15n, remaining: 0 });
      assert.deepEqual(limSweep[2], { ok: true, value: 15, raw: 15n, remaining: 1 });
      assert.deepEqual(limSweep[3], { ok: false, fault: 'Limit', raw: FAULT_ABI_BIGINT.Limit, remaining: 0 });

      const badRepNeg = 'program input Bytes fn step(s:Int, i:Int)->Int { return add(s, byte(input(), i)) } return repeat(-1, 0, step)';
      const badRepOver = 'program input Bytes fn step(s:Int, i:Int)->Int { return add(s, byte(input(), i)) } return repeat(10001, 0, step)';
      const badRepDyn = 'program input Bytes fn step(s:Int, i:Int)->Int { return add(s, byte(input(), i)) } return repeat(sub(byte(input(), 0), 1), 0, step)';
      const [rNeg] = runBothCompilers('lim-rep-neg', badRepNeg, [], [{ bytes: Uint8Array.of(1), fuel: 10000 }]);
      const [rOver] = runBothCompilers('lim-rep-over', badRepOver, [], [{ bytes: Uint8Array.of(1), fuel: 10000 }]);
      const [rDynNeg] = runBothCompilers('lim-rep-dyn', badRepDyn, [], [{ bytes: Uint8Array.of(0), fuel: 10000 }]);
      assert.equal(rNeg.fault, 'Limit');
      assert.equal(rOver.fault, 'Limit');
      assert.equal(rDynNeg.fault, 'Limit');
      assert.equal(rNeg.remaining, 9997);
      assert.equal(rOver.remaining, 9997);
      assert(rDynNeg.remaining > 0, 'Dynamic invalid repeat count must preserve remaining fuel');

      // 4 = Bounds (neg index, index == length, empty input)
      for (const [name, src, bytes] of [
        ['bnd-neg', 'program input Bytes return byte(input(), -1)', Uint8Array.of(7)],
        ['bnd-len', 'program input Bytes return byte(input(), length(input()))', Uint8Array.of(7, 8)],
        ['bnd-empty', 'program input Bytes return byte(input(), 0)', new Uint8Array(0)],
      ]) {
        const [r] = runBothCompilers(name, src, [], [{ bytes, fuel: 10000 }]);
        assert.equal(r.ok, false);
        assert.equal(r.fault, 'Bounds');
        assert.equal(r.raw, FAULT_ABI_BIGINT.Bounds);
        assert(r.remaining > 0, `${name}: Bounds must preserve remaining fuel`);
      }
    });

    await t.test('Exact fault precedence (Bounds<Div0, Div0<Bounds, Overflow<Bounds, Limit<Overflow/Div0/Bounds, lazy if)', () => {
      // Bounds before Division
      const bBeforeD = 'program input Bytes return add(byte(input(), 1), div(1, 0))';
      assert.equal(runBothCompilers('prec-b-d', bBeforeD, [], [{ bytes: Uint8Array.of(7), fuel: 10000 }])[0].fault, 'Bounds');

      // Division before Bounds
      const dBeforeB = 'program input Bytes return add(div(1, 0), byte(input(), 1))';
      assert.equal(runBothCompilers('prec-d-b', dBeforeB, [], [{ bytes: Uint8Array.of(7), fuel: 10000 }])[0].fault, 'Division');

      // Overflow before Bounds
      const oBeforeB = 'program input Bytes return add(mul(2147483647, 2), byte(input(), 1))';
      assert.equal(runBothCompilers('prec-o-b', oBeforeB, [], [{ bytes: Uint8Array.of(7), fuel: 10000 }])[0].fault, 'Overflow');

      // Limit before Overflow (3 visits needed for add(2147483647, 1): fuel=2 MUST fault Limit, fuel=3 MUST fault Overflow!)
      const lBeforeO = 'program input Bytes return add(2147483647, 1)';
      const loRes = runBothCompilers('prec-l-o', lBeforeO, [], [
        { bytes: Uint8Array.of(), fuel: 2 },
        { bytes: Uint8Array.of(), fuel: 3 },
      ]);
      assert.deepEqual(loRes[0], { ok: false, fault: 'Limit', raw: FAULT_ABI_BIGINT.Limit, remaining: 0 });
      assert.deepEqual(loRes[1], { ok: false, fault: 'Overflow', raw: FAULT_ABI_BIGINT.Overflow, remaining: 0 });

      // Limit before Division (3 visits needed for div(1, 0): fuel=2 -> Limit, fuel=3 -> Division)
      const lBeforeD = 'program input Bytes return div(1, 0)';
      const ldRes = runBothCompilers('prec-l-d', lBeforeD, [], [
        { bytes: Uint8Array.of(), fuel: 2 },
        { bytes: Uint8Array.of(), fuel: 3 },
      ]);
      assert.deepEqual(ldRes[0], { ok: false, fault: 'Limit', raw: FAULT_ABI_BIGINT.Limit, remaining: 0 });
      assert.deepEqual(ldRes[1], { ok: false, fault: 'Division', raw: FAULT_ABI_BIGINT.Division, remaining: 0 });

      // Limit before Bounds (3 visits needed for byte(input(), 9): fuel=2 -> Limit, fuel=3 -> Bounds)
      const lBeforeB = 'program input Bytes return byte(input(), 9)';
      const lbRes = runBothCompilers('prec-l-b', lBeforeB, [], [
        { bytes: Uint8Array.of(), fuel: 2 },
        { bytes: Uint8Array.of(), fuel: 3 },
      ]);
      assert.deepEqual(lbRes[0], { ok: false, fault: 'Limit', raw: FAULT_ABI_BIGINT.Limit, remaining: 0 });
      assert.deepEqual(lbRes[1], { ok: false, fault: 'Bounds', raw: FAULT_ABI_BIGINT.Bounds, remaining: 0 });

      // Untaken if branch never faults
      const lazyIf = 'program input Bytes return if eq(length(input()), 0) { 77 } else { byte(input(), 0) }';
      const [lazyRes] = runBothCompilers('prec-lazy-if', lazyIf, [], [{ bytes: new Uint8Array(0), fuel: 10000 }]);
      assert.equal(lazyRes.ok, true);
      assert.equal(lazyRes.value, 77);
    });

    await t.test('Standalone CLI tools/runelle-native.js exit codes match manifest (0, 2, 3, 4, 5)', () => {
      const cli = path.join(REPO_ROOT, 'tools', 'runelle-native.js');
      const cases = [
        ['ok', 'program input Bytes return add(byte(input(), 0), 1)', '05', 10000, F.Ok.cliExitCode],
        ['ovf', 'program input Bytes return add(2147483647, 1)', '00', 10000, F.Overflow.cliExitCode],
        ['div', 'program input Bytes return div(1, 0)', '00', 10000, F.Division.cliExitCode],
        ['lim', 'program input Bytes return add(1, 2)', '00', 1, F.Limit.cliExitCode],
        ['bnd', 'program input Bytes return byte(input(), 5)', '00', 10000, F.Bounds.cliExitCode],
      ];
      for (const [tag, src, hex, fuel, wantExit] of cases) {
        const p = path.join(shared.dir, `cli-${tag}.runelle`);
        fs.writeFileSync(p, src);
        const r = spawnSync(
          process.execPath,
          [cli, 'run', p, '--input-hex', hex, '--fuel', String(fuel)],
          { cwd: shared.dir, encoding: 'utf8', timeout: 15000 }
        );
        assert.equal(r.status, wantExit, `CLI ${tag} exit ${r.status}, want ${wantExit}: ${r.stderr}`);
      }
    });
  });

// ============================================================================
// 3. Multi-Target Binary ABI Invariant Test
// ============================================================================
test('3. Multi-Target Binary ABI Invariants (Linux x64, Win64 COFF, ARM64 Mach-O/ELF64, Wasm, AVX2 SIMD, Mode A, CUDA)',
  { skip: !IS_LINUX_X64 }, async t => {
    const sampleLib = 'domain Calc rune K:Int = 3; export art triple(x:Int)->Int { return mul(x, K) }';
    const sampleEntry = [
      'system input Bytes',
      'access Calc.triple',
      'art step(acc:Int, i:Int)->Int { return add(acc, triple(byte(input(), i))) }',
      'return repeat(length(input()), 0, step)',
    ].join('\n');
    const testVectors = [
      { bytes: Uint8Array.of(), fuel: 10000 },
      { bytes: Uint8Array.of(2, 4, 6), fuel: 10000 },
      { bytes: Uint8Array.of(10, 20), fuel: 25 },
      { bytes: Uint8Array.of(1), fuel: 10001 },
    ];

    await t.test('Manifest scalar, frame, and limit constants match live JS runtime modules exactly', () => {
      assert.equal(manifest.types.Int.min, INT32_MIN);
      assert.equal(manifest.types.Int.max, INT32_MAX);
      assert.equal(manifest.limits.maxFuel, MAX_FUEL);
      assert.equal(manifest.limits.maxRepeat, MAX_REPEAT);
      assert.equal(manifest.types.Bytes.frameVersion, mb.VERSION);
      assert.equal(manifest.types.Bytes.frameHeaderBytes, mb.HEADER);
      assert.equal(manifest.types.Bytes.frameTotalBytes, mb.FRAME_BYTES);
      assert.equal(manifest.types.Bytes.maxBytes, mb.MAX_BYTES);

      for (const [k, v] of Object.entries(mb.LIMITS)) {
        assert.equal(manifest.limits.modeBDefault[k], v, `LIMITS.${k} mismatch`);
      }
      for (const [k, v] of Object.entries(mb.EXTENDED_LIMITS)) {
        assert.equal(manifest.limits.modeBExtended[k], v, `EXTENDED_LIMITS.${k} mismatch`);
      }
      assert.equal(manifest.limits.modeBDefault.maxTextBytes, mb.MAX_TEXT);
      assert.equal(manifest.limits.modeBExtended.maxTextBytes, mb.MAX_TEXT_EXTENDED);
      assert.equal(manifest.limits.modeBDefault.maxWasmBytes, mb.MAX_WASM);
      assert.equal(manifest.limits.modeBExtended.maxWasmBytes, mb.MAX_WASM_EXTENDED);
    });

    await t.test('Linux x86-64 ELF64 (base, opt-v3, runellec3): validateElf + assertReadOnlyR13 + 0 relocs + GNU_STACK RW', () => {
      const cfg = manifest.targets['linux-x64'].container;
      const base = mb.compileLinuxModuleBytes(sampleEntry, [sampleLib], 'linux-x64');
      const optv3 = compileLinuxModuleBytesOptV3(sampleEntry, [sampleLib], 'linux-x64');
      const rc3Obj = runSandboxed(shared.rc3Exe, Buffer.from(sampleLib + '\n' + sampleEntry + '\n'), 0, shared.dir);

      for (const [tag, obj, text] of [
        ['base', base.object, base.text],
        ['optv3', optv3.object, optv3.text],
        ['rc3', rc3Obj, rc3Obj.subarray(cfg.textOffset)],
      ]) {
        mb.validateElf(obj, text);
        assert.equal(obj.subarray(0, 4).toString('hex'), cfg.magicHex);
        assert.equal(obj[4], cfg.eiClass);
        assert.equal(obj[5], cfg.eiData);
        assert.equal(obj.readUInt16LE(16), cfg.eType);
        assert.equal(obj.readUInt16LE(18), cfg.eMachine);
        assert.equal(obj.readUInt16LE(60), cfg.sectionCount);
        assert.equal(Number(obj.readBigUInt64LE(64 + 4 * 64 + 8)), cfg.gnuStackFlags);

        const p = path.join(shared.dir, `inv-x64-${tag}.o`);
        fs.writeFileSync(p, obj);
        const rels = execFileSync('readelf', ['-rW', p], { encoding: 'utf8', env: shared.env });
        assert.match(rels, /There are no relocations in this file\./, `${tag}: expected 0 relocs`);
        const dis = execFileSync('objdump', ['-d', '-M', 'intel', p], { encoding: 'utf8', env: shared.env });
        const r13 = mb.assertReadOnlyR13(dis);
        assert.equal(r13.saves, 1);
        assert.equal(r13.loads, 1);
        assert.equal(r13.restores, 1);
      }
    });

    await t.test('Windows x64 PE/COFF (win64-x64.js + self-hosted runellec-win64): validateCoff + assertReadOnlyR13Win64 + 0 relocs', () => {
      const cfg = manifest.targets['win64-coff'].container;
      const jsWin = mb.compileWin64ModuleBytes(sampleEntry, [sampleLib], 'win64-coff');
      const selfObj = runSandboxed(shared.rcWin64, Buffer.from(sampleLib + '\n' + sampleEntry + '\n'), 0, shared.dir);

      for (const [tag, obj, expectedText] of [
        ['js', jsWin.object, jsWin.text],
        ['selfhost', selfObj, null],
      ]) {
        const meta = mb.validateCoff(obj, expectedText);
        assert.equal(meta.machine, cfg.machine);
        assert.equal(meta.sections, cfg.sectionCount);
        assert.equal(meta.relocations, cfg.relocations);
        assert.equal(meta.symbol, cfg.symbolName);
        assert.equal(obj.readUInt32LE(20 + 20), cfg.rawDataOffset);
        assert.equal(obj.readUInt32LE(20 + 36), cfg.textCharacteristics);

        const p = path.join(shared.dir, `inv-win64-${tag}.obj`);
        fs.writeFileSync(p, obj);
        const dis = execFileSync('objdump', ['-d', '-M', 'intel', p], { encoding: 'utf8', env: shared.env });
        const r13 = mb.assertReadOnlyR13Win64(dis);
        assert.equal(r13.shadowAlloc, 1);
        assert.equal(r13.saves, 1);
        assert.equal(r13.loads, 1);
        assert.equal(r13.restores, 1);
        assert.equal(r13.rdiSaves, 1);
        assert.equal(r13.rcxSaves, 1);
      }
    });

    await t.test('ARM64 Mach-O & ELF64 (arm64-target.js + self-hosted runellec-arm64): 0 relocs + arm64-decode.js parity', () => {
      const mCfg = manifest.targets['arm64-macho'].container;
      const eCfg = manifest.targets['arm64-elf'].container;

      const jsMacho = mb.compileArm64ModuleBytes(sampleEntry, [sampleLib], 'arm64-macho');
      const jsElf = mb.compileArm64ModuleBytes(sampleEntry, [sampleLib], 'arm64-elf');
      assert(jsMacho.text.equals(jsElf.text), 'ARM64 Mach-O and ELF64 MUST wrap bit-identical AArch64 .text');

      const selfMachoObj = runSandboxed(shared.rcArm64, Buffer.from(sampleLib + '\n' + sampleEntry + '\n'), 0, shared.dir);
      const selfElfObj = runSandboxed(
        shared.rcArm64,
        Buffer.from('// target: arm64-elf\n' + sampleLib + '\n' + sampleEntry + '\n'),
        0,
        shared.dir
      );
      const selfMachoTextSize = Number(selfMachoObj.readBigUInt64LE(32 + 72 + 40));
      const selfMachoText = selfMachoObj.subarray(mCfg.textOffset, mCfg.textOffset + selfMachoTextSize);
      const selfElfText = selfElfObj.subarray(eCfg.textOffset);
      assert(selfMachoText.equals(selfElfText), 'Self-hosted ARM64 Mach-O and ELF64 MUST wrap bit-identical AArch64 .text');

      for (const [tag, mObj, eObj, text] of [
        ['js', jsMacho.object, jsElf.object, jsMacho.text],
        ['selfhost', selfMachoObj, selfElfObj, selfMachoText],
      ]) {
        const mm = mb.validateArm64MachO(mObj, text);
        assert.equal(mm.cputype, mCfg.cpuType);
        assert.equal(mm.symbol, mCfg.symbolName);
        assert.equal(mm.relocations, mCfg.relocations);
        assert.equal(mObj.readUInt32LE(0), mCfg.magic);

        const em = mb.validateArm64Elf(eObj, text);
        assert.equal(em.machine, eCfg.eMachine);
        assert.equal(em.symbol, eCfg.symbolName);
        assert.equal(em.relocations, eCfg.relocations);

        const ePath = path.join(shared.dir, `inv-arm64-${tag}.o`);
        fs.writeFileSync(ePath, eObj);
        const rels = execFileSync('readelf', ['-rW', ePath], { encoding: 'utf8', env: shared.env });
        assert.match(rels, /There are no relocations in this file\./, `arm64 ${tag}: expected 0 relocs`);

        for (const tv of testVectors) {
          const emu = executeArm64(text, tv.fuel, mb.encodeFrame(tv.bytes), 'Int');
          if (tv.fuel <= MAX_FUEL) {
            const p = profilePure(sampleEntry, { sources: [sampleLib], input: tv.bytes, maxFuel: tv.fuel, maxTraceEvents: 0 });
            assert.equal(emu.remaining, p.fuel.remaining, `arm64 ${tag} fuel mismatch`);
            if (p.fault) {
              assert.equal(emu.ok, false);
              assert.equal(emu.fault, p.fault.code);
            } else {
              assert.equal(emu.ok, true);
              assert.equal(emu.value, p.value);
            }
          } else {
            assert.deepEqual(emu, { ok: false, fault: 'Limit', raw: FAULT_ABI_BIGINT.Limit, remaining: 0 });
          }
        }
      }
    });

    await t.test('Direct Wasm32 ABI (0 imports, 1-page memory, observe export, packed i64 parity)', () => {
      const wCfg = manifest.targets.wasm32;
      const wasm = mb.bindWasmModuleBytes(sampleEntry, [sampleLib]);
      const mod = mb.validateWasm(wasm.bytes);
      assert.equal(WebAssembly.Module.imports(mod).length, wCfg.imports);
      assert.deepEqual(
        WebAssembly.Module.exports(mod).map(e => e.name).sort(),
        [...wCfg.exports].sort()
      );
      for (const tv of testVectors) {
        const res = wasm.execute(tv.bytes, tv.fuel);
        if (tv.fuel <= MAX_FUEL) {
          const p = profilePure(sampleEntry, { sources: [sampleLib], input: tv.bytes, maxFuel: tv.fuel, maxTraceEvents: 0 });
          assert.equal(res.remaining, p.fuel.remaining);
          assert.equal(res.ok ? res.value : res.fault, p.fault ? p.fault.code : p.value);
        } else {
          assert.equal(res.fault, 'Limit');
          assert.equal(res.remaining, 0);
        }
      }
    });

    await t.test('AVX2 SIMD ELF64 (simd-x64 + self-hosted runellec-simd parity, 0 relocs, exact 9 vzeroupper sites)', () => {
      const sCfg = manifest.symbols.avx2Simd;
      const jsSimd = simd.buildSimdElf();
      const selfSimdObj = runSandboxed(shared.rcSimd, Buffer.alloc(0), 0, shared.dir);

      assert(jsSimd.object.equals(selfSimdObj), 'simd-x64 and self-hosted runellec-simd MUST emit bit-identical ELF64 .o');
      assert.equal(jsSimd.object.length, sCfg.totalElfBytes);
      assert.equal(jsSimd.text.length, sCfg.totalTextBytes);
      assert.equal(sha256(jsSimd.object), sCfg.pinnedElfSha256);

      assert.equal(jsSimd.symbols.length, sCfg.kernels.length);
      for (let i = 0; i < sCfg.kernels.length; i++) {
        assert.equal(jsSimd.symbols[i].name, sCfg.kernels[i].name);
        assert.equal(jsSimd.symbols[i].offset, sCfg.kernels[i].offset);
        assert.equal(jsSimd.symbols[i].size, sCfg.kernels[i].size);
      }

      const simdPath = path.join(shared.dir, 'inv-simd.o');
      fs.writeFileSync(simdPath, selfSimdObj);
      const rels = execFileSync('readelf', ['-rW', simdPath], { encoding: 'utf8', env: shared.env });
      assert.match(rels, /There are no relocations in this file\./, 'AVX2 SIMD .o must have 0 relocations');
      assert.equal(Number(selfSimdObj.readBigUInt64LE(64 + 4 * 64 + 8)), 0, 'AVX2 SIMD .note.GNU-stack flags must be 0');

      const fullDis = execFileSync('objdump', ['-d', '-M', 'intel', simdPath], { encoding: 'utf8', env: shared.env });
      const totalVzero = (fullDis.match(/\bvzeroupper\b/g) || []).length;
      assert.equal(totalVzero, sCfg.totalVzeroupperSites, `Expected exactly ${sCfg.totalVzeroupperSites} vzeroupper sites`);

      for (const k of sCfg.kernels) {
        const kDis = execFileSync(
          'objdump',
          ['-d', '-M', 'intel', `--start-address=${k.offset}`, `--stop-address=${k.offset + k.size}`, simdPath],
          { encoding: 'utf8', env: shared.env }
        );
        const kVzero = (kDis.match(/\bvzeroupper\b/g) || []).length;
        assert.equal(kVzero, k.vzeroupperSites, `${k.name}: expected ${k.vzeroupperSites} vzeroupper sites, got ${kVzero}`);
      }
    });

    await t.test('Mode A bootstrap runtime.c and CUDA oracle.h/index.js match manifest ABI symbols & structs', () => {
      const rtSrc = fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'runtime.c'), 'utf8');
      assert(rtSrc.includes(`count = ${manifest.symbols.modeABootstrap.cellCount}`), 'runtime.c cellCount mismatch');
      assert(rtSrc.includes(manifest.symbols.modeABootstrap.entry), 'runtime.c missing runelle_start');
      for (const sym of manifest.symbols.modeABootstrap.services) {
        assert(rtSrc.includes(sym), `runtime.c missing ${sym}`);
      }

      const oracleSrc = fs.readFileSync(path.join(CUDA_KIT_DIR, 'oracle.h'), 'utf8');
      for (const sName of manifest.symbols.cudaKit.laneStructs) {
        assert(oracleSrc.includes(`struct ${sName}`), `oracle.h missing struct ${sName}`);
      }
      assert(oracleSrc.includes(`sizeof(LaneI32) == ${manifest.symbols.cudaKit.laneStructBytes}`));
      assert(oracleSrc.includes(`sizeof(LaneF32) == ${manifest.symbols.cudaKit.laneStructBytes}`));
      for (const [k, v] of Object.entries(manifest.faults.cudaStatusCodes)) {
        assert(oracleSrc.includes(`${k} = ${v}`), `oracle.h missing ${k} = ${v}`);
      }
      assert.deepEqual(
        cudaKit.KERNELS.map(k => k.name),
        manifest.symbols.cudaKit.kernels
      );
      const benchSrc = fs.readFileSync(path.join(CUDA_KIT_DIR, 'bench-rtx5080.js'), 'utf8');
      assert(benchSrc.includes(manifest.symbols.cudaKit.attestationField), 'bench-rtx5080.js missing gpuVerified');
    });
  });

// ============================================================================
// 4. Cross-Doc Consistency & Repo Cleanliness Check
// ============================================================================
test('4. Cross-Doc Consistency (abi-v1-manifest.json <-> SPEC_V1_FREEZE.md <-> ABI_V1.md)', () => {
  assert.equal(manifest.schema, 'runelle.abi-manifest/v1');
  assert.equal(manifest.status, 'frozen');

  // Every canonical fault name, numeric code, and native hex/decimal code in both docs.
  for (const entry of Object.values(manifest.faults.canonical)) {
    assert(specDoc.includes(entry.name), `SPEC_V1_FREEZE.md missing fault ${entry.name}`);
    assert(abiDoc.includes(entry.name), `ABI_V1.md missing fault ${entry.name}`);
    if (entry.nativeAbiHex) {
      assert(specDoc.includes(entry.nativeAbiHex), `SPEC_V1_FREEZE.md missing ${entry.nativeAbiHex}`);
      assert(abiDoc.includes(entry.nativeAbiHex.slice(2)), `ABI_V1.md missing ${entry.nativeAbiHex}`);
      assert(specDoc.includes(String(entry.nativeAbiDecimal)), `SPEC_V1_FREEZE.md missing ${entry.nativeAbiDecimal}`);
      assert(abiDoc.includes(String(entry.nativeAbiDecimal)), `ABI_V1.md missing ${entry.nativeAbiDecimal}`);
    }
  }

  // Every standard & spell dialect keyword, shared keyword, and rejected themed keyword in SPEC_V1_FREEZE.md.
  for (const pair of manifest.dialectBijection) {
    if (pair.standard) {
      assert(specDoc.includes('`' + pair.standard + '`'), `SPEC_V1_FREEZE.md missing standard keyword ${pair.standard}`);
    }
    assert(specDoc.includes('`' + pair.spell + '`'), `SPEC_V1_FREEZE.md missing spell keyword ${pair.spell}`);
  }
  for (const kw of manifest.sharedKeywords) {
    assert(specDoc.includes('`' + kw + '`'), `SPEC_V1_FREEZE.md missing shared keyword ${kw}`);
  }
  for (const kw of manifest.themedRejectedKeywords) {
    assert(specDoc.includes('`' + kw + '`'), `SPEC_V1_FREEZE.md missing rejected keyword ${kw}`);
  }

  // Every canonical symbol name in ABI_V1.md.
  const requiredAbiSymbols = [
    manifest.symbols.modeB.linuxX64,
    manifest.symbols.modeB.arm64MachO,
    ...manifest.symbols.modeB.wasmExports,
    manifest.symbols.modeABootstrap.entry,
    manifest.symbols.modeABootstrap.blob,
    manifest.symbols.modeABootstrap.section,
    ...manifest.symbols.modeABootstrap.services,
    ...manifest.symbols.avx2Simd.kernels.map(k => k.name),
    manifest.symbols.avx2Simd.pinnedElfSha256,
    ...manifest.symbols.cudaKit.kernels,
    ...manifest.symbols.cudaKit.laneStructs,
    manifest.symbols.cudaKit.attestationField,
    ...Object.keys(manifest.faults.cudaStatusCodes),
  ];
  for (const sym of requiredAbiSymbols) {
    assert(abiDoc.includes(sym), `ABI_V1.md missing canonical symbol/constant: ${sym}`);
  }

  // Key target container constants and architectural registers documented in ABI_V1.md.
  const requiredAbiTokens = [
    '0x8664', '0x60500020', '0xfeedfacf', '0x0100000c', '183', '62',
    '496', '384', '432', '208', '60', '264', 'vzeroupper', 'GNU_STACK',
    'edi', 'rsi', 'r13', 'rax', 'rdx', 'rcx', 'r8',
    'w0', 'x1', 'w19', 'x20', 'w2', 'x18', 'r15', 'r14d',
  ];
  for (const tok of requiredAbiTokens) {
    assert(abiDoc.includes(tok), `ABI_V1.md missing architectural token: ${tok}`);
  }

  // Zero cross-worktree or host-user paths in any deliverable.
  const forbiddenA = 'runelle-' + 'worktrees';
  const forbiddenB = '/home/' + 'antigravity';
  const thisTestSrc = fs.readFileSync(__filename, 'utf8');
  const manifestRaw = fs.readFileSync(path.join(DOCS_DIR, 'abi-v1-manifest.json'), 'utf8');
  for (const [label, content] of [
    ['SPEC_V1_FREEZE.md', specDoc],
    ['ABI_V1.md', abiDoc],
    ['abi-v1-manifest.json', manifestRaw],
    ['spec-abi-v1.test.js', thisTestSrc],
  ]) {
    assert(!content.includes(forbiddenA), `${label} must not contain cross-worktree path`);
    assert(!content.includes(forbiddenB), `${label} must not contain hardcoded home path`);
  }
});
