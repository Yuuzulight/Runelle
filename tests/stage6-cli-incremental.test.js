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

const CLI_SRC = path.join(REPO_ROOT, 'tools', 'stage6', 'runelle2-cli.runelle');
const BUILD_GRAPH_JS = path.join(REPO_ROOT, 'tools', 'stage6', 'build-graph.js');
const {
  buildGraph,
  parseRmi,
  parseRmiFile,
  topoSortModules,
} = require(BUILD_GRAPH_JS);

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

test('Stage-6 native CLI (runelle2) & .rmi content-hash incremental DAG build graph', { skip: SKIP, timeout: 240000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s6-cli-inc-'));
  try {
    // Compile latest runtime-stage6-vheap.c strictly under C11
    const rt6Obj = path.join(tmp, 'runtime-stage6-vheap.o');
    execFileSync('gcc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic', '-c', RT6_VHEAP_SRC, '-o', rt6Obj], {
      env: CLEAN_ENV,
      timeout: 30000,
    });

    const rc6 = resolveOrBootstrapRc6(tmp, rt6Obj);
    const cliObj = path.join(tmp, 'runelle2-cli.o');
    const cliBin = path.join(tmp, 'runelle2');

    await t.test('1. Compile & link pure Stage-6c runelle2-cli natively (libc.so.6 only, GNU_STACK RW, zero r4_*) & 4-target portability', () => {
      const cRes = spawnSync(rc6, [CLI_SRC, '-o', cliObj], { env: CLEAN_ENV, encoding: 'utf8', timeout: 60000 });
      assert.equal(cRes.status, 0, `rc6_3 failed on runelle2-cli.runelle: ${cRes.stderr}`);
      execFileSync('cc', ['-no-pie', cliObj, rt6Obj, '-Wl,-z,noexecstack', '-o', cliBin], {
        env: CLEAN_ENV,
        timeout: 30000,
      });
      assertCleanElfExe(cliBin);

      // Verify runelle2-cli.runelle also cross-compiles cleanly to win64-coff, arm64-elf & arm64-macho with identical ARM64 .text
      const w64 = path.join(tmp, 'runelle2-cli.obj');
      const a64Elf = path.join(tmp, 'runelle2-cli.arm64.o');
      const a64Macho = path.join(tmp, 'runelle2-cli.macho.o');
      for (const [tgt, out] of [['win64-coff', w64], ['arm64-elf', a64Elf], ['arm64-macho', a64Macho]]) {
        const r = spawnSync(rc6, [CLI_SRC, '--target', tgt, '-o', out], { env: CLEAN_ENV, encoding: 'utf8', timeout: 60000 });
        assert.equal(r.status, 0, `rc6_3 --target ${tgt} failed on runelle2-cli.runelle: ${r.stderr}`);
      }
      assert.equal(fs.readFileSync(w64).readUInt16LE(0), 0x8664);
      const elfBuf = fs.readFileSync(a64Elf);
      const machoBuf = fs.readFileSync(a64Macho);
      const elfShoff = Number(elfBuf.readBigUInt64LE(40));
      const elfTextOff = Number(elfBuf.readBigUInt64LE(elfShoff + 64 + 24));
      const elfTextSz = Number(elfBuf.readBigUInt64LE(elfShoff + 64 + 32));
      const machoTextSz = Number(machoBuf.readBigUInt64LE(32 + 72 + 40));
      const machoTextOff = machoBuf.readUInt32LE(32 + 72 + 48);
      assert.ok(
        elfBuf.subarray(elfTextOff, elfTextOff + elfTextSz).equals(machoBuf.subarray(machoTextOff, machoTextOff + machoTextSz)),
        'runelle2-cli arm64-elf vs arm64-macho .text words must be bit-identical',
      );
    });

    const cliEnv = {
      ...CLEAN_ENV,
      RUNELLE_RC6: rc6,
      RUNELLE_RT6: rt6Obj,
      TMPDIR: tmp,
    };

    const runCli = (args, env = cliEnv) => spawnSync(cliBin, args, {
      env,
      encoding: 'utf8',
      timeout: 60000,
    });

    await t.test('2. runelle2 --version, --help, rmi-hash, check, build & run end-to-end', () => {
      // --version
      const ver = runCli(['--version']);
      assert.equal(ver.status, 0, ver.stderr);
      assert.equal(ver.stdout.trim(), 'runelle 2.0.0-stage6');

      // --help
      const help = runCli(['--help']);
      assert.equal(help.status, 0, help.stderr);
      assert.match(help.stdout, /runelle 2\.0\.0-stage6/);
      assert.match(help.stdout, /\bbuild\b/);
      assert.match(help.stdout, /\brun\b/);
      assert.match(help.stdout, /\bcheck\b/);
      assert.match(help.stdout, /\brmi-hash\b/);

      // unknown command fails cleanly with stderr
      const badCmd = runCli(['no-such-cmd']);
      assert.equal(badCmd.status, 1);
      assert.match(badCmd.stderr, /unknown command/);

      // Prepare library + consumer program
      const cliWork = path.join(tmp, 'cli_work');
      fs.mkdirSync(cliWork, { recursive: true });
      const depSrc = path.join(cliWork, 'math_dep.runelle');
      const depObj = path.join(cliWork, 'math_dep.o');
      const depRmi = path.join(cliWork, 'math_dep.rmi');
      fs.writeFileSync(depSrc, `module math_dep
export fn triple_plus(x: i64) -> i64 {
  return x * 3i64 + 1i64
}
`);

      // build --lib --emit-rmi -o
      const bLib = runCli(['build', depSrc, '--lib', '--emit-rmi', depRmi, '-o', depObj]);
      assert.equal(bLib.status, 0, `build --lib failed: ${bLib.stderr}`);
      assert.ok(fs.existsSync(depObj), 'expected math_dep.o');
      assert.ok(fs.existsSync(depRmi), 'expected math_dep.rmi');

      // rmi-hash matches RMI1 file HASH line & supports -o
      const parsedRmi = parseRmiFile(depRmi);
      const rh = runCli(['rmi-hash', depRmi]);
      assert.equal(rh.status, 0, `rmi-hash failed: ${rh.stderr}`);
      assert.match(rh.stdout.trim(), /^[0-9a-f]{16}$/);
      assert.equal(rh.stdout.trim(), parsedRmi.hash);

      const hashOut = path.join(cliWork, 'math_dep.hash');
      const rhOut = runCli(['rmi-hash', depRmi, '-o', hashOut]);
      assert.equal(rhOut.status, 0, rhOut.stderr);
      assert.equal(fs.readFileSync(hashOut, 'utf8').trim(), parsedRmi.hash);

      // rmi-hash rejects non-RMI1 file
      const badRmi = path.join(cliWork, 'not_rmi.txt');
      fs.writeFileSync(badRmi, 'NOT_RMI\nHASH 0000000000000000\n');
      const rhBad = runCli(['rmi-hash', badRmi]);
      assert.notEqual(rhBad.status, 0);

      // Consumer app using --import-rmi & CLI args
      const appSrc = path.join(cliWork, 'app.runelle');
      fs.writeFileSync(appSrc, `program
import math_dep
extern fn r6_argc() -> i64
extern fn r6_argv(i: i64) -> Handle
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_str(s: str) -> i64
extern fn r6_free(h: Handle) -> i64

fn main() -> i64 {
  r6_print_i64(triple_plus(13i64))
  let ac: i64 = r6_argc()
  r6_print_i64(ac - 1i64)
  let mut i: i64 = 1i64
  while i < ac {
    let a: Handle = r6_argv(i)
    r6_print_str(a)
    r6_free(a)
    i = i + 1i64
  }
  return 0i64
}
`);

      // check (valid)
      const chkOk = runCli(['check', appSrc, '--import-rmi', depRmi]);
      assert.equal(chkOk.status, 0, `check valid failed: ${chkOk.stderr}`);
      assert.ok(!fs.existsSync(path.join(cliWork, 'app.o')), 'check must discard object output');

      // check (invalid: non-exhaustive match)
      const badSrc = path.join(cliWork, 'bad_check.runelle');
      fs.writeFileSync(badSrc, `program
enum State { A, B, C }
fn f(s: State) -> i64 {
  return match s {
    State::A => 1i64,
    State::B => 2i64,
  }
}
fn main() -> i64 { return f(State::A) }
`);
      const chkBad = runCli(['check', badSrc]);
      assert.notEqual(chkBad.status, 0, 'check must reject non-exhaustive match');

      // build --emit-exe (auto-links sibling math_dep.o + runtime-stage6-vheap.o)
      const appExe = path.join(cliWork, 'app_bin');
      const bExe = runCli(['build', appSrc, '--import-rmi', depRmi, '--emit-exe', appExe]);
      assert.equal(bExe.status, 0, `build --emit-exe failed: ${bExe.stderr}`);
      assertCleanElfExe(appExe);
      const runBuilt = spawnSync(appExe, ['hello', 'stage6'], { env: CLEAN_ENV, encoding: 'utf8', timeout: 15000 });
      assert.equal(runBuilt.status, 0, runBuilt.stderr);
      assert.deepEqual(runBuilt.stdout.trim().split('\n'), ['40', '2', 'hello', 'stage6']);

      // build -o <exe> (native executable directly via -o without .o suffix)
      const appExe2 = path.join(cliWork, 'app_bin_o');
      const bExe2 = runCli(['build', appSrc, '--import-rmi', depRmi, '-o', appExe2]);
      assert.equal(bExe2.status, 0, `build -o <exe> failed: ${bExe2.stderr}`);
      assertCleanElfExe(appExe2);
      const runBuilt2 = spawnSync(appExe2, ['direct'], { env: CLEAN_ENV, encoding: 'utf8', timeout: 15000 });
      assert.equal(runBuilt2.status, 0, runBuilt2.stderr);
      assert.deepEqual(runBuilt2.stdout.trim().split('\n'), ['40', '1', 'direct']);

      // build cross-target objects (--target arm64-elf, --target win64-coff)
      const a64Obj = path.join(cliWork, 'math_dep.arm64.o');
      const bA64 = runCli(['build', depSrc, '--lib', '--target', 'arm64-elf', '-o', a64Obj]);
      assert.equal(bA64.status, 0, bA64.stderr);
      const a64Buf = fs.readFileSync(a64Obj);
      assert.equal(a64Buf.subarray(0, 4).toString('binary'), '\x7fELF');
      assert.equal(a64Buf.readUInt16LE(18), 183, 'expected EM_AARCH64 (183)');

      const w64Obj = path.join(cliWork, 'math_dep.obj');
      const bW64 = runCli(['build', depSrc, '--lib', '--target', 'win64-coff', '-o', w64Obj]);
      assert.equal(bW64.status, 0, bW64.stderr);
      assert.equal(fs.readFileSync(w64Obj).readUInt16LE(0), 0x8664, 'expected AMD64 COFF');

      // run <src.runelle> [-- args...]
      const rCmd = runCli(['run', appSrc, '--import-rmi', depRmi, '--', 'alpha', 'beta', '42']);
      assert.equal(rCmd.status, 0, `run failed: ${rCmd.stderr}`);
      assert.deepEqual(rCmd.stdout.trim().split('\n'), ['40', '3', 'alpha', 'beta', '42']);

      // run propagates non-zero exit code from user program
      const rcSrc = path.join(cliWork, 'ret7.runelle');
      fs.writeFileSync(rcSrc, 'program\nfn main() -> i64 { return 7i64 }\n');
      const r7 = runCli(['run', rcSrc]);
      assert.equal(r7.status, 7, `expected exit code 7 from run, got ${r7.status}`);

      // Sibling auto-discovery without RUNELLE_RC6 / RUNELLE_RT6 env vars
      const sibDir = path.join(tmp, 'sibling_bin');
      fs.mkdirSync(sibDir, { recursive: true });
      const sibCli = path.join(sibDir, 'runelle2');
      fs.copyFileSync(cliBin, sibCli);
      fs.copyFileSync(rc6, path.join(sibDir, 'rc6_3'));
      fs.copyFileSync(rt6Obj, path.join(sibDir, 'runtime-stage6-vheap.o'));
      fs.chmodSync(sibCli, 0o755);
      fs.chmodSync(path.join(sibDir, 'rc6_3'), 0o755);
      const sibRun = spawnSync(sibCli, ['run', appSrc, '--import-rmi', depRmi, '--', 'sib'], {
        env: { ...CLEAN_ENV, TMPDIR: tmp },
        encoding: 'utf8',
        timeout: 60000,
      });
      assert.equal(sibRun.status, 0, `sibling run failed: ${sibRun.stderr}`);
      assert.deepEqual(sibRun.stdout.trim().split('\n'), ['40', '1', 'sib']);
    });

    await t.test('runelle2 build --emit-cdylib: native SysV calls, private symbols, trapped faults and closed exports', () => {
      const dir = path.join(tmp, 'cdylib with spaces');
      fs.mkdirSync(dir);
      const src = path.join(dir, 'math.runelle');
      const so = path.join(dir, 'libmath.so');
      const hdr = path.join(dir, 'math.h');
      const args = ['build', src, '--emit-cdylib', so, '--emit-header', hdr];
      const libSource = `module maths
fn internal(x: i64) -> i64 { return x + 1i64 }
export fn sum(x: i64, y: i64) -> i64 { return internal(x) + y }
export fn quot(x: i32, y: i32) -> i32 { return x / y }
export fn plus(x: u64) -> u64 { return x + 1u64 }
export fn mixed(a: i32, b: f32, c: u64, d: f64) -> f64 { return f64(a) + f64(b) + f64(c) + d }
export fn half(x: f32) -> f32 { return x * 0.5f32 }
export fn answer() -> i64 { return 42i64 }
export fn guard(x: i64) { geis(x != 0i64) return }
`;
      fs.writeFileSync(src, libSource);
      const build = runCli(args, { ...cliEnv, RUNELLE_RT6: '/missing/runtime.o' });
      assert.equal(build.status, 0, build.stderr);
      const header = fs.readFileSync(hdr, 'utf8');
      assert.match(header, /extern "C"/);
      assert.match(header, /int32_t rn6_sum\(int64_t a0, int64_t a1, int64_t \*out\);/);
      assert.doesNotMatch(header, /internal|r6i_/);
      const symbols = execFileSync('nm', ['-D', '--defined-only', so], { env: CLEAN_ENV, encoding: 'utf8' });
      assert.deepEqual(symbols.trim().split('\n').map(s => s.split(/\s+/).pop()).sort(),
        ['answer','guard','half','mixed','plus','quot','sum'].map(s => 'rn6_' + s));
      const dyn = execFileSync('readelf', ['-d', so], { env: CLEAN_ENV, encoding: 'utf8' });
      assert.doesNotMatch(dyn, /TEXTREL/);
      const caller = path.join(dir, 'call.c');
      const exe = path.join(dir, 'call');
      fs.writeFileSync(caller, `#include "math.h"
#include <assert.h>
#include <dlfcn.h>
#include <pthread.h>
#include <stddef.h>
static void *worker(void *arg) {
  (void)arg;
  for (int i = 0; i < 100; ++i) {
    int64_t x = 9;
    assert(rn6_sum(INT64_MAX, 1, &x) == 3 && x == 9);
    assert(rn6_sum(20, 21, &x) == 0 && x == 42);
  }
  return NULL;
}
int main(void) {
  assert(dlsym(RTLD_DEFAULT, "rn6_sum") != NULL);
  assert(dlsym(RTLD_DEFAULT, "r6i_sum") == NULL);
  int64_t x = 0;
  int32_t y = 8;
  uint64_t z = 4;
  double d = 0;
  float f = 0;
  assert(rn6_answer(NULL) == 2);
  assert(rn6_answer(&x) == 0 && x == 42);
  assert(rn6_guard(0) == 2 && rn6_guard(1) == 0);
  assert(rn6_sum(9007199254740993LL, -9007199254740992LL, &x) == 0 && x == 2);
  assert(rn6_quot(INT32_MIN, -1, &y) == 3 && y == 8);
  assert(rn6_quot(3, 0, &y) == 3 && y == 8);
  assert(rn6_quot(-7, 2, &y) == 0 && y == -3);
  assert(rn6_plus(UINT64_MAX, &z) == 0 && z == 0);
  assert(rn6_mixed(-2, 0.5f, 3, 0.25, &d) == 0 && d == 1.75);
  assert(rn6_half(1.25f, &f) == 0 && f == 0.625f);
  pthread_t t;
  assert(!pthread_create(&t, NULL, worker, NULL));
  worker(NULL);
  assert(!pthread_join(t, NULL));
  return 0;
}
`);
      execFileSync('cc', ['-std=c11','-Wall','-Wextra','-Werror',caller,so,'-ldl','-pthread','-o',exe], { env: CLEAN_ENV });
      execFileSync(exe, [], { env: CLEAN_ENV, timeout: 10000 });

      const original = fs.readFileSync(so);
      for (const extra of [['-o', so], ['--target','win64-coff'], ['--lib','--emit-exe',so],
        ['--link-obj',cliObj], ['--runtime',rt6Obj], ['--emit-cdylib',so], ['--emit-header',hdr]]) {
        assert.notEqual(runCli([...args, ...extra]).status, 0, String(extra));
      }
      assert.notEqual(runCli(['build', src, '--emit-header', hdr]).status, 0);
      assert.notEqual(runCli(['build', src, '--emit-cdylib']).status, 0);
      assert.notEqual(runCli(args, { ...cliEnv, RUNELLE_CC: '/bin/false' }).status, 0);
      for (const body of [
        'fn private_fn() -> i64 { return 1i64 }',
        'import other export fn ok() -> i64 { return 1i64 }',
        'export struct Item { x: i64 } export fn ok() -> i64 { return 1i64 }',
        'export fn one() -> i64 { return 1i64 } fn one() -> i64 { return 2i64 }',
        'export fn large(' + Array.from({length:33}, (_, i) => 'x'+i+': i64').join(',') + ') -> i64 { return x0 }',
        'export fn identity(a: Handle) -> Handle { return a }',
        'struct Pair { x: i64, y: i64 } export fn flat(a: Pair) -> i64 { return a.x }',
        'extern fn host() -> i64 export fn call() -> i64 { return host() }',
        'export fn unsupported(x: Bool) -> Bool { return x }',
        'fn r6_abort(x: i64) -> i64 { return x } export fn api() -> i64 { return 1i64 }',
        'fn read(p: u64) -> i64 { return ptr_get8(p, 0u64, 1u64) } export fn api() -> i64 { return 1i64 }',
      ]) {
        fs.writeFileSync(src, 'module invalid\n' + body + '\n');
        const bad = runCli(args);
        assert.notEqual(bad.status, 0, body);
        assert.match(bad.stderr, /cdylib/);
      }
      assert.deepEqual(fs.readFileSync(so), original);
      assert.equal(fs.readFileSync(hdr, 'utf8'), header);
      assert.equal(fs.readdirSync(dir).some(s => s.startsWith('.rn6-')), false);
      fs.writeFileSync(src, 'module maths\ngrant art answer() -> i64 { return 42i64 }\n');
      // A failure to publish the second file cannot strand a fresh header
      // for the wrong .so or overwrite a previously published pair.
      assert.notEqual(runCli(['build', src, '--emit-cdylib', so]).status, 0);
      assert.equal(fs.existsSync(path.join(dir,'libmath.h')), false);
      assert.deepEqual(fs.readFileSync(so), original);
      const alt = path.join(dir,'new.so');
      assert.notEqual(runCli(['build',src,'--emit-cdylib',alt,'--emit-header',hdr]).status, 0);
      assert.equal(fs.existsSync(alt), false);
      assert.equal(fs.readFileSync(hdr,'utf8'), header);
      const spell = runCli(['build', src, '--emit-cdylib', alt]);
      assert.equal(spell.status, 0, spell.stderr);
      assert.match(fs.readFileSync(path.join(dir,'new.h'),'utf8'), /rn6_answer/);
      const stage = (target, out) => ['build',src,'--target',target,'--emit-cdylib',out,'--stage-link'];
      const dll = path.join(dir,'stage.dll');
      const win = stage('win64-coff',dll);
      const noLink = {...cliEnv,RUNELLE_CC:'/bin/false'};
      for (const invalid of [['build',src,'--stage-link'], [...win,'--stage-link'],
        win.slice(0,-1), stage('arm64-macho',dll), stage('arm64-elf',dll)]) {
        assert.notEqual(runCli(invalid).status,0);
      }
      // A collision on the third name must roll back both new files.
      fs.writeFileSync(dll+'.c','old shim');
      assert.notEqual(runCli(win,noLink).status,0);
      assert.equal(fs.readFileSync(dll+'.c','utf8'),'old shim');
      assert.equal(fs.existsSync(dll+'.obj'),false);
      assert.equal(fs.existsSync(path.join(dir,'stage.h')),false);
      fs.unlinkSync(dll+'.c');
      for (const [target,suffix] of [['win64-coff','dll'],['arm64-macho','dylib'],['arm64-elf','so']]) {
        const base = path.join(dir,target);
        const name = base+'.'+suffix;
        const built = runCli(stage(target,name),noLink);
        assert.equal(built.status,0,built.stderr);
        assert.equal(fs.existsSync(name),false);
        assert.match(fs.readFileSync(base+'.h','utf8'),/rn6_answer/);
        assert.match(fs.readFileSync(name+'.c','utf8'),/r6i_answer/);
        assert.ok(fs.readFileSync(name+(suffix==='dll'?'.obj':'.o')).includes('r6i_answer'));
        assert.notEqual(runCli(stage(target,name),noLink).status,0);
      }
      const params = Array.from({length:9},(_,i)=>'a'+i+': i64').join(', ');
      fs.writeFileSync(src,'module maths\nexport fn many('+params+') -> i64 { return a8 }\n');
      for (const [target,ext] of [['arm64-elf','so'],['arm64-macho','dylib']]) {
        assert.notEqual(runCli(stage(target,path.join(dir,'many.'+ext)),noLink).status,0);
        assert.equal(fs.existsSync(path.join(dir,'many.h')),false);
      }
      assert.equal(runCli(win,noLink).status,0);
      fs.writeFileSync(src,libSource);
      for (const sub of ['@file', '-o']) {
        fs.mkdirSync(path.join(dir, sub));
        const built = spawnSync(cliBin, ['build','math.runelle','--emit-cdylib',sub+'/lib.so'],
          { env:cliEnv, cwd:dir, encoding:'utf8', timeout:10000 });
        assert.equal(built.status, 0, built.stderr);
        assert.ok(fs.existsSync(path.join(dir,sub,'lib.so')));
      }
    });

    await t.test('3. build-graph.js 3-module DAG (base -> mid -> app): no-op skip (0/3), body-only skip downstream (1/3 + relink), ABI change cascade (3/3)', () => {
      const projDir = path.join(tmp, 'dag_proj');
      const srcDir = path.join(projDir, 'src');
      fs.mkdirSync(srcDir, { recursive: true });

      const basePath = path.join(srcDir, 'base.runelle');
      const midPath = path.join(srcDir, 'mid.runelle');
      const appPath = path.join(srcDir, 'app.runelle');
      const outExe = path.join(projDir, 'build', 'app');

      fs.writeFileSync(basePath, `module base
export struct Pair { a: i64, b: i64 }

export fn base_val(x: i64) -> i64 {
  return x * 2i64 + 5i64
}

export fn base_pair(x: i64) -> Pair {
  return Pair { a: x, b: base_val(x) }
}
`);

      fs.writeFileSync(midPath, `module mid
import base

export fn mid_calc(x: i64) -> i64 {
  let p: Pair = base_pair(x)
  return p.a + p.b + 10i64
}
`);

      fs.writeFileSync(appPath, `program
import mid
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn main() -> i64 {
  r6_print_i64(mid_calc(5i64))
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`);

      const manifestPath = path.join(projDir, 'runelle2.json');
      fs.writeFileSync(manifestPath, JSON.stringify({
        name: 'dag-demo',
        target: 'x64-elf',
        out: 'build/app',
        modules: [
          { name: 'app', src: 'src/app.runelle', deps: ['mid'], entry: true },
          { name: 'mid', src: 'src/mid.runelle', deps: ['base'] },
          { name: 'base', src: 'src/base.runelle', deps: [] },
        ],
      }, null, 2));

      const runGraphCli = (extraArgs = []) => {
        const r = spawnSync(process.execPath, [
          BUILD_GRAPH_JS,
          '--manifest', manifestPath,
          '--rc6', rc6,
          '--rt6', rt6Obj,
          '--json',
          ...extraArgs,
        ], { encoding: 'utf8', timeout: 60000 });
        assert.equal(r.status, 0, `build-graph.js failed (${r.status}): ${r.stderr}`);
        return JSON.parse(r.stdout);
      };

      // Initial cold build: topo order base -> mid -> app, compiles 3/3
      const b1 = runGraphCli();
      assert.deepEqual(b1.order, ['base', 'mid', 'app']);
      assert.deepEqual(b1.compiled, ['base', 'mid', 'app']);
      assert.deepEqual(b1.skipped, []);
      assert.equal(b1.relinked, true);
      assertCleanElfExe(outExe);

      const r1 = spawnSync(outExe, [], { env: CLEAN_ENV, encoding: 'utf8', timeout: 15000 });
      assert.equal(r1.status, 0, r1.stderr);
      // base_val(5) = 15, mid_calc(5) = 5 + 15 + 10 = 30
      assert.deepEqual(r1.stdout.trim().split('\n'), ['30', '0']);

      // Verify .runelle-cache/graph.json fields & parity with native `runelle2 rmi-hash`
      const graphJsonPath = path.join(projDir, '.runelle-cache', 'graph.json');
      assert.ok(fs.existsSync(graphJsonPath), 'expected .runelle-cache/graph.json');
      const cache1 = JSON.parse(fs.readFileSync(graphJsonPath, 'utf8'));
      const baseHash1 = cache1.modules.base.emitted_rmi_hash;
      assert.match(baseHash1, /^[0-9a-f]{16}$/);
      assert.match(cache1.modules.base.source_sha256, /^[0-9a-f]{64}$/);
      assert.deepEqual(cache1.modules.mid.dep_rmi_hashes, { base: baseHash1 });

      const nativeHash = runCli(['rmi-hash', cache1.modules.base.rmi_path]);
      assert.equal(nativeHash.status, 0, nativeHash.stderr);
      assert.equal(nativeHash.stdout.trim(), baseHash1, 'build-graph RMI hash must match native runelle2 rmi-hash');

      // (a) Clean no-op rebuild: 0/3 compiled, no relink
      const b2 = runGraphCli();
      assert.deepEqual(b2.compiled, []);
      assert.deepEqual(b2.skipped, ['base', 'mid', 'app']);
      assert.equal(b2.relinked, false);

      // (b) Body-only edit in `base`: RMI1 HASH unchanged -> ONLY `base` recompiled (1/3),
      //     `mid` & `app` skipped, relinked directly with updated behavior!
      fs.writeFileSync(basePath, `module base
export struct Pair { a: i64, b: i64 }

export fn base_val(x: i64) -> i64 {
  return x * 2i64 + 50i64
}

export fn base_pair(x: i64) -> Pair {
  return Pair { a: x, b: base_val(x) }
}
`);

      const b3 = runGraphCli();
      assert.deepEqual(b3.compiled, ['base'], 'body-only edit must compile ONLY base (1/3)');
      assert.deepEqual(b3.skipped, ['mid', 'app'], 'downstream mid & app must be skipped when base RMI HASH is unchanged');
      assert.equal(b3.modules.base.emitted_rmi_hash, baseHash1, 'base RMI1 HASH must remain unchanged on body-only edit');
      assert.equal(b3.modules.base.rmi_changed, false);
      assert.equal(b3.relinked, true, 'must relink directly after base.o changed');

      const r3 = spawnSync(outExe, [], { env: CLEAN_ENV, encoding: 'utf8', timeout: 15000 });
      assert.equal(r3.status, 0, r3.stderr);
      // base_val(5) = 60, mid_calc(5) = 5 + 60 + 10 = 75
      assert.deepEqual(r3.stdout.trim().split('\n'), ['75', '0']);

      // (c) ABI/signature change in `base` (without touching mid.runelle or app.runelle!):
      //     base RMI1 HASH changes -> invalidates & rebuilds mid + app downstream!
      fs.writeFileSync(basePath, `module base
export struct Pair { a: i64, b: i64 }

export fn base_val(x: i64) -> i64 {
  return x * 3i64 + 100i64
}

export fn base_pair(x: i64) -> Pair {
  return Pair { a: x, b: base_val(x) }
}

export fn base_bonus(k: i64) -> i64 {
  return k + 7i64
}
`);

      const b4 = runGraphCli();
      assert.notEqual(b4.modules.base.emitted_rmi_hash, baseHash1, 'ABI change in base must change RMI1 HASH');
      assert.equal(b4.modules.base.rmi_changed, true);
      assert.deepEqual(b4.compiled, ['base', 'mid', 'app'], 'ABI change in base must rebuild base, mid, and app (3/3)');
      assert.deepEqual(b4.skipped, []);
      assert.equal(b4.relinked, true);

      const r4 = spawnSync(outExe, [], { env: CLEAN_ENV, encoding: 'utf8', timeout: 15000 });
      assert.equal(r4.status, 0, r4.stderr);
      // base_val(5) = 115, mid_calc(5) = 5 + 115 + 10 = 130
      assert.deepEqual(r4.stdout.trim().split('\n'), ['130', '0']);
    });

    await t.test('4. build-graph.js CLI --module list, cross-targets, cycle detection & --stage4-compat fallback', () => {
      // Cycle detection & unknown dep validation
      assert.throws(() => topoSortModules([
        { name: 'a', src: 'a.runelle', deps: ['b'] },
        { name: 'b', src: 'b.runelle', deps: ['a'] },
      ]), /cycle/i);
      assert.throws(() => topoSortModules([
        { name: 'a', src: 'a.runelle', deps: ['missing'] },
      ]), /unknown module/i);

      // parseRmi validation
      const parsed = parseRmi('RMI1\nHASH 0123456789abcdef\nMODULE demo\nABI sysv-x64\nFN f 0 -> i64\nEND\n');
      assert.equal(parsed.hash, '0123456789abcdef');
      assert.equal(parsed.moduleName, 'demo');
      assert.throws(() => parseRmi('BAD\nHASH 0123456789abcdef\n'), /Invalid RMI1/);

      // CLI --module list + cross-targets (win64-coff, arm64-elf, arm64-macho)
      const xDir = path.join(tmp, 'xtarget_dag');
      fs.mkdirSync(xDir, { recursive: true });
      const mA = path.join(xDir, 'a.runelle');
      const mB = path.join(xDir, 'b.runelle');
      fs.writeFileSync(mA, `module a\nexport fn inc(x: i64) -> i64 { return x + 1i64 }\n`);
      fs.writeFileSync(mB, `module b\nimport a\nexport fn inc2(x: i64) -> i64 { return inc(inc(x)) }\n`);

      for (const tgt of ['win64-coff', 'arm64-elf', 'arm64-macho']) {
        const res = buildGraph({
          modules: [
            { name: 'a', src: mA, deps: [] },
            { name: 'b', src: mB, deps: ['a'] },
          ],
          target: tgt,
          cacheDir: path.join(xDir, `cache-${tgt}`),
          rc6,
          rt6: rt6Obj,
        });
        assert.deepEqual(res.compiled, ['a', 'b']);
        assert.equal(res.relinked, false);
        const buf = fs.readFileSync(res.objects.b);
        if (tgt === 'win64-coff') assert.equal(buf.readUInt16LE(0), 0x8664);
        if (tgt === 'arm64-elf') assert.equal(buf.readUInt16LE(18), 183);
        if (tgt === 'arm64-macho') assert.equal(buf.readUInt32LE(0), 0xfeedfacf);

        // Second cross-target run skips 2/2
        const res2 = buildGraph({
          modules: [
            { name: 'a', src: mA, deps: [] },
            { name: 'b', src: mB, deps: ['a'] },
          ],
          target: tgt,
          cacheDir: path.join(xDir, `cache-${tgt}`),
          rc6,
          rt6: rt6Obj,
        });
        assert.deepEqual(res2.compiled, []);
        assert.deepEqual(res2.skipped, ['a', 'b']);
      }

      // --stage4-compat fallback test (zero-arg Stage-4 program via CLI --module)
      const s4Dir = path.join(tmp, 's4_compat_dag');
      fs.mkdirSync(s4Dir, { recursive: true });
      const s4Lib = path.join(s4Dir, 's4lib.runelle');
      const s4Main = path.join(s4Dir, 's4main.runelle');
      const s4Out = path.join(s4Dir, 's4app');
      fs.writeFileSync(s4Lib, `fn helper(x: Int) -> Int {\n  return x * 6\n}\n`);
      fs.writeFileSync(s4Main, `fn main() -> Int {\n  let v: Int = helper(7)\n  write(48 + (v / 10))\n  write(48 + (v % 10))\n  write(10)\n  return 0\n}\n`);

      const s4Cache = path.join(s4Dir, '.runelle-cache');
      const s4Cmd1 = spawnSync(process.execPath, [
        BUILD_GRAPH_JS,
        '--stage4-compat',
        '--module', `s4lib=${s4Lib}`,
        '--module', `s4main=${s4Main}:s4lib`,
        '--entry', 's4main',
        '--cache-dir', s4Cache,
        '-o', s4Out,
        '--json',
      ], { encoding: 'utf8', timeout: 120000 });
      assert.equal(s4Cmd1.status, 0, `stage4-compat build failed: ${s4Cmd1.stderr}`);
      const s4Res1 = JSON.parse(s4Cmd1.stdout);
      assert.equal(s4Res1.mode, 'stage4-compat');
      assert.deepEqual(s4Res1.compiled, ['s4lib', 's4main']);
      assert.equal(s4Res1.relinked, true);

      const s4Run = spawnSync(s4Out, [], { env: CLEAN_ENV, encoding: 'utf8', timeout: 15000 });
      assert.equal(s4Run.status, 0, s4Run.stderr);
      assert.equal(s4Run.stdout.trim(), '42');

      // Second stage4-compat build skips compilation & relink
      const s4Cmd2 = spawnSync(process.execPath, [
        BUILD_GRAPH_JS,
        '--stage4-compat',
        '--module', `s4lib=${s4Lib}`,
        '--module', `s4main=${s4Main}:s4lib`,
        '--entry', 's4main',
        '--cache-dir', s4Cache,
        '-o', s4Out,
        '--json',
      ], { encoding: 'utf8', timeout: 120000 });
      assert.equal(s4Cmd2.status, 0, s4Cmd2.stderr);
      const s4Res2 = JSON.parse(s4Cmd2.stdout);
      assert.deepEqual(s4Res2.compiled, []);
      assert.deepEqual(s4Res2.skipped, ['s4lib', 's4main']);
      assert.equal(s4Res2.relinked, false);
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
