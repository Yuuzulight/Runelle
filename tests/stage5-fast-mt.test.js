'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const BOOT_DIR = path.join(REPO_ROOT, 'bootstrap');
const X64_DIR = path.join(BOOT_DIR, 'linux', 'x64');
const STAGE4_DIR = path.join(X64_DIR, 'stage4');
const STDLIB_S4_DIR = path.join(REPO_ROOT, 'stdlib', 'stage4');

const RC4_SRC_PATH = path.join(STAGE4_DIR, 'runellec4.runelle');
const RC4OPT_SRC_PATH = path.join(STAGE4_DIR, 'runellec4-opt.runelle');
const RC5OPT_SRC_PATH = path.join(STAGE4_DIR, 'runellec5-opt.runelle');
const RT4_SRC_PATH = path.join(STAGE4_DIR, 'runtime-stage4.c');
const RT4_PORTABLE_PATH = path.join(STAGE4_DIR, 'runtime-stage4-portable.c');
const RT5_FAST_PATH = path.join(STAGE4_DIR, 'runtime-stage4-fast.c');
const RT5_MT_PATH = path.join(STAGE4_DIR, 'runtime-stage4-mt.c');
const DRIVER_SH = path.join(STAGE4_DIR, 'stage4-build.sh');
const RUNELLEC3_SRC_PATH = path.join(X64_DIR, 'runellec.runelle');
const BENCH_JSON_PATH = path.join(STAGE4_DIR, 'results-stage5-bench.json');
const MT_CROSS_JS = path.join(REPO_ROOT, 'tools', 'ci', 'stage4-mt-cross-verify.js');

const FROZEN_RT4_SHA256 = 'c59cd5da3b3f3e22832dd0ca3beeca43e6f51c52d9242e54e68e8448a6f7835d';
const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };
const SKIP = process.platform !== 'linux' || process.arch !== 'x64';
const sha = buf => createHash('sha256').update(buf).digest('hex');

function runBounded(exe, args = [], opts = {}) {
  const { input, cwd, env = CLEAN_ENV } = opts;
  const r = spawnSync('/usr/bin/setpriv', [
    '--no-new-privs', '/usr/bin/prlimit', '--cpu=10', '--', exe, ...args,
  ], {
    cwd,
    env,
    input,
    maxBuffer: 32 << 20,
    timeout: 20000,
  });
  if (r.error) throw r.error;
  return r;
}

function mustBounded(exe, input, cwd, env) {
  const r = runBounded(exe, [], { input, cwd, env });
  assert.equal(r.status, 0, `${exe} exited ${r.status}: ${r.stderr.toString()}`);
  return r.stdout;
}

function assertCleanElfExe(exePath, env) {
  const ph = execFileSync('readelf', ['-lW', exePath], { encoding: 'utf8', env, timeout: 15000 });
  assert.match(ph, /GNU_STACK.* RW /, `${exePath} must have non-executable GNU_STACK RW`);
  const dyn = execFileSync('readelf', ['-d', exePath], { encoding: 'utf8', env, timeout: 15000 });
  const needed = [...dyn.matchAll(/\(NEEDED\)\s+Shared library:\s+\[([^\]]+)\]/g)].map(m => m[1]);
  assert.deepEqual(needed, ['libc.so.6'], `${exePath}: expected NEEDED [libc.so.6] only, got ${JSON.stringify(needed)}`);
}

function definedGlobals(objPath, env) {
  const out = execFileSync('nm', ['-g', '--defined-only', '-f', 'posix', objPath], { encoding: 'utf8', env, timeout: 15000 });
  return new Set(out.trim().split('\n').filter(Boolean).map(l => l.split(/\s+/)[0]));
}

function bootstrapRunellec3(rootDir, env) {
  const dir = path.join(rootDir, 'rc3-seed');
  fs.mkdirSync(dir);
  const entrySrc = fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'entry.S'), 'utf8')
    .replace(/^\.endmacro$/gm, '.endm');
  fs.writeFileSync(path.join(dir, 'entry.S'), entrySrc);
  fs.writeFileSync(path.join(dir, 'runtime.c'), fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'runtime.c')));

  const entryObj = path.join(dir, 'entry.o');
  const runtimeObj = path.join(dir, 'runtime.o');
  const rt4Obj = path.join(dir, 'runtime-stage4.o');
  const rt5Obj = path.join(dir, 'runtime-stage4-fast.o');
  const rtMtObj = path.join(dir, 'runtime-stage4-mt.o');
  const rtPortObj = path.join(dir, 'runtime-stage4-portable.o');

  execFileSync('cc', [
    '-c', 'entry.S', '-D__exit=_exit',
    ...['start', 'read', 'write', 'get', 'put', 'abort'].map(s => `-D_runelle_${s}=runelle_${s}`),
    '-o', entryObj,
  ], { cwd: dir, env, timeout: 15000 });
  execFileSync('cc', ['-O2', '-c', 'runtime.c', '-o', runtimeObj], { cwd: dir, env, timeout: 15000 });
  execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT4_SRC_PATH, '-o', rt4Obj], { cwd: dir, env, timeout: 15000 });
  execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT5_FAST_PATH, '-o', rt5Obj], { cwd: dir, env, timeout: 15000 });
  execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT4_PORTABLE_PATH, '-o', rtPortObj], { cwd: dir, env, timeout: 15000 });
  execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT5_MT_PATH, '-o', rtMtObj], { cwd: dir, env, timeout: 15000 });

  fs.writeFileSync(path.join(dir, 'seed.js'), fs.readFileSync(path.join(BOOT_DIR, 'seed.js')));
  fs.writeFileSync(path.join(dir, 'hist.runelle'), fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'compiler-f8228236.runelle')));
  execFileSync(process.execPath, ['seed.js', 'hist.runelle', 'seed.bin'], { cwd: dir, timeout: 15000 });

  const wrapLink = (name, raw) => {
    fs.writeFileSync(path.join(dir, `${name}.raw`), raw);
    execFileSync('as', ['--64', '-o', `${name}.o`], {
      cwd: dir, env,
      input: `.section .runelle,"ax",@progbits\n.globl _blobcode\n_blobcode:\n.incbin "${name}.raw"\n`,
      timeout: 15000,
    });
    execFileSync('cc', [runtimeObj, entryObj, `${name}.o`, '-Wl,-z,noexecstack', '-o', name], { cwd: dir, env, timeout: 15000 });
    return path.join(dir, name);
  };

  const snapSrc = fs.readFileSync(path.join(BOOT_DIR, 'compiler.runelle'));
  const histSrc = fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'compiler-f8228236.runelle'));
  const rc3Src = fs.readFileSync(RUNELLEC3_SRC_PATH);
  const s0 = wrapLink('s0', fs.readFileSync(path.join(dir, 'seed.bin')));
  const hist = wrapLink('hist', mustBounded(s0, histSrc, dir, env));
  const s1 = wrapLink('s1', mustBounded(hist, snapSrc, dir, env));
  const s3 = wrapLink('s3', mustBounded(s1, snapSrc, dir, env));
  const rc1 = wrapLink('rc1', mustBounded(s3, rc3Src, dir, env));
  fs.writeFileSync(path.join(dir, 'rc2.o'), mustBounded(rc1, rc3Src, dir, env));
  execFileSync('cc', [runtimeObj, entryObj, 'rc2.o', '-Wl,-z,noexecstack', '-o', 'rc2'], { cwd: dir, env, timeout: 15000 });
  fs.writeFileSync(path.join(dir, 'rc3.o'), mustBounded(path.join(dir, 'rc2'), rc3Src, dir, env));
  execFileSync('cc', [runtimeObj, entryObj, 'rc3.o', '-Wl,-z,noexecstack', '-o', 'rc3'], { cwd: dir, env, timeout: 15000 });

  return {
    rc3Exe: path.join(dir, 'rc3'),
    entryObj,
    rt4Obj,
    rt5Obj,
    rtPortObj,
    rtMtObj,
  };
}

function selfHostChain(dir, startExe, srcBuf, rtObj, prefix, env) {
  fs.mkdirSync(dir, { recursive: true });
  const digests = {};
  for (let stage = 1; stage <= 3; stage++) {
    const prev = stage === 1 ? startExe : path.join(dir, `${prefix}_${stage - 1}`);
    const obj = mustBounded(prev, srcBuf, dir, env);
    const objPath = path.join(dir, `${prefix}_${stage}.o`);
    const exePath = path.join(dir, `${prefix}_${stage}`);
    fs.writeFileSync(objPath, obj);
    execFileSync('cc', [rtObj, objPath, '-Wl,-z,noexecstack', '-o', exePath], { cwd: dir, env, timeout: 15000 });
    digests[`o${stage}`] = sha(obj);
    digests[`e${stage}`] = sha(fs.readFileSync(exePath));
  }
  assert.equal(digests.o2, digests.o3, `${prefix}_2.o !== ${prefix}_3.o`);
  assert.equal(digests.e2, digests.e3, `${prefix}_2 !== ${prefix}_3`);
  return { exe: path.join(dir, `${prefix}_3`), obj: path.join(dir, `${prefix}_3.o`), digests };
}

const F64_DECLS = `
extern fn r4_f64_new() -> Int
extern fn r4_f64_from_i32(v: Int) -> Int
extern fn r4_f64_to_i32(h: Int) -> Int
extern fn r4_f64_get(h: Int) -> Int
extern fn r4_f64_set(h: Int, v: Int) -> Int
extern fn r4_f64_add(dst: Int, a: Int, b: Int) -> Int
extern fn r4_f64_sub(dst: Int, a: Int, b: Int) -> Int
extern fn r4_f64_mul(dst: Int, a: Int, b: Int) -> Int
extern fn r4_f64_div(dst: Int, a: Int, b: Int) -> Int
extern fn r4_f64_sqrt(dst: Int, a: Int) -> Int
extern fn r4_f64_lt(a: Int, b: Int) -> Int
extern fn r4_f64_eq(a: Int, b: Int) -> Int
extern fn r4_f64_free(h: Int) -> Int
`;

test.describe('Stage-5 Fast Runtime, Inline/SSE2 Compiler & MT Sharded Heap', { skip: SKIP }, () => {
  let tmp;
  let cleanEnv;
  let poisonEnv;
  let rt4Obj;
  let rt5Obj;
  let rtPortObj;
  let rtMtObj;
  let rc4optExe;
  let rc5optExe;
  let runADigests;
  let runBDigests;

  function buildProg(compilerExe, rtObj, name, src, libs = []) {
    const srcPath = path.join(tmp, `${name}.runelle`);
    const exePath = path.join(tmp, name);
    const objPath = path.join(tmp, `${name}.o`);
    fs.writeFileSync(srcPath, src);
    execFileSync('/bin/sh', [
      DRIVER_SH, 'build',
      '--rc4', compilerExe,
      '--runtime-obj', rtObj,
      ...libs.flatMap(l => ['--lib', path.join(STDLIB_S4_DIR, `${l}.runelle`)]),
      srcPath,
      '-o', exePath,
      '--emit-obj', objPath,
    ], { cwd: tmp, env: poisonEnv, timeout: 20000 });
    return { exePath, objPath };
  }

  test.before(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-stage5-test-'));
    const poisonDir = path.join(tmp, 'poison');
    fs.mkdirSync(poisonDir);
    cleanEnv = { ...CLEAN_ENV, TMPDIR: tmp };
    poisonEnv = { PATH: `${poisonDir}:/usr/bin:/bin`, LC_ALL: 'C', TMPDIR: tmp };
    for (const tool of ['node', 'rustc', 'as']) {
      fs.writeFileSync(
        path.join(poisonDir, tool),
        `#!/bin/sh\necho "FORBIDDEN_TOOL_INVOKED:${tool}" >&2\nexit 99\n`,
        { mode: 0o755 }
      );
    }

    const seeded = bootstrapRunellec3(tmp, cleanEnv);
    rt4Obj = seeded.rt4Obj;
    rt5Obj = seeded.rt5Obj;
    rtPortObj = seeded.rtPortObj;
    rtMtObj = seeded.rtMtObj;

    const s4Dir = path.join(tmp, 'rc4-base');
    execFileSync('/bin/sh', [
      DRIVER_SH, 'bootstrap',
      '--runellec3', seeded.rc3Exe,
      '--entry-obj', seeded.entryObj,
      '--runtime-obj', rt4Obj,
      '--out-dir', s4Dir,
    ], { cwd: tmp, env: poisonEnv, timeout: 20000 });

    const rc4opt = selfHostChain(
      path.join(tmp, 'rc4opt'),
      path.join(s4Dir, 'rc4_3'),
      fs.readFileSync(RC4OPT_SRC_PATH),
      rt4Obj,
      'rc4opt',
      poisonEnv
    );
    rc4optExe = rc4opt.exe;

    const opt5Src = fs.readFileSync(RC5OPT_SRC_PATH);
    const runA = selfHostChain(path.join(tmp, 'rc5-runA'), rc4optExe, opt5Src, rt5Obj, 'rc5opt', poisonEnv);
    const runB = selfHostChain(path.join(tmp, 'rc5-runB'), rc4optExe, opt5Src, rt5Obj, 'rc5opt', poisonEnv);
    rc5optExe = runA.exe;
    runADigests = runA.digests;
    runBDigests = runB.digests;
  });

  test.after(() => {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  });

  test('frozen runtime-stage4.c unchanged and ABI supersets + libc.so.6-only hygiene hold', () => {
    assert.equal(sha(fs.readFileSync(RT4_SRC_PATH)), FROZEN_RT4_SHA256);

    const s4Syms = definedGlobals(path.join(tmp, 'rc3-seed', 'runtime-stage4.o'), cleanEnv);
    const fastSyms = definedGlobals(rt5Obj, cleanEnv);
    for (const sym of s4Syms) assert(fastSyms.has(sym), `runtime-stage4-fast.o missing symbol ${sym}`);
    for (const req of [
      'r4_fast_slots', 'r4_fast_f64', 'r4_fast_f64_gen',
      'r4_f64_new', 'r4_f64_from_i32', 'r4_f64_to_i32',
      'r4_f64_add', 'r4_f64_sub', 'r4_f64_mul', 'r4_f64_div',
      'r4_f64_sqrt', 'r4_f64_lt', 'r4_f64_eq', 'r4_f64_free',
      'r4_f64_get', 'r4_f64_set',
    ]) {
      assert(fastSyms.has(req), `runtime-stage4-fast.o missing required symbol ${req}`);
    }

    const portSyms = definedGlobals(rtPortObj, cleanEnv);
    const mtSyms = definedGlobals(rtMtObj, cleanEnv);
    assert.deepEqual([...mtSyms].sort(), [...portSyms].sort(), 'runtime-stage4-mt.o symbol surface must match portable');

    // Also confirm clang -Wall -Wextra -Werror builds both new runtimes cleanly
    execFileSync('clang', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT5_FAST_PATH, '-o', path.join(tmp, 'fast-clang.o')], { env: cleanEnv, timeout: 15000 });
    execFileSync('clang', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT5_MT_PATH, '-o', path.join(tmp, 'mt-clang.o')], { env: cleanEnv, timeout: 15000 });

    assertCleanElfExe(rc5optExe, cleanEnv);
  });

  test('rc5opt_2 === rc5opt_3 bit-identical fixed point across two clean poison-shimmed runs', () => {
    assert.equal(runADigests.o2, runADigests.o3);
    assert.equal(runADigests.e2, runADigests.e3);
    assert.equal(runADigests.o3, runBDigests.o3);
    assert.equal(runADigests.e3, runBDigests.e3);
  });

  test('zero C-ABI calls for r4_get32/set32/get8/set8/len and native SSE2 instructions emitted', () => {
    const src = `
program
${F64_DECLS}
fn exercise(h: Int, a: Int, b: Int, c: Int) -> Int {
  r4_set32(h, 0, 42)
  r4_set8(h, 4, 99)
  let x = r4_get32(h, 0) + r4_get8(h, 4) + r4_len(h)
  r4_f64_set(a, 9)
  r4_f64_set(b, 4)
  r4_f64_add(c, a, b)
  r4_f64_sub(c, c, b)
  r4_f64_mul(c, c, b)
  r4_f64_div(c, c, b)
  r4_f64_sqrt(c, c)
  let cmp = r4_f64_lt(b, a) + r4_f64_eq(c, c)
  return x + r4_f64_get(c) + r4_f64_to_i32(c) + cmp
}
fn main() -> Int {
  let h = alloc(16)
  let a = r4_f64_new()
  let b = r4_f64_new()
  let c = r4_f64_new()
  let res = exercise(h, a, b, c)
  geis res == (42 + 99 + 16 + 3 + 3 + 2)
  free(h) r4_f64_free(a) r4_f64_free(b) r4_f64_free(c)
  io_println("INLINE_SSE2_OK")
  return 0
}
`;
    const built = buildProg(rc5optExe, rt5Obj, 'inline_sse2', src, ['mem', 'io']);
    assertCleanElfExe(built.exePath, cleanEnv);
    const r = runBounded(built.exePath, [], { env: cleanEnv });
    assert.equal(r.status, 0, r.stderr.toString());
    assert.equal(r.stdout.toString(), 'INLINE_SSE2_OK\n');

    const relocs = execFileSync('readelf', ['-r', built.objPath], { encoding: 'utf8', env: cleanEnv });
    for (const forbidden of ['r4_get32', 'r4_set32', 'r4_get8', 'r4_set8', 'r4_len',
      'r4_f64_get', 'r4_f64_set', 'r4_f64_to_i32', 'r4_f64_add', 'r4_f64_sub',
      'r4_f64_mul', 'r4_f64_div', 'r4_f64_sqrt', 'r4_f64_lt', 'r4_f64_eq']) {
      assert(!relocs.includes(` ${forbidden} `), `Expected zero relocation calls to ${forbidden}`);
    }
    const dis = execFileSync('objdump', ['-d', '-M', 'intel', built.objPath], { encoding: 'utf8', env: cleanEnv });
    for (const insn of ['movsd', 'addsd', 'subsd', 'mulsd', 'divsd', 'sqrtsd', 'ucomisd', 'cvtsi2sd', 'cvttsd2si']) {
      assert(new RegExp(`\\b${insn}\\b`).test(dis), `Expected native SSE2 instruction ${insn} in disassembly`);
    }
  });

  test('100% exit-2 / exit-3 trap parity (rc5opt_3 inline vs rc4opt_3 C fallback) + hoist soundness', () => {
    const cases = [
      ['slot0_zero', 2, 'return r4_get32(0, 0)'],
      ['slot0_gen1', 2, 'return r4_get32(131072, 0)'],
      ['neg_handle', 2, 'return r4_get32(-1, 0)'],
      ['min_handle', 2, 'return r4_len(-2147483648)'],
      ['gen0_handle', 2, 'return r4_get8(1, 0)'],
      ['uaf_get32', 2, 'let h = r4_alloc(8) r4_free(h) return r4_get32(h, 0)'],
      ['uaf_set32', 2, 'let h = r4_alloc(8) r4_free(h) return r4_set32(h, 0, 1)'],
      ['uaf_get8', 2, 'let h = r4_alloc(8) r4_free(h) return r4_get8(h, 0)'],
      ['uaf_set8', 2, 'let h = r4_alloc(8) r4_free(h) return r4_set8(h, 0, 1)'],
      ['uaf_len', 2, 'let h = r4_alloc(8) r4_free(h) return r4_len(h)'],
      ['wrong_gen_reuse', 2, 'let h1 = r4_alloc(8) r4_free(h1) let h2 = r4_alloc(8) r4_set32(h2, 0, 5) return r4_get32(h1, 0)'],
      ['double_free', 2, 'let h = r4_alloc(8) r4_free(h) return r4_free(h)'],
      ['oob_byte_read', 2, 'let h = r4_alloc(4) return r4_get8(h, 4)'],
      ['oob_byte_write', 2, 'let h = r4_alloc(4) return r4_set8(h, 14, 1)'],
      ['oob_word_read', 2, 'let h = r4_alloc(8) return r4_get32(h, 2)'],
      ['oob_word_write', 2, 'let h = r4_alloc(8) return r4_set32(h, 2, 7)'],
      ['neg_idx_get8', 2, 'let h = r4_alloc(8) let mut k = -1 return r4_get8(h, k)'],
      ['neg_idx_set8', 2, 'let h = r4_alloc(8) let mut k = -1 return r4_set8(h, k, 1)'],
      ['neg_idx_get32', 2, 'let h = r4_alloc(8) let mut k = -1 return r4_get32(h, k)'],
      ['neg_idx_set32', 2, 'let h = r4_alloc(8) let mut k = -1 return r4_set32(h, k, 1)'],
      ['len3_word_read', 2, 'let h = r4_alloc(3) return r4_get32(h, 0)'],
      ['len3_word_write', 2, 'let h = r4_alloc(3) return r4_set32(h, 0, 9)'],
      ['len3_word_dyn', 2, 'let h = r4_alloc(3) let mut i = 0 return r4_get32(h, i)'],
      ['len7_word1', 2, 'let h = r4_alloc(7) let mut i = 1 return r4_get32(h, i)'],
      ['len0_byte0', 2, 'let h = r4_alloc(0) return r4_get8(h, 0)'],
      ['len0_word0', 2, 'let h = r4_alloc(0) return r4_get32(h, 0)'],
      ['huge_word_imm', 2, 'let h = r4_alloc(16) return r4_get32(h, 536870911)'],
      ['i32_add_ovf', 3, 'let mut x = 2147483647 return x + 1'],
      ['i32_sub_ovf', 3, 'let mut x = -2147483648 return x - 1'],
      ['i32_mul_ovf', 3, 'let mut x = -2147483648 let mut y = -1 return x * y'],
      ['i32_div0', 3, 'let mut x = 10 let mut y = 0 return x / y'],
      ['i32_intmin_div_neg1', 3, 'let mut x = -2147483648 let mut y = -1 return x / y'],
      ['i32_intmin_rem_neg1', 3, 'let mut x = -2147483648 let mut y = -1 return x % y'],
      // Preheader hoist soundness checks
      ['hoist_zero_trip', 0, 'let bad = 0 let mut i = 0 while i < 0 { r4_get32(bad, 0) i = i + 1 } return 0'],
      ['hoist_cond_branch', 0, 'let bad = 0 let mut i = 0 while i < 3 { if i == 99 { r4_get32(bad, 0) } i = i + 1 } return 0'],
      ['hoist_fault_order', 3, 'let bad = 0 let mut i = 0 let mut z = 0 while i < 2 { let t = 1 / z let v = r4_get32(bad, 0) i = i + 1 + t + v } return 0'],
    ];

    const hdr = `
program
extern fn r4_alloc(b: Int) -> Int
extern fn r4_free(h: Int) -> Int
extern fn r4_len(h: Int) -> Int
extern fn r4_get8(h: Int, i: Int) -> Int
extern fn r4_set8(h: Int, i: Int, v: Int) -> Int
extern fn r4_get32(h: Int, i: Int) -> Int
extern fn r4_set32(h: Int, i: Int, v: Int) -> Int
`;
    for (const [id, wantExit, body] of cases) {
      const src = `${hdr}fn main() -> Int { ${body} }\n`;
      const b4 = buildProg(rc4optExe, rt5Obj, `trap4_${id}`, src);
      const b5 = buildProg(rc5optExe, rt5Obj, `trap5_${id}`, src);
      const r4 = runBounded(b4.exePath, [], { env: cleanEnv });
      const r5 = runBounded(b5.exePath, [], { env: cleanEnv });
      assert.equal(r4.status, wantExit, `rc4opt_3 ${id}: expected exit ${wantExit}, got ${r4.status}`);
      assert.equal(r5.status, wantExit, `rc5opt_3 ${id}: expected exit ${wantExit}, got ${r5.status}`);
    }
  });

  test('SSE2 f64 accuracy, IEEE-754 edge cases, aliasing & trap parity (inline vs C fallback)', () => {
    const okSrc = `
program
${F64_DECLS}
fn main() -> Int {
  let a = r4_f64_from_i32(1)
  let b = r4_f64_from_i32(3)
  let c = r4_f64_new()
  let d = r4_f64_new()
  let neg0 = r4_f64_new()
  let pos0 = r4_f64_from_i32(0)
  let neg1 = r4_f64_from_i32(-1)
  let nan = r4_f64_new()

  // 1/3 * 3000 -> 1000
  r4_f64_div(c, a, b)
  r4_f64_set(d, 3000)
  r4_f64_mul(c, c, d)
  geis r4_f64_to_i32(c) == 1000

  // sqrt(2) * 1000000 -> 1414213
  r4_f64_set(a, 2)
  r4_f64_sqrt(a, a) // aliasing sqrt(a, a)
  r4_f64_set(d, 1000000)
  r4_f64_mul(c, a, d)
  geis r4_f64_get(c) == 1414213

  // Aliasing add/sub/mul/div
  r4_f64_set(a, 7)
  r4_f64_add(a, a, a)
  geis r4_f64_to_i32(a) == 14
  r4_f64_sub(a, a, a)
  geis r4_f64_to_i32(a) == 0
  r4_f64_set(a, 6)
  r4_f64_mul(a, a, a)
  geis r4_f64_to_i32(a) == 36
  r4_f64_div(a, a, a)
  geis r4_f64_to_i32(a) == 1

  // -0.0 == +0.0 and NaN comparisons
  r4_f64_mul(neg0, pos0, neg1)
  geis r4_f64_eq(neg0, pos0) == 1
  geis r4_f64_lt(neg0, pos0) == 0
  r4_f64_sqrt(nan, neg1)
  geis r4_f64_eq(nan, nan) == 0
  geis r4_f64_lt(nan, pos0) == 0
  geis r4_f64_lt(pos0, nan) == 0

  // Exact INT32_MIN (-2147483648.0) and 2147483647.9 truncation
  r4_f64_set(a, -2147483648)
  geis r4_f64_to_i32(a) == -2147483648
  r4_f64_set(a, 2147483647)
  r4_f64_set(b, 1)
  r4_f64_set(d, 2)
  r4_f64_div(b, b, d)
  r4_f64_add(a, a, b)
  geis r4_f64_to_i32(a) == 2147483647

  // Preheader-cached f64 loop
  let acc = r4_f64_from_i32(0)
  let step = r4_f64_from_i32(2)
  let mut i = 0
  while i < 50 {
    r4_f64_add(acc, acc, step)
    i = i + 1
  }
  geis r4_f64_to_i32(acc) == 100

  r4_f64_free(a) r4_f64_free(b) r4_f64_free(c) r4_f64_free(d)
  r4_f64_free(neg0) r4_f64_free(pos0) r4_f64_free(neg1) r4_f64_free(nan)
  r4_f64_free(acc) r4_f64_free(step)
  io_println("F64_OK")
  return 0
}
`;
    const b4 = buildProg(rc4optExe, rt5Obj, 'f64_ok_4', okSrc, ['io']);
    const b5 = buildProg(rc5optExe, rt5Obj, 'f64_ok_5', okSrc, ['io']);
    for (const b of [b4, b5]) {
      const r = runBounded(b.exePath, [], { env: cleanEnv });
      assert.equal(r.status, 0, r.stderr.toString());
      assert.equal(r.stdout.toString(), 'F64_OK\n');
    }

    const f64Traps = [
      ['f64_nan_to_i32', 3, 'let a = r4_f64_from_i32(-1) r4_f64_sqrt(a, a) return r4_f64_to_i32(a)'],
      ['f64_nan_get', 3, 'let a = r4_f64_from_i32(-1) r4_f64_sqrt(a, a) return r4_f64_get(a)'],
      ['f64_pinf', 3, 'let a = r4_f64_from_i32(1) let z = r4_f64_from_i32(0) r4_f64_div(a, a, z) return r4_f64_to_i32(a)'],
      ['f64_ninf', 3, 'let a = r4_f64_from_i32(-1) let z = r4_f64_from_i32(0) r4_f64_div(a, a, z) return r4_f64_to_i32(a)'],
      ['f64_ovf_hi', 3, 'let a = r4_f64_from_i32(2147483647) let b = r4_f64_from_i32(1) r4_f64_add(a, a, b) return r4_f64_to_i32(a)'],
      ['f64_ovf_lo', 3, 'let a = r4_f64_from_i32(-2147483648) let b = r4_f64_from_i32(1) r4_f64_sub(a, a, b) return r4_f64_to_i32(a)'],
      ['f64_h_zero', 2, 'return r4_f64_get(0)'],
      ['f64_h_neg', 2, 'return r4_f64_set(-1, 5)'],
      ['f64_h_gen0', 2, 'return r4_f64_get(1)'],
      ['f64_h_slot0_gen1', 2, 'return r4_f64_get(65536)'],
      ['f64_h_gen_hi', 2, 'return r4_f64_get(1073741825)'],
      ['f64_uaf_add', 2, 'let a = r4_f64_new() r4_f64_free(a) return r4_f64_add(a, a, a)'],
      ['f64_uaf_lt', 2, 'let a = r4_f64_new() let b = r4_f64_new() r4_f64_free(a) return r4_f64_lt(b, a)'],
      ['f64_uaf_reuse', 2, 'let a = r4_f64_new() r4_f64_free(a) let b = r4_f64_new() r4_f64_set(b, 5) return r4_f64_get(a)'],
      ['f64_double_free', 2, 'let a = r4_f64_new() r4_f64_free(a) return r4_f64_free(a)'],
    ];
    for (const [id, wantExit, body] of f64Traps) {
      const src = `program\n${F64_DECLS}\nfn main() -> Int { ${body} }\n`;
      const t4 = buildProg(rc4optExe, rt5Obj, `f64t4_${id}`, src);
      const t5 = buildProg(rc5optExe, rt5Obj, `f64t5_${id}`, src);
      assert.equal(runBounded(t4.exePath, [], { env: cleanEnv }).status, wantExit, `rc4opt_3 ${id}`);
      assert.equal(runBounded(t5.exePath, [], { env: cleanEnv }).status, wantExit, `rc5opt_3 ${id}`);
    }
  });

  test('Standard and Spell syntax parity under rc5opt_3', () => {
    const stdSrc = `
program
const BASE: Int = 7
fn sum_buf(n: Int) -> Int {
  let b = alloc(n * 4)
  let mut i = 0
  while i < n {
    set32(b, i, i + BASE)
    i = i + 1
  }
  let mut acc = 0
  i = 0
  while i < n {
    acc = acc + get32(b, i)
    i = i + 1
  }
  free(b)
  return acc
}
fn main() -> Int {
  geis sum_buf(10) == 115
  io_println("SYNTAX_OK")
  return 0
}
`;
    const spellSrc = `
system
rune BASE: Int = 7
art sum_buf(n: Int) -> Int {
  bind b = alloc(n * 4)
  bind mut i = 0
  while i < n {
    set32(b, i, i + BASE)
    set i = i + 1
  }
  bind mut acc = 0
  set i = 0
  while i < n {
    set acc = acc + get32(b, i)
    set i = i + 1
  }
  free(b)
  return acc
}
art main() -> Int {
  geis sum_buf(10) == 115
  io_println("SYNTAX_OK")
  return 0
}
`;
    const bStd = buildProg(rc5optExe, rt5Obj, 'syn_std', stdSrc, ['mem', 'io']);
    const bSpl = buildProg(rc5optExe, rt5Obj, 'syn_spl', spellSrc, ['mem', 'io']);
    assert.equal(runBounded(bStd.exePath, [], { env: cleanEnv }).stdout.toString(), 'SYNTAX_OK\n');
    assert.equal(runBounded(bSpl.exePath, [], { env: cleanEnv }).stdout.toString(), 'SYNTAX_OK\n');
  });

  test('8-thread MT heap stress test + cross-thread free/UAF/double-free/128MiB cap via stage4-mt-cross-verify.js', () => {
    const out = execFileSync(process.execPath, [MT_CROSS_JS, '--target', 'linux-x64', '--json'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 60000,
    });
    const report = JSON.parse(out);
    assert.equal(report.ok, true);
    assert.equal(report.results.length, 5);
    for (const r of report.results) {
      assert.equal(r.status, 'ok');
      assert.equal(r.mode, 'native-exec');
    }
  });

  test('results-stage5-bench.json contains valid 15-trial confirmation dataset with 100% parity', () => {
    if (!fs.existsSync(BENCH_JSON_PATH)) return;
    const report = JSON.parse(fs.readFileSync(BENCH_JSON_PATH, 'utf8'));
    assert.equal(report.methodology.confirmation_trials, 15);
    assert.equal(report.workloads.length, 4);
    for (const wl of report.workloads) {
      assert.equal(wl.parity_100_pct, true);
      assert.equal(wl.engines.rc5opt_3.warm_samples_ms.length, 15);
      assert(wl.rc5opt_vs_rc4opt_3.paired_median_speedup >= 1.0, `${wl.id} regressed vs rc4opt_3`);
    }
  });
});
