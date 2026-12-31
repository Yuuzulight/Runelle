'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const BOOT_DIR = path.join(REPO_ROOT, 'bootstrap');
const X64_DIR = path.join(BOOT_DIR, 'linux', 'x64');
const STAGE4_DIR = __dirname;
const STDLIB_S4_DIR = path.join(REPO_ROOT, 'stdlib', 'stage4');

const RC4_SRC_PATH = path.join(STAGE4_DIR, 'runellec4.runelle');
const RC4OPT_SRC_PATH = path.join(STAGE4_DIR, 'runellec4-opt.runelle');
const RT4_SRC_PATH = path.join(STAGE4_DIR, 'runtime-stage4.c');
const DRIVER_SH = path.join(STAGE4_DIR, 'stage4-build.sh');
const RUNELLEC3_SRC_PATH = path.join(X64_DIR, 'runellec.runelle');
const BENCH_JSON_PATH = path.join(STAGE4_DIR, 'results-stage4-bench.json');
const BENCH_JS_PATH = path.join(STAGE4_DIR, 'bench-stage4.js');
const BENCH_MD_PATH = path.join(STAGE4_DIR, 'STAGE4_BENCH.md');

const { decodeWav } = require(path.join(REPO_ROOT, 'runtime', 'wav'));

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
  const needed = dyn.split('\n').filter(l => l.includes('(NEEDED)'));
  assert.equal(needed.length, 1, `expected only libc.so.6 NEEDED in ${exePath}, got:\n${needed.join('\n')}`);
  assert.match(needed[0], /\[libc\.so\.6\]/);
}

function readTextBytes(objPath, env) {
  const out = execFileSync('readelf', ['-SW', objPath], { encoding: 'utf8', env, timeout: 15000 });
  const m = out.match(/\.text\s+PROGBITS\s+[0-9a-f]+\s+[0-9a-f]+\s+([0-9a-f]+)/);
  assert(m, `missing .text section in ${objPath}`);
  return parseInt(m[1], 16);
}

function bootstrapRunellec3(rootDir, env) {
  const dir = path.join(rootDir, 'rc3-seed');
  fs.mkdirSync(dir);
  const entrySrc = fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'entry.S'), 'utf8')
    .replace(/^\.endmacro$/gm, '.endm');
  const runtimeSrc = fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'runtime.c'));
  fs.writeFileSync(path.join(dir, 'entry.S'), entrySrc);
  fs.writeFileSync(path.join(dir, 'runtime.c'), runtimeSrc);

  const entryObj = path.join(dir, 'entry.o');
  const runtimeObj = path.join(dir, 'runtime.o');
  const rt4Obj = path.join(dir, 'runtime-stage4.o');
  execFileSync('cc', [
    '-c', 'entry.S', '-D__exit=_exit',
    ...['start', 'read', 'write', 'get', 'put', 'abort'].map(s => `-D_runelle_${s}=runelle_${s}`),
    '-o', entryObj,
  ], { cwd: dir, env, timeout: 15000 });
  execFileSync('cc', ['-O2', '-c', 'runtime.c', '-o', runtimeObj], { cwd: dir, env, timeout: 15000 });
  execFileSync('cc', [
    '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT4_SRC_PATH, '-o', rt4Obj,
  ], { cwd: dir, env, timeout: 15000 });

  const snapSrc = fs.readFileSync(path.join(BOOT_DIR, 'compiler.runelle'));
  const histSrc = fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'compiler-f8228236.runelle'));
  const seedJs = fs.readFileSync(path.join(BOOT_DIR, 'seed.js'));
  const rc3Src = fs.readFileSync(RUNELLEC3_SRC_PATH);
  fs.writeFileSync(path.join(dir, 'seed.js'), seedJs);
  fs.writeFileSync(path.join(dir, 'hist.runelle'), histSrc);
  execFileSync(process.execPath, ['seed.js', 'hist.runelle', 'seed.bin'], { cwd: dir, timeout: 15000 });

  const wrapLink = (name, raw) => {
    fs.writeFileSync(path.join(dir, `${name}.raw`), raw);
    execFileSync('as', ['--64', '-o', `${name}.o`], {
      cwd: dir, env,
      input: `.section .runelle,"ax",@progbits\n.globl _blobcode\n_blobcode:\n.incbin "${name}.raw"\n`,
      timeout: 15000,
    });
    execFileSync('cc', [runtimeObj, entryObj, `${name}.o`, '-Wl,-z,noexecstack', '-o', name], {
      cwd: dir, env, timeout: 15000,
    });
    return path.join(dir, name);
  };

  const s0 = wrapLink('s0', fs.readFileSync(path.join(dir, 'seed.bin')));
  const hist = wrapLink('hist', mustBounded(s0, histSrc, dir, env));
  const s1 = wrapLink('s1', mustBounded(hist, snapSrc, dir, env));
  const s3 = wrapLink('s3', mustBounded(s1, snapSrc, dir, env));
  const rc1 = wrapLink('rc1', mustBounded(s3, rc3Src, dir, env));

  const rc2Obj = path.join(dir, 'rc2.o');
  fs.writeFileSync(rc2Obj, mustBounded(rc1, rc3Src, dir, env));
  execFileSync('cc', [runtimeObj, entryObj, rc2Obj, '-Wl,-z,noexecstack', '-o', 'rc2'], { cwd: dir, env, timeout: 15000 });

  const rc3Obj = path.join(dir, 'rc3.o');
  fs.writeFileSync(rc3Obj, mustBounded(path.join(dir, 'rc2'), rc3Src, dir, env));
  execFileSync('cc', [runtimeObj, entryObj, rc3Obj, '-Wl,-z,noexecstack', '-o', 'rc3'], { cwd: dir, env, timeout: 15000 });

  return {
    rc3Exe: path.join(dir, 'rc3'),
    entryObj,
    rt4Obj,
  };
}

test.describe('Runelle Stage-4 Optimizing Compiler (runellec4-opt.runelle) & Benchmark Verification', { skip: SKIP }, () => {
  let tmp;
  let cleanEnv;
  let poisonEnv;
  let rt4Obj;
  let rc4Exe;
  let rc4ObjPath;
  let rc4optExe;
  let runADigests;
  let runBDigests;

  const stdlibPath = name => path.join(STDLIB_S4_DIR, `${name}.runelle`);
  const ALL_S4_LIBS = ['mem', 'vec', 'str', 'hashmap', 'io', 'net', 'media'].map(stdlibPath);

  function buildWith(compilerExe, name, src, { libs = [], emitObj = false } = {}) {
    const srcPath = path.join(tmp, `${name}.runelle`);
    const exePath = path.join(tmp, name);
    const objPath = path.join(tmp, `${name}.o`);
    fs.writeFileSync(srcPath, src);
    const args = [
      DRIVER_SH, 'build',
      '--rc4', compilerExe,
      '--runtime-obj', rt4Obj,
      ...libs.flatMap(l => ['--lib', l]),
      srcPath,
      '-o', exePath,
      ...(emitObj ? ['--emit-obj', objPath] : []),
    ];
    execFileSync('/bin/sh', args, { cwd: tmp, env: poisonEnv, timeout: 20000 });
    return { exePath, objPath };
  }

  function buildOpt(name, src, opts = {}) {
    return buildWith(rc4optExe, name, src, opts);
  }

  test.before(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-stage4-opt-test-'));
    const poisonDir = path.join(tmp, 'poison');
    fs.mkdirSync(poisonDir);
    cleanEnv = { ...CLEAN_ENV, TMPDIR: tmp };
    poisonEnv = { PATH: `${poisonDir}:/usr/bin:/bin`, LC_ALL: 'C', TMPDIR: tmp };

    // Poison node, rustc, and GNU as so Stage-4 bootstrap & optimization prove ZERO JS/Rust/GNU-as usage.
    for (const tool of ['node', 'rustc', 'as']) {
      fs.writeFileSync(
        path.join(poisonDir, tool),
        `#!/bin/sh\necho "FORBIDDEN_TOOL_INVOKED:${tool}" >&2\nexit 99\n`,
        { mode: 0o755 }
      );
    }

    const seeded = bootstrapRunellec3(tmp, cleanEnv);
    rt4Obj = seeded.rt4Obj;

    // Bootstrap baseline rc4_3 under poisonEnv
    const s4Dir = path.join(tmp, 'rc4-base');
    execFileSync('/bin/sh', [
      DRIVER_SH, 'bootstrap',
      '--runellec3', seeded.rc3Exe,
      '--entry-obj', seeded.entryObj,
      '--runtime-obj', rt4Obj,
      '--out-dir', s4Dir,
    ], { cwd: tmp, env: poisonEnv, timeout: 20000 });
    rc4Exe = path.join(s4Dir, 'rc4_3');
    rc4ObjPath = path.join(s4Dir, 'rc4_3.o');

    // Two independent clean self-hosting chains (runA & runB) of runellec4-opt.runelle under poisonEnv!
    const optSrc = fs.readFileSync(RC4OPT_SRC_PATH);
    const doOptBoot = label => {
      const outDir = path.join(tmp, label);
      fs.mkdirSync(outDir);
      const o1p = path.join(outDir, 'rc4opt_1.o');
      const e1p = path.join(outDir, 'rc4opt_1');
      const o1 = mustBounded(rc4Exe, optSrc, outDir, poisonEnv);
      fs.writeFileSync(o1p, o1);
      execFileSync('cc', [rt4Obj, o1p, '-Wl,-z,noexecstack', '-o', e1p], { cwd: outDir, env: poisonEnv, timeout: 15000 });

      const o2p = path.join(outDir, 'rc4opt_2.o');
      const e2p = path.join(outDir, 'rc4opt_2');
      const o2 = mustBounded(e1p, optSrc, outDir, poisonEnv);
      fs.writeFileSync(o2p, o2);
      execFileSync('cc', [rt4Obj, o2p, '-Wl,-z,noexecstack', '-o', e2p], { cwd: outDir, env: poisonEnv, timeout: 15000 });

      const o3p = path.join(outDir, 'rc4opt_3.o');
      const e3p = path.join(outDir, 'rc4opt_3');
      const o3 = mustBounded(e2p, optSrc, outDir, poisonEnv);
      fs.writeFileSync(o3p, o3);
      execFileSync('cc', [rt4Obj, o3p, '-Wl,-z,noexecstack', '-o', e3p], { cwd: outDir, env: poisonEnv, timeout: 15000 });

      const b2 = fs.readFileSync(e2p);
      const b3 = fs.readFileSync(e3p);
      assert(o2.equals(o3), `${label}: rc4opt_2.o !== rc4opt_3.o`);
      assert(b2.equals(b3), `${label}: rc4opt_2 !== rc4opt_3`);

      return {
        outDir,
        o1p,
        o3p,
        e3p,
        digests: {
          rc4opt_1_o_bytes: o1.length,
          rc4opt_1_o_sha: sha(o1),
          rc4opt_1_text: readTextBytes(o1p, cleanEnv),
          rc4opt_2_o_bytes: o2.length,
          rc4opt_2_o_sha: sha(o2),
          rc4opt_3_o_sha: sha(o3),
          rc4opt_3_text: readTextBytes(o3p, cleanEnv),
          rc4opt_2_exe_bytes: b2.length,
          rc4opt_2_exe_sha: sha(b2),
          rc4opt_3_exe_sha: sha(b3),
        },
      };
    };

    const runA = doOptBoot('optRunA');
    const runB = doOptBoot('optRunB');
    runADigests = runA.digests;
    runBDigests = runB.digests;
    rc4optExe = runA.e3p;
  });

  test.after(() => {
    if (tmp && fs.existsSync(tmp)) {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('1. Pure-Runelle self-hosting fixed point (rc4opt_2 === rc4opt_3, runA === runB) under poison shims + zero-reloc + cross-selfhost', () => {
    assert.deepEqual(runADigests, runBDigests, 'runA and runB rc4opt bootstrap digests diverged');
    assert.equal(runADigests.rc4opt_2_o_sha, runADigests.rc4opt_3_o_sha);
    assert.equal(runADigests.rc4opt_2_exe_sha, runADigests.rc4opt_3_exe_sha);
    assertCleanElfExe(rc4optExe, cleanEnv);

    // Self-hosting .text size reduction must be substantial (> 50%)
    const selfReduction = 1 - runADigests.rc4opt_3_text / runADigests.rc4opt_1_text;
    assert(selfReduction > 0.50, `expected >50% self-host .text reduction, got ${(selfReduction * 100).toFixed(2)}%`);

    // Cross-selfhost: rc4opt_3 compiles runellec4.runelle into an optimized compiler that still reproduces rc4_3.o bit-for-bit!
    const rc4Src = fs.readFileSync(RC4_SRC_PATH);
    const rc4ByOptObj = path.join(tmp, 'rc4_by_opt.o');
    const rc4ByOptExe = path.join(tmp, 'rc4_by_opt');
    fs.writeFileSync(rc4ByOptObj, mustBounded(rc4optExe, rc4Src, tmp, poisonEnv));
    execFileSync('cc', [rt4Obj, rc4ByOptObj, '-Wl,-z,noexecstack', '-o', rc4ByOptExe], { cwd: tmp, env: poisonEnv, timeout: 15000 });
    const reEmitRc4 = mustBounded(rc4ByOptExe, rc4Src, tmp, poisonEnv);
    assert(reEmitRc4.equals(fs.readFileSync(rc4ObjPath)), 'rc4 compiled by rc4opt_3 failed to reproduce rc4_3.o bit-for-bit');
    const rc4BaseText = readTextBytes(rc4ObjPath, cleanEnv);
    const rc4OptText = readTextBytes(rc4ByOptObj, cleanEnv);
    assert(rc4OptText < rc4BaseText * 0.55, `expected >45% .text reduction on runellec4.runelle: ${rc4BaseText} -> ${rc4OptText}`);

    // Pure Stage-4 program without extern/I/O/strings emits ZERO ELF relocations.
    const { exePath, objPath } = buildOpt('pure_zero_reloc', `
      program
      fn fib(n: Int) -> Int {
        if n <= 1 { return n }
        return fib(n - 1) + fib(n - 2)
      }
      fn main() -> Int {
        geis fib(10) == 55
        return 0
      }
    `, { emitObj: true });
    const rel = execFileSync('readelf', ['-rW', objPath], { encoding: 'utf8', env: cleanEnv });
    assert(!/R_X86_64_/.test(rel), `expected zero relocations for pure program, got:\n${rel}`);
    assertCleanElfExe(exePath, cleanEnv);
    const res = runBounded(exePath, [], { cwd: tmp, env: cleanEnv });
    assert.equal(res.status, 0);
  });

  test('2. Lifted 64 KiB cap (>120 KiB source, 1,200 functions, 80 locals) compiles cleanly with rc4opt_3 and shrinks .text vs rc4_3', () => {
    const parts = ['program\n'];
    let wantSum = 0;
    for (let i = 0; i < 1200; i++) {
      const inc = (i % 9) + 1;
      wantSum += inc;
      parts.push(`// Function #${i}: lifting #219 64 KiB cap to >= 1 MiB source in pure Stage-4 Runelle\n`);
      parts.push(`fn step_fn_${i}(acc: Int) -> Int { return acc + ${inc} }\n`);
    }
    parts.push('fn sum_80_locals(base: Int) -> Int {\n');
    for (let i = 0; i < 80; i++) {
      parts.push(`  let local_${i}: Int = base + ${i}\n`);
    }
    parts.push('  let mut total = 0\n');
    for (let i = 0; i < 80; i++) {
      parts.push(`  total = total + local_${i}\n`);
    }
    parts.push('  return total\n}\n');
    parts.push('fn main() -> Int {\n  let mut acc = 0\n');
    for (let i = 0; i < 1200; i++) {
      parts.push(`  acc = step_fn_${i}(acc)\n`);
    }
    const wantLocals = 80 * 10 + (79 * 80) / 2;
    parts.push(`  geis acc == ${wantSum} && sum_80_locals(10) == ${wantLocals}\n  return 0\n}\n`);
    const bigSrc = parts.join('');
    assert(Buffer.byteLength(bigSrc) > 120 * 1024);

    const { exePath: optExe, objPath: optObj } = buildOpt('big_120k_opt', bigSrc, { emitObj: true });
    const { objPath: baseObj } = buildWith(rc4Exe, 'big_120k_base', bigSrc, { emitObj: true });
    assert(readTextBytes(optObj, cleanEnv) < readTextBytes(baseObj, cleanEnv) * 0.55);
    const res = runBounded(optExe, [], { cwd: tmp, env: cleanEnv });
    assert.equal(res.status, 0, `>120 KiB program exited ${res.status}`);
  });

  test('3. All 18 baseline Stage-4 safety/arithmetic traps + 13 optimizer soundness traps preserve exact exit-2 / exit-3 semantics', () => {
    const cases = [
      // All 18 baseline Stage-4 traps
      ['trap_add_ovf', 'program\nfn main()->Int { let x = 2147483647; return x + 1 }\n', [], 3],
      ['trap_sub_ovf', 'program\nfn main()->Int { let x = -2147483648; return x - 1 }\n', [], 3],
      ['trap_mul_ovf', 'program\nfn main()->Int { let x = -2147483648; return x * -1 }\n', [], 3],
      ['trap_neg_ovf', 'program\nfn main()->Int { let x = -2147483648; return -x }\n', [], 3],
      ['trap_div_ovf', 'program\nfn main()->Int { let x = -2147483648; let y = -1; return x / y }\n', [], 3],
      ['trap_div_zero', 'program\nfn main()->Int { let x = 42; let y = 0; return x / y }\n', [], 3],
      ['trap_rem_zero', 'program\nfn main()->Int { let x = 42; let y = 0; return x % y }\n', [], 3],
      ['trap_geis', 'program\nfn main()->Int { geis 10 < 5; return 0 }\n', [], 2],
      ['trap_oob8', 'program\nfn main()->Int { let h = alloc(4); return get8(h, 4) }\n', [stdlibPath('mem')], 2],
      ['trap_oob32', 'program\nfn main()->Int { let h = alloc(8); return get32(h, 2) }\n', [stdlibPath('mem')], 2],
      ['trap_uaf_direct', 'program\nfn main()->Int { let h = alloc(16); free(h); return get32(h, 0) }\n', [stdlibPath('mem')], 2],
      ['trap_uaf_reused', 'program\nfn main()->Int { let h1 = alloc(16); free(h1); let h2 = alloc(16); set32(h2, 0, 99); return get32(h1, 0) }\n', [stdlibPath('mem')], 2],
      ['trap_double_free', 'program\nfn main()->Int { let h = alloc(16); free(h); return free(h) }\n', [stdlibPath('mem')], 2],
      ['trap_bad_handle', 'program\nfn main()->Int { return len(123) }\n', [stdlibPath('mem')], 2],
      ['trap_vec_oob', 'program\nfn main()->Int { let v = vec_new(); vec_push(v, 7); return vec_get(v, 1) }\n', [stdlibPath('vec')], 2],
      ['trap_vec_empty_pop', 'program\nfn main()->Int { let v = vec_new(); return vec_pop(v) }\n', [stdlibPath('vec')], 2],
      ['trap_map_missing', 'program\nfn main()->Int { let m = map_new(); return map_get(m, 99) }\n', [stdlibPath('hashmap')], 2],
      ['trap_match_unmatched', 'program\nfn main()->Int { let x = 9; return match x { 1 => 10, 2 => 20 } }\n', [], 2],
      // 13 additional optimizer-specific soundness traps & non-traps
      ['opt_const_add_ovf', 'program\nfn main()->Int { return 2147483647 + 1 }\n', [], 3],
      ['opt_const_sub_ovf', 'program\nfn main()->Int { return -2147483648 - 1 }\n', [], 3],
      ['opt_const_mul_ovf', 'program\nfn main()->Int { return 65536 * 32768 }\n', [], 3],
      ['opt_const_div_min_m1', 'program\nfn main()->Int { return -2147483648 / -1 }\n', [], 3],
      ['opt_const_rem_min_m1', 'program\nfn main()->Int { return -2147483648 % -1 }\n', [], 3],
      ['opt_var_rem_min_m1', 'program\nfn f(a:Int,b:Int)->Int{return a%b}\nfn main()->Int{return f(-2147483648,-1)}\n', [], 3],
      ['opt_const_m1_div_ovf', 'program\nfn f(a:Int)->Int{return a/-1}\nfn main()->Int{return f(-2147483648)}\n', [], 3],
      ['opt_const_m1_rem_ovf', 'program\nfn f(a:Int)->Int{return a%-1}\nfn main()->Int{return f(-2147483648)}\n', [], 3],
      ['opt_impure_mul_zero', 'program\nfn main()->Int { return (2147483647 + 1) * 0 }\n', [], 3],
      ['opt_impure_rem_one', 'program\nfn main()->Int { return (42 % 0) % 1 }\n', [], 3],
      ['opt_dead_branch_ok', 'program\nfn main()->Int { if false { return 2147483647 + 1 } while false { let z = 1 / 0 } return 0 }\n', [], 0],
      ['opt_call_depth_ovf', 'program\nfn rec(n:Int)->Int { if n == 0 { return 0 } return rec(n - 1) + 1 }\nfn main()->Int { return rec(5000) }\n', [], 2],
      ['opt_const_div0', 'program\nfn main()->Int { return 42 % 0 }\n', [], 3],
    ];
    for (const [name, src, libs, want] of cases) {
      const { exePath } = buildOpt(name, src, { libs });
      const res = runBounded(exePath, [], { cwd: tmp, env: cleanEnv });
      assert.equal(res.status, want, `${name}: got exit ${res.status}, want ${want}`);
    }
  });

  test('4. Optimizer correctness: exact signed constant div/mod (pow2 & Hacker Delight magic), branch fusion & expr-return unwind', () => {
    const src = `
      program
      fn div_rt(x: Int, d: Int) -> Int { return x / d }
      fn rem_rt(x: Int, d: Int) -> Int { return x % d }
      fn check_divisors(x: Int) -> Int {
        geis x / 2 == div_rt(x, 2) && x % 2 == rem_rt(x, 2)
        geis x / 3 == div_rt(x, 3) && x % 3 == rem_rt(x, 3)
        geis x / 4 == div_rt(x, 4) && x % 4 == rem_rt(x, 4)
        geis x / 5 == div_rt(x, 5) && x % 5 == rem_rt(x, 5)
        geis x / 6 == div_rt(x, 6) && x % 6 == rem_rt(x, 6)
        geis x / 7 == div_rt(x, 7) && x % 7 == rem_rt(x, 7)
        geis x / 8 == div_rt(x, 8) && x % 8 == rem_rt(x, 8)
        geis x / 9 == div_rt(x, 9) && x % 9 == rem_rt(x, 9)
        geis x / 10 == div_rt(x, 10) && x % 10 == rem_rt(x, 10)
        geis x / 12 == div_rt(x, 12) && x % 12 == rem_rt(x, 12)
        geis x / 13 == div_rt(x, 13) && x % 13 == rem_rt(x, 13)
        geis x / 16 == div_rt(x, 16) && x % 16 == rem_rt(x, 16)
        geis x / 100 == div_rt(x, 100) && x % 100 == rem_rt(x, 100)
        geis x / 251 == div_rt(x, 251) && x % 251 == rem_rt(x, 251)
        geis x / 997 == div_rt(x, 997) && x % 997 == rem_rt(x, 997)
        geis x / 1000 == div_rt(x, 1000) && x % 1000 == rem_rt(x, 1000)
        geis x / 65521 == div_rt(x, 65521) && x % 65521 == rem_rt(x, 65521)
        geis x / 1073741824 == div_rt(x, 1073741824) && x % 1073741824 == rem_rt(x, 1073741824)
        geis x / -7 == div_rt(x, -7) && x % -7 == rem_rt(x, -7)
        return 0
      }
      fn combine(a: Int, b: Int) -> Int { return a * 10 + b }
      fn nonleaf_expr_ret(x: Int) -> Int {
        return combine(x + 1, if x > 5 { return 77 } else { x + 2 })
      }
      fn leaf_expr_ret(x: Int) -> Int {
        return (x + 1) + (if x > 5 { return 88 } else { x * 3 })
      }
      fn main() -> Int {
        check_divisors(-2147483648)
        check_divisors(-2147483647)
        check_divisors(-1073741825)
        check_divisors(-1073741824)
        check_divisors(-65522)
        check_divisors(-65521)
        check_divisors(-252)
        check_divisors(-251)
        check_divisors(-13)
        check_divisors(-10)
        check_divisors(-7)
        check_divisors(-1)
        check_divisors(0)
        check_divisors(1)
        check_divisors(7)
        check_divisors(251)
        check_divisors(65521)
        check_divisors(1073741824)
        check_divisors(2147483647)

        geis nonleaf_expr_ret(3) == 45 && nonleaf_expr_ret(6) == 77
        geis leaf_expr_ret(3) == 13 && leaf_expr_ret(6) == 88
        return 0
      }
    `;
    const { exePath } = buildOpt('opt_div_and_unwind', src);
    const res = runBounded(exePath, [], { cwd: tmp, env: cleanEnv });
    assert.equal(res.status, 0);
  });

  test('5. Language features (while/break/continue, struct/form, enum/match, strings, 8-params) & spell/standard equivalence under rc4opt_3', () => {
    const stdSrc = `
      module geom
      export const FACTOR: Int = 2 + 1
      export struct Point { x: Int, y: Int }
      export struct Rect { origin: Point, w: Int, h: Int }
      export enum Shape { Empty, Circle(r: Int), Box(w: Int, h: Int) }
      export fn score_shape(s: Shape) -> Int {
        return match s {
          Shape::Circle(r) => r * r * FACTOR,
          Box(w, h) => {
            let a = w * h
            a
          },
          Empty => 0,
          _ => -1,
        }
      }
      program
      import geom.score_shape
      fn weighted8(a: Int, b: Int, c: Int, d: Int, e: Int, f: Int, g: Int, h: Int) -> Int {
        return a * 1 + b * 2 + c * 3 + d * 4 + e * 5 + f * 6 + g * 7 + h * 8
      }
      fn main() -> Int {
        let mut total = 0
        let mut outer = 0
        while outer < 5 {
          outer = outer + 1
          let mut inner = 0
          while inner < 10 {
            inner = inner + 1
            if inner % 2 == 0 { continue }
            if inner > 6 { break }
            total = total + outer * inner
          }
        }
        let z = 0
        geis (z == 0 || (10 / z) == 1) && !(z != 0 && (10 / z) == 1)

        let p = Point(3, 4)
        p.x = p.x + 7
        let r = Rect { origin: p, w: 5, h: 6 }
        r.origin.y = 20
        geis r.origin.x == 10 && p.y == 20

        let s1 = Shape::Circle(5)
        let s2 = Shape.Box(4, 9)
        let s3 = Shape::Empty
        let sc = score_shape(s1) + score_shape(s2) + score_shape(s3)
        let w8 = weighted8(1, 2, 3, 4, 5, 6, 7, 8)
        let out = str_concat(str_concat(str_from_i32(total), ":"), str_concat(str_from_i32(sc), str_concat(":", str_from_i32(w8))))
        io_println(out)
        return 0
      }
    `;

    const spellSrc = `
      domain geom
      grant rune FACTOR: Int = 2 + 1
      grant form Point { x: Int, y: Int }
      grant form Rect { origin: Point, w: Int, h: Int }
      grant aspect Shape { Empty, Circle(r: Int), Box(w: Int, h: Int) }
      grant art score_shape(s: Shape) -> Int {
        return match s {
          Shape::Circle(r) => r * r * FACTOR,
          Box(w, h) => {
            bind a = w * h
            a
          },
          Empty => 0,
          _ => -1,
        }
      }
      system
      access geom.score_shape
      art weighted8(a: Int, b: Int, c: Int, d: Int, e: Int, f: Int, g: Int, h: Int) -> Int {
        return a * 1 + b * 2 + c * 3 + d * 4 + e * 5 + f * 6 + g * 7 + h * 8
      }
      art main() -> Int {
        bind mut total = 0
        bind mut outer = 0
        while outer < 5 {
          set outer = outer + 1
          bind mut inner = 0
          while inner < 10 {
            set inner = inner + 1
            if inner % 2 == 0 { continue }
            if inner > 6 { break }
            set total = total + outer * inner
          }
        }
        bind z = 0
        geis (z == 0 || (10 / z) == 1) && !(z != 0 && (10 / z) == 1)

        bind p = Point(3, 4)
        set p.x = p.x + 7
        bind r = Rect { origin: p, w: 5, h: 6 }
        set r.origin.y = 20
        geis r.origin.x == 10 && p.y == 20

        bind s1 = Shape::Circle(5)
        bind s2 = Shape.Box(4, 9)
        bind s3 = Shape::Empty
        bind sc = invoke score_shape(s1) + invoke score_shape(s2) + invoke score_shape(s3)
        bind w8 = invoke weighted8(1, 2, 3, 4, 5, 6, 7, 8)
        bind out = str_concat(str_concat(str_from_i32(total), ":"), str_concat(str_from_i32(sc), str_concat(":", str_from_i32(w8))))
        io_println(out)
        return 0
      }
    `;

    const libs = [stdlibPath('str'), stdlibPath('io')];
    const { exePath: stdExe } = buildOpt('opt_lang_std', stdSrc, { libs });
    const { exePath: spellExe } = buildOpt('opt_lang_spell', spellSrc, { libs });
    const rStd = runBounded(stdExe, [], { cwd: tmp, env: cleanEnv });
    const rSpell = runBounded(spellExe, [], { cwd: tmp, env: cleanEnv });
    assert.equal(rStd.status, 0);
    assert.equal(rSpell.status, 0);
    assert.equal(rStd.stdout.toString().trim(), '135:111:204');
    assert.equal(rSpell.stdout.toString().trim(), rStd.stdout.toString().trim());
  });

  test('6. Pure-Runelle stdlib stress (mem, 64 MiB heap, Vec 12k, Str, HashMap 2.5k Int & 500 Str keys) compiled with rc4opt_3', () => {
    const src = `
      program
      fn main() -> Int {
        let buf = alloc(16)
        let mut i = 0
        while i < 8 { set8(buf, i, 65 + i) i = i + 1 }
        copy(buf, 4, buf, 0, 8)
        geis get8(buf, 0) == 65 && get8(buf, 4) == 65 && get8(buf, 11) == 72
        let buf2 = realloc(buf, 32)
        geis len(buf2) == 32 && get8(buf2, 11) == 72 && get8(buf2, 31) == 0
        free(buf2)

        let big = alloc(67108864)
        geis len(big) == 67108864
        set32(big, 0, 111222333)
        set32(big, 16777215, 444555666)
        geis get32(big, 0) == 111222333 && get32(big, 16777215) == 444555666
        free(big)

        let v = vec_new()
        i = 0
        while i < 12000 { vec_push(v, i * 5 - 100) i = i + 1 }
        geis vec_len(v) == 12000 && vec_cap(v) >= 12000
        vec_set(v, 7777, 999999)
        geis vec_get(v, 0) == -100 && vec_get(v, 7777) == 999999 && vec_get(v, 11999) == 59895
        geis vec_pop(v) == 59895 && vec_len(v) == 11999
        vec_free(v)

        let s1 = str_from_lit("Runelle")
        let s2 = str_from_lit("-Stage4Opt")
        let s3 = str_concat(s1, s2)
        geis str_len(s3) == 17 && str_eq(s3, "Runelle-Stage4Opt") == 1
        let sl = str_slice(s3, 8, 17)
        geis str_eq(sl, "Stage4Opt") == 1 && str_find(s3, "Stage") == 8 && str_find(s3, "Nope") == -1
        let min_s = str_from_i32(-2147483648)
        let max_s = str_from_i32(2147483647)
        let zero_s = str_from_i32(0)
        geis str_eq(min_s, "-2147483648") == 1 && str_to_i32(min_s) == -2147483648
        geis str_eq(max_s, "2147483647") == 1 && str_to_i32(max_s) == 2147483647
        geis str_eq(zero_s, "0") == 1 && str_to_i32(zero_s) == 0
        str_free(s1) str_free(s2) str_free(s3) str_free(sl)
        str_free(min_s) str_free(max_s) str_free(zero_s)

        let m = map_new()
        i = 0
        while i < 2500 { map_put(m, i * 13 - 10000, i * 3 + 7) i = i + 1 }
        geis map_len(m) == 2500
        i = 0
        while i < 200 { map_put(m, i * 13 - 10000, i * 10) i = i + 1 }
        geis map_len(m) == 2500 && map_get(m, -10000) == 0 && map_get(m, 199 * 13 - 10000) == 1990
        i = 200
        while i < 700 { geis map_del(m, i * 13 - 10000) == 1 i = i + 1 }
        geis map_len(m) == 2000 && map_has(m, 200 * 13 - 10000) == 0 && map_get_or(m, 200 * 13 - 10000, -99) == -99
        i = 700
        while i < 2500 { geis map_get(m, i * 13 - 10000) == i * 3 + 7 i = i + 1 }
        map_free(m)

        let sm = smap_new()
        i = 0
        while i < 500 {
          let num_s = str_from_i32(i)
          let ks = str_concat("k_", num_s)
          smap_put(sm, ks, i + 1000)
          str_free(num_s) str_free(ks)
          i = i + 1
        }
        geis smap_len(sm) == 500 && smap_get(sm, "k_0") == 1000 && smap_get(sm, "k_499") == 1499
        geis smap_del(sm, "k_250") == 1 && smap_has(sm, "k_250") == 0 && smap_len(sm) == 499
        smap_free(sm)

        io_println("OPT_STDLIB_STRESS_OK")
        return 0
      }
    `;
    const { exePath } = buildOpt('opt_stdlib_stress', src, { libs: ALL_S4_LIBS });
    const res = runBounded(exePath, [], { cwd: tmp, env: cleanEnv });
    assert.equal(res.status, 0, `opt_stdlib_stress exited ${res.status}`);
    assert.equal(res.stdout.toString().trim(), 'OPT_STDLIB_STRESS_OK');
  });

  test('7. Real OS FFI (file I/O, mkdir, CLI args, env, clock) & POSIX localhost TCP echo compiled with rc4opt_3', async () => {
    const subDir = path.join(tmp, 'io_sub');
    const filePath = path.join(subDir, 'hello.txt');
    const ioSrc = `
      program
      fn main() -> Int {
        geis io_argc() == 3
        let dir_p = io_argv(1)
        let file_p = io_argv(2)
        let ev = io_env("RUNELLE_S4OPT_TOKEN")
        geis ev > 0 && str_eq(ev, "beta-99") == 1
        geis io_mkdir(dir_p) == 0
        let payload = str_concat("Stage4Opt-IO:", ev)
        geis io_file_write(file_p, payload) == 0
        geis io_file_exists(file_p) == 1
        let rb = io_file_read(file_p)
        geis rb > 0 && str_eq(rb, payload) == 1
        let t0 = io_clock_ms()
        io_sleep_ms(12)
        geis io_clock_ms() - t0 >= 8
        io_println(rb)
        return 0
      }
    `;
    const { exePath: ioExe } = buildOpt('opt_os_io', ioSrc, { libs: [stdlibPath('str'), stdlibPath('io')] });
    const ioRes = runBounded(ioExe, [subDir, filePath], {
      cwd: tmp,
      env: { ...cleanEnv, RUNELLE_S4OPT_TOKEN: 'beta-99' },
    });
    assert.equal(ioRes.status, 0);
    assert.equal(ioRes.stdout.toString().trim(), 'Stage4Opt-IO:beta-99');

    // TCP echo
    const portFile = path.join(tmp, 'tcp.port');
    const srvSrc = `
      program
      fn main() -> Int {
        let port_path = io_argv(1)
        let lfd = net_tcp_listen(0)
        geis lfd > 0
        let port = net_tcp_local_port(lfd)
        geis port > 0
        let port_s = str_from_i32(port)
        geis io_file_write(port_path, port_s) == 0
        str_free(port_s)
        let cfd = net_tcp_accept(lfd)
        geis cfd > 0
        let msg = net_tcp_recv(cfd, 1024)
        geis msg > 0 && str_len(msg) > 0
        let reply = str_concat("OPT_ECHO:", msg)
        geis net_tcp_send(cfd, reply) == str_len(reply)
        net_tcp_close(cfd) net_tcp_close(lfd)
        str_free(msg) str_free(reply)
        return 0
      }
    `;
    const cliSrc = `
      program
      fn main() -> Int {
        let port = str_to_i32(io_argv(1))
        let fd = net_tcp_connect_loopback(port)
        geis fd > 0
        let msg = "hello-opt-loopback"
        geis net_tcp_send(fd, msg) == str_len(msg)
        let resp = net_tcp_recv(fd, 1024)
        geis resp > 0 && str_eq(resp, "OPT_ECHO:hello-opt-loopback") == 1
        io_println(resp)
        net_tcp_close(fd)
        return 0
      }
    `;
    const libs = [stdlibPath('str'), stdlibPath('io'), stdlibPath('net')];
    const { exePath: srvExe } = buildOpt('opt_tcp_srv', srvSrc, { libs });
    const { exePath: cliExe } = buildOpt('opt_tcp_cli', cliSrc, { libs });

    const srv = spawn('/usr/bin/setpriv', [
      '--no-new-privs', '/usr/bin/prlimit', '--cpu=10', '--', srvExe, portFile,
    ], { cwd: tmp, env: cleanEnv });
    const srvExit = new Promise((resolve, reject) => {
      const timer = setTimeout(() => { srv.kill('SIGKILL'); reject(new Error('tcp_server timed out')); }, 15000);
      srv.on('error', err => { clearTimeout(timer); reject(err); });
      srv.on('exit', (code, sig) => { clearTimeout(timer); resolve({ code, sig }); });
    });
    let portStr = '';
    for (let attempt = 0; attempt < 200; attempt++) {
      if (fs.existsSync(portFile)) {
        const s = fs.readFileSync(portFile, 'utf8').trim();
        if (/^\d+$/.test(s)) { portStr = s; break; }
      }
      await new Promise(r => setTimeout(r, 15));
    }
    assert.match(portStr, /^\d+$/);
    const cliRes = runBounded(cliExe, [portStr], { cwd: tmp, env: cleanEnv });
    const srvRes = await srvExit;
    assert.equal(cliRes.status, 0);
    assert.equal(srvRes.code, 0);
    assert.equal(cliRes.stdout.toString().trim(), 'OPT_ECHO:hello-opt-loopback');
  });

  test('8. Real WAV PCM16 (440 Hz) and RGBA Framebuffer P6 PPM verified byte-for-byte under rc4opt_3', () => {
    const wavPath = path.join(tmp, 'opt440.wav');
    const ppmPath = path.join(tmp, 'opt.ppm');
    const src = `
      program
      fn main() -> Int {
        let wav_p = io_argv(1)
        let ppm_p = io_argv(2)
        let samples = wav_synth_tone(440, 16000, 8000, 800)
        geis wav_write_pcm16(wav_p, samples, 8000) == 0
        free(samples)
        let fb = fb_create(16, 12)
        let bg = fb_rgba(16, 32, 64, 255)
        let red = fb_rgba(255, 0, 0, 255)
        let yellow = fb_rgba(255, 255, 0, 255)
        fb_fill_rect(fb, 0, 0, 16, 12, bg)
        fb_fill_rect(fb, 2, 3, 6, 4, red)
        fb_set_pixel(fb, 15, 11, yellow)
        geis fb_get_pixel(fb, 4, 4) == red && fb_get_pixel(fb, 15, 11) == yellow
        geis fb_write_ppm(fb, ppm_p) == 0
        fb_free(fb)
        return 0
      }
    `;
    const { exePath } = buildOpt('opt_media', src, { libs: [stdlibPath('mem'), stdlibPath('io'), stdlibPath('media')] });
    const res = runBounded(exePath, [wavPath, ppmPath], { cwd: tmp, env: cleanEnv });
    assert.equal(res.status, 0);

    const wav = fs.readFileSync(wavPath);
    assert.equal(wav.length, 44 + 800 * 2);
    const decoded = decodeWav(new Uint8Array(wav));
    assert.equal(decoded.length, 800);
    let maxAbs = 0;
    for (let i = 0; i < decoded.length; i++) maxAbs = Math.max(maxAbs, Math.abs(decoded[i]));
    assert(maxAbs >= 15000 && maxAbs <= 16000);

    const ppm = fs.readFileSync(ppmPath);
    const hdr = 'P6\n16 12\n255\n';
    assert.equal(ppm.toString('ascii', 0, hdr.length), hdr);
    const pix = ppm.subarray(hdr.length);
    const rgbAt = (x, y) => { const o = (y * 16 + x) * 3; return [pix[o], pix[o + 1], pix[o + 2]]; };
    assert.deepEqual(rgbAt(0, 0), [16, 32, 64]);
    assert.deepEqual(rgbAt(4, 4), [255, 0, 0]);
    assert.deepEqual(rgbAt(15, 11), [255, 255, 0]);
  });

  test('9. Live .text reduction & runtime speedup of rc4opt_3 over rc4_3 + results-stage4-bench.json validation (15 trials, 100% parity)', () => {
    // Live micro-verification of .text reduction & speedup on a runtime-loaded compute loop
    const loopSrc = `
      program
      fn kernel(n: Int, rounds: Int) -> Int {
        let mut acc = 12345
        let mut r = 0
        while r < rounds {
          let mut i = 1
          while i <= n {
            acc = ((acc / 10) * 7 + (acc % 7) * 13 + (i / 4) + (i % 3)) & 1048575
            i = i + 1
          }
          r = r + 1
        }
        return acc
      }
      fn main() -> Int {
        let n = str_to_i32(io_argv(1))
        let r = str_to_i32(io_argv(2))
        let out = str_from_i32(kernel(n, r))
        io_println(out)
        str_free(out)
        return 0
      }
    `;
    const libs = [stdlibPath('str'), stdlibPath('io')];
    const { exePath: baseExe, objPath: baseObj } = buildWith(rc4Exe, 'live_base', loopSrc, { libs, emitObj: true });
    const { exePath: optExe, objPath: optObj } = buildOpt('live_opt', loopSrc, { libs, emitObj: true });

    const baseText = readTextBytes(baseObj, cleanEnv);
    const optText = readTextBytes(optObj, cleanEnv);
    assert(optText < baseText * 0.55, `expected >45% .text reduction: ${baseText} -> ${optText}`);

    const timeIt = exe => {
      const t0 = process.hrtime.bigint();
      const r = runBounded(exe, ['4000', '300'], { cwd: tmp, env: cleanEnv });
      const ms = Number(process.hrtime.bigint() - t0) / 1e6;
      assert.equal(r.status, 0);
      return { ms, out: r.stdout.toString().trim() };
    };
    const b1 = timeIt(baseExe);
    const o1 = timeIt(optExe);
    assert.equal(o1.out, b1.out, 'rc4opt_3 output diverged from rc4_3 on live compute kernel');
    assert(o1.ms < b1.ms, `expected rc4opt_3 (${o1.ms.toFixed(1)}ms) faster than rc4_3 (${b1.ms.toFixed(1)}ms)`);

    // Validate checked-in 15-trial results-stage4-bench.json
    const bench = JSON.parse(fs.readFileSync(BENCH_JSON_PATH, 'utf8'));
    assert.equal(bench.schema_version, 1);
    assert.equal(bench.methodology.confirmation_trials, 15);
    assert.equal(bench.methodology.runtime_loaded_inputs, true);
    assert.equal(bench.compiler_metrics.rc4opt_3_obj_sha256, runADigests.rc4opt_3_o_sha, 'results-stage4-bench.json rc4opt_3.o SHA-256 matches live self-host');
    assert(bench.compiler_metrics.rc4opt_self_text_reduction_pct > 50);
    assert.equal(bench.workloads.length, 3);
    for (const w of bench.workloads) {
      assert.equal(w.parity_100_pct, true, `${w.id} parity_100_pct must be true`);
      assert(w.parity_checks_passed >= 75, `${w.id} parity_checks_passed too low`);
      assert(w.code_size.text_reduction_pct > 50, `${w.id} expected >50% .text reduction`);
      assert(w.rc4opt_vs_rc4_3.paired_median_speedup > 1.2, `${w.id} expected >1.2x speedup over rc4_3`);
      assert(w.rc4opt_vs_rc4_3.paired_min_speedup > 1.0, `${w.id} must have zero paired regressions`);
      for (const eng of ['rc4_3', 'rc4opt_3', 'gcc_O2', 'clang_O2', 'rustc_O3']) {
        const e = w.engines[eng];
        assert(e, `${w.id} missing engine ${eng}`);
        assert.equal(e.warm_samples_ms.length, 15, `${w.id}/${eng} must have 15 confirmation trials`);
        assert(e.warm_median_ms > 0 && e.warm_p95_ms >= e.warm_median_ms);
        assert(e.cold_median_ms > 0 && e.rss_median_kb > 0);
      }
    }
  });

  test('10. Guardrails: tools/macos/SHA256SUMS passes 73/73 and zero hardcoded home/worktree paths in deliverables', () => {
    execFileSync('sha256sum', ['--quiet', '-c', 'tools/macos/SHA256SUMS'], {
      cwd: REPO_ROOT,
      env: cleanEnv,
      timeout: 15000,
    });
    const forbiddenHomeRe = /\/home\/[A-Za-z0-9._-]+\//;
    const forbiddenWtRe = new RegExp('runelle-' + 'worktrees/');
    for (const p of [RC4OPT_SRC_PATH, BENCH_JS_PATH, BENCH_JSON_PATH, BENCH_MD_PATH, __filename]) {
      const txt = fs.readFileSync(p, 'utf8');
      assert(!forbiddenHomeRe.test(txt), `${path.basename(p)} must not contain hardcoded /home/<user>/ path`);
      assert(!forbiddenWtRe.test(txt), `${path.basename(p)} must not contain hardcoded worktree path`);
    }
  });

  test('11. Optimizer v2 soundness: extern-only ebx promotion, small-fn inlining & trap order, SWAR test fusion, IV elision (incl. negative probes), self-TCO & copy-prop', () => {
    // 11a. Negative IV overflow-check elision probes (MUST STILL trap with exit 3!)
    const ivTraps = [
      ['v2_iv_le_max_trap', 'program\nfn main()->Int { let mut i = 2147483645; while i <= 2147483647 { i = i + 1 } return 0 }\n', 3],
      ['v2_iv_ge_min_trap', 'program\nfn main()->Int { let mut i = -2147483646; while i >= -2147483648 { i = i - 1 } return 0 }\n', 3],
      ['v2_iv_double_inc_trap', 'program\nfn main()->Int { let mut i = 2147483646; while i < 2147483647 { i = i + 1; i = i + 1 } return 0 }\n', 3],
      ['v2_iv_branch_mut_trap', 'program\nfn main()->Int { let mut i = 2147483645; while i < 2147483647 { if i == 2147483646 { i = i + 1 } i = i + 1 } return 0 }\n', 3],
      ['v2_iv_or_cond_trap', 'program\nfn main()->Int { let mut i = 2147483645; while i < 2147483647 || i == 2147483647 { i = i + 1 } return 0 }\n', 3],
      ['v2_inl_trap_order_r', 'program\nfn g(a:Int,b:Int)->Int { geis a >= 0; return b }\nfn main()->Int { return g(-1, 1 / 0) }\n', 3],
      ['v2_inl_trap_order_l', 'program\nfn g(a:Int,b:Int)->Int { geis a >= 0; return b }\nfn main()->Int { return g(1 / 0, 2) }\n', 3],
      ['v2_inl_unused_trap', 'program\nfn ign(x:Int)->Int { return 7 }\nfn main()->Int { return ign(1 / 0) }\n', 3],
      ['v2_inl_vec_oob_loop', 'program\nfn main()->Int { let v = vec_new(); vec_push(v, 1); let mut i = 0; let mut s = 0; while i < 2 { s = s + vec_get(v, i); i = i + 1 } return s }\n', 2],
      ['v2_mutual_rec_depth', 'program\nfn ev(n:Int)->Int { if n == 0 { return 1 } return od(n - 1) }\nfn od(n:Int)->Int { if n == 0 { return 0 } return ev(n - 1) }\nfn main()->Int { return ev(5000) }\n', 2],
    ];
    for (const [name, src, want] of ivTraps) {
      const libs = name === 'v2_inl_vec_oob_loop' ? [stdlibPath('vec')] : [];
      const { exePath } = buildOpt(name, src, { libs });
      const res = runBounded(exePath, [], { cwd: tmp, env: cleanEnv });
      assert.equal(res.status, want, `${name}: got exit ${res.status}, want ${want}`);
    }

    // 11b. Positive functional + codegen checks for all v2 passes
    const v2Src = `
      program
      extern fn r4_alloc(bytes: Int) -> Int
      extern fn r4_free(h: Int) -> Int
      extern fn r4_get32(h: Int, idx: Int) -> Int
      extern fn r4_set32(h: Int, idx: Int, v: Int) -> Int

      // Extern-only function with 5 hot locals -> ebx promoted as 5th callee-saved reg, NO dec ebx
      fn ext_only_sum(h: Int, n: Int) -> Int {
        let mut s1 = 0
        let mut s2 = 1
        let mut i = 0
        while i < n {
          let v = r4_get32(h, i)
          s1 = s1 + v
          s2 = s2 ^ (v * 3)
          i = i + 1
        }
        return s1 + s2
      }

      // Form 2a & 2b inlineable pure leaves (expression + statement positions)
      fn lower_ascii(c: Int) -> Int {
        if c >= 65 && c <= 90 { return c + 32 }
        return c
      }
      fn pick_sign(x: Int) -> Int {
        if x < 0 { return -1 } else { return 1 }
      }
      fn swar_hit(x: Int) -> Int {
        if (x & 255) == 0 { return 1 }
        if (x & 65280) == 0 { return 2 }
        if (x & 16711680) == 0 { return 3 }
        if shr(x, 24) == 0 { return 4 }
        return 0
      }

      // Self-recursive (must NOT blow up inliner)
      fn fact(n: Int) -> Int {
        if n <= 1 { return 1 }
        return n * fact(n - 1)
      }

      // Self-tail-recursive countdown (> 4096 runs in O(1) stack!) & swapped-arg gcd
      fn tc_sum(n: Int, acc: Int) -> Int {
        if n == 0 { return acc }
        return tc_sum(n - 1, acc + n)
      }
      fn gcd(a: Int, b: Int) -> Int {
        if b == 0 { return a }
        return gcd(b, a % b)
      }

      // Non-copy-propped mutated source + valid immutable copy-prop
      fn copy_prop_check(p: Int) -> Int {
        let q = p
        let r = q
        let mut x = 10
        let y = x
        x = 99
        return r + q + y + x
      }

      fn main() -> Int {
        // Extern-only ebx promotion check across recursive caller
        let h = r4_alloc(32)
        let mut i = 0
        while i < 8 { r4_set32(h, i, i + 1) i = i + 1 }
        geis ext_only_sum(h, 8) == 53
        r4_free(h)

        // Form 2a / 2b inlining (both expr and stmt positions!)
        geis lower_ascii(65) == 97 && lower_ascii(97) == 97
        geis pick_sign(-5) == -1 && pick_sign(5) == 1
        pick_sign(-1)

        // Bitwise-test & shift-mask branch fusion across edge values
        geis swar_hit(0x01020300) == 1
        geis swar_hit(0x01020003) == 2
        geis swar_hit(0x01000203) == 3
        geis swar_hit(0x00ffffff) == 4
        geis swar_hit(0x01020304) == 0
        geis shr(0x01000000, 24) != 0
        geis swar_hit(-1) == 0
        geis swar_hit(-2130640639) == 0
        geis shr(-2147483648, 24) != 0
        geis (shr(-1, 31) != 0) && (shr(2147483647, 31) == 0) && (shr(0, 0) == 0) && (shr(1, 0) != 0)
        let mask = 0x0f00
        geis ((0x0100 & mask) != 0) && ((0x1000 & mask) == 0)
        let b_val = shr(0x00123456, 24) == 0
        geis b_val == 1

        // Downward IV loop (v > bound) + && guard IV loop
        let mut d = 10
        let mut dsum = 0
        while d > -5 {
          dsum = dsum + d
          d = d - 1
        }
        geis dsum == 45
        let mut k = 1
        while k < 10 && (k & 3) != 0 {
          k = k + 1
        }
        geis k == 4

        // Self-recursion, self-TCO (> 4096 depth), gcd & copy-prop
        geis fact(6) == 720
        geis tc_sum(20000, 0) == 200010000
        geis gcd(1071, 462) == 21
        geis copy_prop_check(5) == 119
        return 0
      }
    `;
    const { exePath: v2Exe, objPath: v2Obj } = buildOpt('v2_passes_ok', v2Src, { emitObj: true });
    const v2Res = runBounded(v2Exe, [], { cwd: tmp, env: cleanEnv });
    assert.equal(v2Res.status, 0, `v2_passes_ok exited ${v2Res.status}`);

    // Verify emitted x86-64 actually contains SWAR `test ...,0xff000000` and `push rbx` (extern-only ebx promotion)
    const dis = execFileSync('objdump', ['-d', '-M', 'intel', v2Obj], { encoding: 'utf8', env: cleanEnv, timeout: 15000 });
    assert.match(dis, /test\s+[a-z0-9]+,0xff000000/, 'expected fused `test r32, 0xff000000` for shr(x, 24) == 0');
    assert.match(dis, /push\s+rbx/, 'expected callee-saved rbx promotion for extern-only function');
  });
});
