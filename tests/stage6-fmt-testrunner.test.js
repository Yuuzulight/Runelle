'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const STAGE4_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage4');
const STAGE6_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage6');
const RT4_SRC = path.join(STAGE4_DIR, 'runtime-stage4.c');
const RC4_OPT_SRC = path.join(STAGE4_DIR, 'runellec4-opt.runelle');
const RT6_VHEAP_SRC = path.join(STAGE6_DIR, 'runtime-stage6-vheap.c');
const RC6_SSA_SRC = path.join(STAGE6_DIR, 'runellec6-ssa.runelle');
const RC6_SELFHOST_SRC = path.join(STAGE6_DIR, 'runellec6-selfhost.runelle');

const FMT_SRC = path.join(REPO_ROOT, 'stdlib', 'stage6', 'fmt.runelle');
const RUNNER_SRC = path.join(REPO_ROOT, 'tools', 'stage6', 'runelle2-test.runelle');

const { bootstrapStage4Compilers } = require(path.join(REPO_ROOT, 'tools', 'ci', 'stage4-cross-verify.js'));

const SKIP = process.platform !== 'linux' || process.arch !== 'x64';
const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };

function assertCleanElfExe(exePath) {
  const ph = execFileSync('readelf', ['-lW', exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  assert.match(ph, /GNU_STACK.* RW /, `${exePath} missing GNU_STACK RW`);
  const dyn = execFileSync('readelf', ['-d', exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  const needed = dyn.split('\n').filter((l) => l.includes('(NEEDED)'));
  assert.equal(needed.length, 1, `expected libc.so.6 only in ${exePath}, got: ${needed.join(', ')}`);
  assert.match(needed[0], /\[libc\.so\.6\]/);
  const nm = execFileSync('nm', [exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  assert.doesNotMatch(nm, /\br4_/, `${exePath} must not reference Stage-4 r4_* symbols`);
}

function extractArm64Text(target, buf) {
  if (target === 'arm64-elf') {
    const shoff = Number(buf.readBigUInt64LE(40));
    const off = Number(buf.readBigUInt64LE(shoff + 64 + 24));
    const sz = Number(buf.readBigUInt64LE(shoff + 64 + 32));
    return buf.subarray(off, off + sz);
  }
  if (target === 'arm64-macho') {
    const sz = Number(buf.readBigUInt64LE(32 + 72 + 40));
    const off = buf.readUInt32LE(32 + 72 + 48);
    return buf.subarray(off, off + sz);
  }
  throw new Error(`Unsupported target: ${target}`);
}

function verifyFourTargets(rc6, srcPath, outDir, baseName, extraFlags = []) {
  const x64 = path.join(outDir, `${baseName}.x64.o`);
  const w64 = path.join(outDir, `${baseName}.w64.obj`);
  const a64Elf = path.join(outDir, `${baseName}.a64.o`);
  const a64Macho = path.join(outDir, `${baseName}.macho.o`);

  for (const [tgt, out] of [
    ['x64-elf', x64],
    ['win64-coff', w64],
    ['arm64-elf', a64Elf],
    ['arm64-macho', a64Macho],
  ]) {
    const r = spawnSync(rc6, [srcPath, ...extraFlags, '--target', tgt, '-o', out], {
      env: CLEAN_ENV,
      encoding: 'utf8',
      timeout: 60000,
    });
    assert.equal(r.status, 0, `${baseName} --target ${tgt} failed: ${r.stderr}`);
  }

  const w64Buf = fs.readFileSync(w64);
  assert.equal(w64Buf.readUInt16LE(0), 0x8664, `${baseName} win64-coff machine must be 0x8664`);

  const elfBuf = fs.readFileSync(a64Elf);
  const machoBuf = fs.readFileSync(a64Macho);
  assert.equal(elfBuf.readUInt16LE(18), 183, `${baseName} arm64-elf e_machine must be EM_AARCH64`);
  assert.equal(machoBuf.readUInt32LE(0), 0xfeedfacf, `${baseName} arm64-macho magic must be MH_MAGIC_64`);

  const elfText = extractArm64Text('arm64-elf', elfBuf);
  const machoText = extractArm64Text('arm64-macho', machoBuf);
  assert.ok(elfText.length > 0, `${baseName} arm64 .text must be non-empty`);
  assert.ok(elfText.equals(machoText), `${baseName} arm64-elf vs arm64-macho .text mismatch (${elfText.length}B vs ${machoText.length}B)`);

  return { x64, w64, a64Elf, a64Macho, arm64TextBytes: elfText.length };
}

function resolveOrBootstrapRc6(tmp, rt6Obj) {
  const candidates = [process.env.RUNELLE_RC6, '/tmp/rc6_shared/rc6_3'].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }

  const rt4Obj = path.join(tmp, 'runtime-stage4.o');
  execFileSync('gcc', ['-std=c11', '-O2', '-c', RT4_SRC, '-o', rt4Obj], { env: CLEAN_ENV, timeout: 30000 });
  const boot = bootstrapStage4Compilers(path.join(tmp, 'boot'), ['linux-x64']);
  const rc4 = boot['linux-x64'];
  const c4 = (compiler, src, out) => {
    const r = spawnSync(compiler, [], { input: src, env: CLEAN_ENV, maxBuffer: 64 << 20, timeout: 120000 });
    assert.equal(r.status, 0, `${path.basename(compiler)} failed (${r.status}): ${r.stderr.toString('utf8')}`);
    fs.writeFileSync(out, r.stdout);
  };
  const rc4optSrc = fs.readFileSync(RC4_OPT_SRC);
  for (let i = 1; i <= 3; i++) {
    const prev = i === 1 ? rc4 : path.join(tmp, `rc4opt_${i - 1}`);
    const obj = path.join(tmp, `rc4opt_${i}.o`);
    const bin = path.join(tmp, `rc4opt_${i}`);
    c4(prev, rc4optSrc, obj);
    execFileSync('gcc', ['-no-pie', obj, rt4Obj, '-Wl,-z,noexecstack', '-o', bin], { env: CLEAN_ENV, timeout: 30000 });
  }
  const s0Obj = path.join(tmp, 's0.o');
  const s0 = path.join(tmp, 's0');
  c4(path.join(tmp, 'rc4opt_3'), fs.readFileSync(RC6_SSA_SRC), s0Obj);
  execFileSync('gcc', ['-no-pie', s0Obj, rt4Obj, '-Wl,-z,noexecstack', '-o', s0], { env: CLEAN_ENV, timeout: 30000 });

  for (let i = 1; i <= 3; i++) {
    const prev = i === 1 ? s0 : path.join(tmp, `rc6_${i - 1}`);
    const obj = path.join(tmp, `rc6_${i}.o`);
    const bin = path.join(tmp, `rc6_${i}`);
    const r = spawnSync(prev, [RC6_SELFHOST_SRC, '-o', obj], { env: CLEAN_ENV, timeout: 60000 });
    assert.equal(r.status, 0, `rc6 stage ${i} failed (${r.status}): ${r.stderr.toString('utf8')}`);
    execFileSync('gcc', ['-no-pie', obj, rt6Obj, '-Wl,-z,noexecstack', '-o', bin], { env: CLEAN_ENV, timeout: 30000 });
  }
  return path.join(tmp, 'rc6_3');
}

test('Wave-7I: stdlib/stage6/fmt.runelle (FmtBuf StringBuilder) & tools/stage6/runelle2-test.runelle (Native TAP Runner)', { skip: SKIP, timeout: 240000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s6-fmt-runner-'));
  try {
    const rt6Obj = path.join(tmp, 'runtime-stage6-vheap.o');
    execFileSync('gcc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic', '-c', RT6_VHEAP_SRC, '-o', rt6Obj], {
      env: CLEAN_ENV,
      timeout: 30000,
    });
    const rc6 = resolveOrBootstrapRc6(tmp, rt6Obj);

    const fmtObj = path.join(tmp, 'fmt.o');
    const fmtRmi = path.join(tmp, 'fmt.rmi');
    const runnerObj = path.join(tmp, 'runelle2-test.o');
    const runnerBin = path.join(tmp, 'runelle2-test');

    await t.test('1. stdlib/stage6/fmt.runelle: 4-target compile, bit-identical ARM64 .text, .rmi exports & native runtime verification (0 leaks)', () => {
      const cFmt = spawnSync(rc6, [FMT_SRC, '--lib', '--emit-rmi', fmtRmi, '-o', fmtObj], {
        env: CLEAN_ENV,
        encoding: 'utf8',
        timeout: 60000,
      });
      assert.equal(cFmt.status, 0, `fmt.runelle compile failed: ${cFmt.stderr}`);

      const rmiText = fs.readFileSync(fmtRmi, 'utf8');
      assert.match(rmiText, /^RMI1$/m);
      assert.match(rmiText, /^HASH [0-9a-f]{16}$/m);
      assert.match(rmiText, /^MODULE s6_fmt$/m);
      assert.match(rmiText, /^STRUCT FmtBuf 1 h:Handle$/m);
      for (const fnName of [
        'fmt_with_cap', 'fmt_new', 'fmt_free', 'fmt_len', 'fmt_clear',
        'fmt_push_byte', 'fmt_push_str', 'fmt_push_u64', 'fmt_push_i64',
        'fmt_push_hex', 'fmt_push_hex_padded', 'fmt_push_bool',
        'fmt_push_f64', 'fmt_push_f64_prec', 'fmt_to_string',
      ]) {
        assert.match(rmiText, new RegExp(`^FN ${fnName} `, 'm'), `missing export ${fnName} in fmt.rmi`);
      }

      verifyFourTargets(rc6, FMT_SRC, tmp, 's6_fmt', ['--lib']);

      // Comprehensive native test program importing fmt.rmi
      const fmtTestSrc = path.join(tmp, 'fmt_test_app.runelle');
      const fmtTestObj = path.join(tmp, 'fmt_test_app.o');
      const fmtTestBin = path.join(tmp, 'fmt_test_app');
      fs.writeFileSync(fmtTestSrc, `program
import s6_fmt

extern fn r6_free(h: Handle) -> i64
extern fn r6_print_str(s: str) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_bits_to_f64(bits: u64) -> f64
extern fn r6_vheap_live_handles() -> u64
extern fn r6_vheap_live_bytes() -> u64
extern fn r6_vheap_alloc_count() -> u64

fn flush_and_print(b: FmtBuf) -> i64 {
  let s: String = fmt_to_string(b)
  r6_print_str(s)
  r6_free(s)
  fmt_clear(b)
  return 0i64
}

fn main() -> i64 {
  let b: FmtBuf = fmt_new()

  // Basic string + byte + i64 (incl. INT64_MAX & INT64_MIN without overflow trap!)
  let lbl1: str = "i64="
  fmt_push_str(b, lbl1)
  r6_free(lbl1)
  fmt_push_i64(b, 0i64)
  fmt_push_byte(b, 44i64)
  fmt_push_i64(b, 42i64)
  fmt_push_byte(b, 44i64)
  fmt_push_i64(b, -1i64)
  fmt_push_byte(b, 44i64)
  fmt_push_i64(b, 9223372036854775807i64)
  fmt_push_byte(b, 44i64)
  // Construct INT64_MIN safely via signed cast of 0x8000000000000000u64
  let i64_min: i64 = i64(0x8000000000000000u64)
  fmt_push_i64(b, i64_min)
  flush_and_print(b)

  // u64 + hex + padded hex + bool (verify 0 extra heap allocs during primitive pushes!)
  let alloc_before: u64 = r6_vheap_alloc_count()
  fmt_push_u64(b, 0u64)
  fmt_push_byte(b, 44i64)
  fmt_push_u64(b, 1234567890u64)
  fmt_push_byte(b, 44i64)
  fmt_push_u64(b, 0xFFFFFFFFFFFFFFFFu64)
  fmt_push_byte(b, 124i64)
  fmt_push_hex(b, 0u64)
  fmt_push_byte(b, 44i64)
  fmt_push_hex(b, 255u64)
  fmt_push_byte(b, 44i64)
  fmt_push_hex(b, 0xdeadbeef12345678u64)
  fmt_push_byte(b, 44i64)
  fmt_push_hex_padded(b, 0x2au64, 8u64)
  fmt_push_byte(b, 124i64)
  fmt_push_bool(b, true)
  fmt_push_byte(b, 44i64)
  fmt_push_bool(b, false)
  let alloc_after: u64 = r6_vheap_alloc_count()
  flush_and_print(b)
  r6_print_u64(alloc_after - alloc_before)

  // f64 formatting: normal, zero, -0.0, negative, rounding, fixed prec, NaN, +-inf, scientific
  fmt_push_f64(b, 0.0)
  fmt_push_byte(b, 44i64)
  fmt_push_f64(b, r6_bits_to_f64(0x8000000000000000u64))
  fmt_push_byte(b, 44i64)
  fmt_push_f64(b, 3.25)
  fmt_push_byte(b, 44i64)
  fmt_push_f64(b, -42.5)
  fmt_push_byte(b, 44i64)
  fmt_push_f64(b, 3.1415926)
  fmt_push_byte(b, 44i64)
  fmt_push_f64_prec(b, 1.999, 2i64)
  fmt_push_byte(b, 44i64)
  fmt_push_f64_prec(b, 42.6, 0i64)
  fmt_push_byte(b, 44i64)
  fmt_push_f64_prec(b, 2.5, 3i64)
  flush_and_print(b)

  // Special IEEE-754 & scientific values
  fmt_push_f64(b, r6_bits_to_f64(0x7FF8000000000000u64))
  fmt_push_byte(b, 44i64)
  fmt_push_f64(b, r6_bits_to_f64(0x7FF0000000000000u64))
  fmt_push_byte(b, 44i64)
  fmt_push_f64(b, r6_bits_to_f64(0xFFF0000000000000u64))
  fmt_push_byte(b, 44i64)
  fmt_push_f64(b, 1.5e20)
  fmt_push_byte(b, 44i64)
  fmt_push_f64(b, 2.5e-6)
  fmt_push_byte(b, 44i64)
  fmt_push_f64(b, 9.9999999e20)
  flush_and_print(b)

  // Dynamic capacity growth past initial 64B (300 bytes)
  let mut i: i64 = 0i64
  while i < 30i64 {
    let chunk: str = "0123456789"
    fmt_push_str(b, chunk)
    r6_free(chunk)
    i = i + 1i64
  }
  r6_print_u64(fmt_len(b))
  let big: String = fmt_to_string(b)
  r6_free(big)
  fmt_free(b)

  r6_print_u64(r6_vheap_live_handles())
  r6_print_u64(r6_vheap_live_bytes())
  return 0i64
}
`);
      const cApp = spawnSync(rc6, [fmtTestSrc, '--import-rmi', fmtRmi, '-o', fmtTestObj], {
        env: CLEAN_ENV,
        encoding: 'utf8',
        timeout: 60000,
      });
      assert.equal(cApp.status, 0, `fmt_test_app compile failed: ${cApp.stderr}`);
      execFileSync('cc', ['-no-pie', fmtTestObj, fmtObj, rt6Obj, '-Wl,-z,noexecstack', '-o', fmtTestBin], {
        env: CLEAN_ENV,
        timeout: 30000,
      });
      assertCleanElfExe(fmtTestBin);

      const runRes = spawnSync(fmtTestBin, [], { env: CLEAN_ENV, encoding: 'utf8', timeout: 15000 });
      assert.equal(runRes.status, 0, `fmt_test_app failed (${runRes.status}): ${runRes.stderr}`);
      const lines = runRes.stdout.trim().split('\n');
      assert.deepEqual(lines, [
        'i64=0,42,-1,9223372036854775807,-9223372036854775808',
        '0,1234567890,18446744073709551615|0,ff,deadbeef12345678,0000002a|true,false',
        '0', // zero heap allocations during primitive pushes (in-place formatting!)
        '0.0,-0.0,3.25,-42.5,3.141593,2.00,43,2.500',
        'NaN,inf,-inf,1.5e+20,2.5e-6,1.0e+21',
        '300',
        '0', // r6_vheap_live_handles() == 0
        '0', // r6_vheap_live_bytes() == 0
      ]);
    });

    await t.test('2. tools/stage6/runelle2-test.runelle: 4-target compile, ARM64 .text identity & clean ELF binary', () => {
      verifyFourTargets(rc6, RUNNER_SRC, tmp, 'runelle2-test');

      const cRun = spawnSync(rc6, [RUNNER_SRC, '-o', runnerObj], {
        env: CLEAN_ENV,
        encoding: 'utf8',
        timeout: 60000,
      });
      assert.equal(cRun.status, 0, `runelle2-test compile failed: ${cRun.stderr}`);
      execFileSync('cc', ['-no-pie', runnerObj, rt6Obj, '-Wl,-z,noexecstack', '-o', runnerBin], {
        env: CLEAN_ENV,
        timeout: 30000,
      });
      assertCleanElfExe(runnerBin);
    });

    const runnerEnv = {
      ...CLEAN_ENV,
      RUNELLE_RC6: rc6,
      RUNELLE_RT6: rt6Obj,
      TMPDIR: tmp,
    };

    const runRunner = (args, env = runnerEnv) => spawnSync(runnerBin, args, {
      env,
      encoding: 'utf8',
      timeout: 60000,
    });

    await t.test('3. runelle2-test TAP execution: --version/--help, all-pass suite (incl. fmt.rmi import), mixed pass/fail/compile-err & sibling discovery', () => {
      // --version & --help
      const ver = runRunner(['--version']);
      assert.equal(ver.status, 0, ver.stderr);
      assert.equal(ver.stdout.trim(), 'runelle-test 2.0.0-stage6');

      const help = runRunner(['--help']);
      assert.equal(help.status, 0, help.stderr);
      assert.match(help.stdout, /TAP/);
      assert.match(help.stdout, /--import-rmi/);

      // Build test fixture files
      const suiteDir = path.join(tmp, 'tap_suite');
      fs.mkdirSync(suiteDir, { recursive: true });

      const tPass1 = path.join(suiteDir, 't_arith.runelle');
      fs.writeFileSync(tPass1, `program
fn main() -> i64 {
  let x: i64 = 6i64 * 7i64
  if x != 42i64 { return 1i64 }
  return 0i64
}
`);

      const tPass2 = path.join(suiteDir, 't_fmt_mod.runelle');
      fs.writeFileSync(tPass2, `program
import s6_fmt
extern fn r6_str_eq(a: str, b: str) -> i64
extern fn r6_free(h: Handle) -> i64
extern fn r6_vheap_live_handles() -> u64

fn main() -> i64 {
  let b: FmtBuf = fmt_new()
  let pref: str = "ok:"
  fmt_push_str(b, pref)
  r6_free(pref)
  fmt_push_i64(b, -99i64)
  fmt_push_byte(b, 58i64)
  fmt_push_bool(b, true)
  let s: String = fmt_to_string(b)
  let expected: str = "ok:-99:true"
  let eq: i64 = r6_str_eq(s, expected)
  r6_free(s)
  r6_free(expected)
  fmt_free(b)
  if eq == 0i64 { return 1i64 }
  if r6_vheap_live_handles() != 0u64 { return 2i64 }
  return 0i64
}
`);

      const tPass3 = path.join(suiteDir, 't_enum.runelle');
      fs.writeFileSync(tPass3, `program
enum Opt { Some(i64), None }
fn unwrap_or(o: Opt, def: i64) -> i64 {
  return match o {
    Opt::Some(v) => v,
    Opt::None => def,
  }
}
fn main() -> i64 {
  if unwrap_or(Opt::Some(10i64), 0i64) + unwrap_or(Opt::None, 5i64) != 15i64 {
    return 1i64
  }
  return 0i64
}
`);

      const tFailExit1 = path.join(suiteDir, 't_fail_exit1.runelle');
      fs.writeFileSync(tFailExit1, `program
fn main() -> i64 { return 1i64 }
`);

      const tFailTrap2 = path.join(suiteDir, 't_fail_geis.runelle');
      fs.writeFileSync(tFailTrap2, `program
fn main() -> i64 {
  geis 1i64 == 2i64
  return 0i64
}
`);

      const tFailCompile = path.join(suiteDir, 't_fail_compile.runelle');
      fs.writeFileSync(tFailCompile, `program
enum E { A, B }
fn bad(e: E) -> i64 {
  return match e { E::A => 1i64 }
}
fn main() -> i64 { return bad(E::A) }
`);

      // (a) All-pass 3-file suite (with --import-rmi fmt.rmi auto-linking fmt.o!) -> exit 0
      const passRes = runRunner(['--import-rmi', fmtRmi, tPass1, tPass2, tPass3]);
      assert.equal(passRes.status, 0, `all-pass TAP suite failed (${passRes.status}):\n${passRes.stdout}\n${passRes.stderr}`);
      const passLines = passRes.stdout.trim().split('\n');
      assert.equal(passLines[0], 'TAP version 13');
      assert.equal(passLines[1], '1..3');
      assert.match(passLines[2], /^ok 1 - .*t_arith\.runelle # \d+\.\dms$/);
      assert.match(passLines[3], /^ok 2 - .*t_fmt_mod\.runelle # \d+\.\dms$/);
      assert.match(passLines[4], /^ok 3 - .*t_enum\.runelle # \d+\.\dms$/);
      assert.equal(passLines[5], '# tests 3');
      assert.equal(passLines[6], '# pass 3');
      assert.equal(passLines[7], '# fail 0');
      assert.match(passLines[8], /^# duration_ms \d+\.\d$/);
      const totalMs = Number(passLines[8].slice('# duration_ms '.length));
      assert.ok(totalMs > 0, `expected positive TAP duration_ms, got ${passLines[8]}`);
      for (const ln of passLines.slice(2, 5)) {
        const m = ln.match(/# (\d+\.\d)ms$/);
        assert.ok(m && Number(m[1]) > 0, `expected positive per-test ms timing in: ${ln}`);
      }

      // (b) Mixed suite (1 pass, 1 exit-1, 1 geis exit-2, 1 compile error) -> exit 1
      const mixRes = runRunner([tPass1, tFailExit1, tFailTrap2, tFailCompile]);
      assert.equal(mixRes.status, 1, `mixed suite must exit 1, got ${mixRes.status}`);
      const mixLines = mixRes.stdout.trim().split('\n');
      assert.equal(mixLines[0], 'TAP version 13');
      assert.equal(mixLines[1], '1..4');
      assert.match(mixLines[2], /^ok 1 - .*t_arith\.runelle # \d+\.\dms$/);
      assert.match(mixLines[3], /^not ok 2 - .*t_fail_exit1\.runelle # \d+\.\dms \(exit 1\)$/);
      assert.match(mixLines[4], /^not ok 3 - .*t_fail_geis\.runelle # \d+\.\dms \(exit 2\)$/);
      assert.match(mixLines[5], /^not ok 4 - .*t_fail_compile\.runelle # \d+\.\dms \(compile failed: exit \d+\)$/);
      assert.equal(mixLines[6], '# tests 4');
      assert.equal(mixLines[7], '# pass 1');
      assert.equal(mixLines[8], '# fail 3');

      // (c) --expect-exit 2 on geis trap test -> exit 0
      const trapOk = runRunner(['--expect-exit', '2', tFailTrap2]);
      assert.equal(trapOk.status, 0, trapOk.stdout + trapOk.stderr);
      assert.match(trapOk.stdout, /^ok 1 - .*t_fail_geis\.runelle # \d+\.\dms$/m);

      // (d) Missing file reported cleanly as TAP not ok -> exit 1
      const missingRes = runRunner([path.join(suiteDir, 'does_not_exist.runelle')]);
      assert.equal(missingRes.status, 1);
      assert.match(missingRes.stdout, /^not ok 1 - .*does_not_exist\.runelle # \d+\.\dms \(file not found\)$/m);

      // (e) Sibling auto-discovery without RUNELLE_RC6 / RUNELLE_RT6 env vars
      const sibDir = path.join(tmp, 'runner_sibling');
      fs.mkdirSync(sibDir, { recursive: true });
      const sibBin = path.join(sibDir, 'runelle2-test');
      fs.copyFileSync(runnerBin, sibBin);
      fs.copyFileSync(rc6, path.join(sibDir, 'rc6_3'));
      fs.copyFileSync(rt6Obj, path.join(sibDir, 'runtime-stage6-vheap.o'));
      fs.chmodSync(sibBin, 0o755);
      fs.chmodSync(path.join(sibDir, 'rc6_3'), 0o755);

      const sibRes = spawnSync(sibBin, [tPass1, tPass3], {
        env: { ...CLEAN_ENV, TMPDIR: tmp },
        encoding: 'utf8',
        timeout: 60000,
      });
      assert.equal(sibRes.status, 0, `sibling runner failed: ${sibRes.stdout}\n${sibRes.stderr}`);
      assert.match(sibRes.stdout, /^# pass 2$/m);
      assert.match(sibRes.stdout, /^# fail 0$/m);
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
