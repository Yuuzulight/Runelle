'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const STAGE4_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage4');
const STDLIB_S4_DIR = path.join(REPO_ROOT, 'stdlib', 'stage4');

const FRONT_SRC = path.join(STAGE4_DIR, 'runellec4-front.runelle');
const OPT_SRC = path.join(STAGE4_DIR, 'runellec4-opt.runelle');
const WIN64_SRC = path.join(STAGE4_DIR, 'runellec4-win64.runelle');
const ARM64_SRC = path.join(STAGE4_DIR, 'runellec4-arm64.runelle');
const EV_RT_C = path.join(STAGE4_DIR, 'runtime-stage4-eventloop.c');
const GENERICS_LIB = path.join(STDLIB_S4_DIR, 'generics.runelle');
const EV_LIB = path.join(STDLIB_S4_DIR, 'event_loop.runelle');

const { bootstrapStage4Compilers } = require(path.join(REPO_ROOT, 'tools', 'ci', 'stage4-cross-verify.js'));

const SKIP = process.platform !== 'linux' || process.arch !== 'x64';
const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };

function runBounded(exe, args = [], opts = {}) {
  const r = spawnSync('/usr/bin/setpriv', [
    '--no-new-privs', '/usr/bin/prlimit', '--cpu=15', '--', exe, ...args,
  ], {
    cwd: opts.cwd,
    env: opts.env || CLEAN_ENV,
    input: opts.input,
    maxBuffer: 32 << 20,
    timeout: 25000,
  });
  if (r.error) throw r.error;
  return r;
}

function assertCleanElf(exePath) {
  const ph = execFileSync('readelf', ['-lW', exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  assert.match(ph, /GNU_STACK.* RW /, `${exePath} must have GNU_STACK RW`);
  const dyn = execFileSync('readelf', ['-d', exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  const needed = dyn.split('\n').filter(l => l.includes('(NEEDED)'));
  assert.equal(needed.length, 1, `expected only libc.so.6 NEEDED in ${exePath}, got: ${needed.join(', ')}`);
  assert.match(needed[0], /\[libc\.so\.6\]/);
}

function compileAndLink(compilerExe, rtObjs, srcText, outName, tmpDir) {
  const r = runBounded(compilerExe, [], { input: srcText });
  assert.equal(r.status, 0, `${path.basename(compilerExe)} failed (${r.status}): ${r.stderr.toString()}`);
  const objPath = path.join(tmpDir, `${outName}.o`);
  const exePath = path.join(tmpDir, outName);
  fs.writeFileSync(objPath, r.stdout);
  execFileSync('cc', [...rtObjs, objPath, '-Wl,-z,noexecstack', '-o', exePath], { env: CLEAN_ENV, timeout: 20000 });
  return { objPath, objBytes: r.stdout, exePath };
}

test('Stage-4.5 front-end (generics, Option/Result + ?, closures) & native epoll event loop', { skip: SKIP, timeout: 180000 }, async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-lang-powerups-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const genericsSrc = fs.readFileSync(GENERICS_LIB, 'utf8');
  const evLibSrc = fs.readFileSync(EV_LIB, 'utf8');

  // 1. Bootstrap rc4_3, rc4opt_2, rc4-win64, rc4-arm64, and compile runellec4-front with BOTH rc4_3 & rc4opt_2
  const { rc4Exe: rc4_3, rt4Obj } = (() => {
    bootstrapStage4Compilers(tmpDir, ['linux-x64']);
    return {
      rc4Exe: path.join(tmpDir, 'rc4', 'rc4_3'),
      rt4Obj: path.join(tmpDir, 'rc4', 'runtime-stage4.o'),
    };
  })();

  const rc4opt1 = compileAndLink(rc4_3, [rt4Obj], fs.readFileSync(OPT_SRC), 'rc4opt_1', tmpDir);
  const rc4opt2 = compileAndLink(rc4opt1.exePath, [rt4Obj], fs.readFileSync(OPT_SRC), 'rc4opt_2', tmpDir);
  const rc4win = compileAndLink(rc4_3, [rt4Obj], fs.readFileSync(WIN64_SRC), 'rc4_win64', tmpDir);
  const rc4arm = compileAndLink(rc4_3, [rt4Obj], fs.readFileSync(ARM64_SRC), 'rc4_arm64', tmpDir);

  const frontSrc = fs.readFileSync(FRONT_SRC);
  const frontRc4 = compileAndLink(rc4_3, [rt4Obj], frontSrc, 'runellec4_front_rc4', tmpDir);
  const frontOpt = compileAndLink(rc4opt2.exePath, [rt4Obj], frontSrc, 'runellec4_front_opt', tmpDir);
  assertCleanElf(frontRc4.exePath);
  assertCleanElf(frontOpt.exePath);

  // Helper: lower via BOTH frontRc4 and frontOpt (requiring byte-identical output), compile on all 4 backends, run on rc4_3 & rc4opt_2
  function lowerBoth(src, args = []) {
    const r1 = runBounded(frontRc4.exePath, args, { input: src });
    const r2 = runBounded(frontOpt.exePath, args, { input: src });
    assert.equal(r1.status, r2.status, `front status mismatch: rc4=${r1.status} opt=${r2.status}`);
    if (r1.status === 0) {
      assert.ok(r1.stdout.equals(r2.stdout), 'front_rc4 and front_rc4opt emitted different lowered Stage-4 output');
    }
    return { status: r1.status, stdout: r1.stdout.toString('utf8'), stderr: r1.stderr.toString('utf8') };
  }

  function runAllBackends(label, src, expectExit = 0, expectStdout = '') {
    const low = lowerBoth(src);
    assert.equal(low.status, 0, `${label}: front failed (${low.status}): ${low.stderr}`);
    const out1 = compileAndLink(rc4_3, [rt4Obj], low.stdout, `${label}_rc4`, tmpDir);
    const out2 = compileAndLink(rc4opt2.exePath, [rt4Obj], low.stdout, `${label}_opt`, tmpDir);
    // Cross-backend emit verification (Win64 COFF + ARM64 ELF64)
    const winRes = runBounded(rc4win.exePath, [], { input: low.stdout });
    assert.equal(winRes.status, 0, `${label}: rc4-win64 failed (${winRes.status})`);
    assert.ok(winRes.stdout.length > 0 && winRes.stdout.readUInt16LE(0) === 0x8664, `${label}: invalid Win64 COFF`);
    const armRes = runBounded(rc4arm.exePath, [], { input: low.stdout });
    assert.equal(armRes.status, 0, `${label}: rc4-arm64 failed (${armRes.status})`);
    assert.ok(armRes.stdout.length > 64 && armRes.stdout.readUInt16LE(18) === 183, `${label}: invalid ARM64 ELF`);

    const run1 = runBounded(out1.exePath, []);
    const run2 = runBounded(out2.exePath, []);
    assert.equal(run1.status, expectExit, `${label} rc4_3 exit=${run1.status}, want ${expectExit}`);
    assert.equal(run2.status, expectExit, `${label} rc4opt_2 exit=${run2.status}, want ${expectExit}`);
    if (expectStdout !== null) {
      assert.equal(run1.stdout.toString('utf8'), expectStdout, `${label} rc4_3 stdout mismatch`);
      assert.equal(run2.stdout.toString('utf8'), expectStdout, `${label} rc4opt_2 stdout mismatch`);
    }
    return { lowered: low.stdout, rc4Obj: out1.objBytes, optObj: out2.objBytes };
  }

  await t.test('Standard === Spell parity: generics, nested >>, MapOf/VecOf, Option/Result', () => {
    const std = `${genericsSrc}
program
struct Box<T> { val: T }
struct Pair<A, B> { first: A, second: B }
enum Either<A, B> { Left(a: A), Right(b: B) }
fn id<T>(x: T) -> T { return x }
fn swap<A, B>(p: Pair<A, B>) -> Pair<B, A> {
  return Pair<B, A> { first: p.second, second: p.first }
}
fn main() -> Int {
  let b: Box<Int> = Box<Int> { val: 42 }
  let x = id<Int>(b.val)
  let y = id(99)
  let p: Pair<Int, String> = Pair<Int, String> { first: 7, second: "ok" }
  let q = swap(p)
  let nested: Box<Option<Pair<Int, Int>>> = Box<Option<Pair<Int, Int>>> {
    val: Option<Pair<Int, Int>>::Some(Pair<Int, Int> { first: x, second: y })
  }
  let np: Pair<Int, Int> = opt_unwrap(nested.val)
  let e1: Either<Int, Int> = Either<Int, Int>::Right(55)
  let ev = match e1 { Left(a) => a, Right(b2) => b2 }
  geis q.second == 7 && np.first == 42 && np.second == 99 && ev == 55

  // Exercise MapOf<Int, Int> across rehash (> 16 entries), contains, remove, free
  let m = mapof_new<Int, Int>()
  let mut i = 1
  while i <= 40 {
    mapof_set<Int, Int>(m, i, i * 3)
    i = i + 1
  }
  geis mapof_len<Int, Int>(m) == 40
  geis opt_unwrap(mapof_get<Int, Int>(m, 17)) == 51
  geis mapof_contains<Int, Int>(m, 999) == 0
  geis opt_unwrap(mapof_remove<Int, Int>(m, 17)) == 51
  geis mapof_len<Int, Int>(m) == 39
  geis opt_is_none(mapof_get<Int, Int>(m, 17)) == 1
  mapof_free<Int, Int>(m)
  return 0
}
`;
    const spell = `${genericsSrc}
system
form Box<T> (val: T)
form Pair<A, B> { first: A, second: B }
aspect Either<A, B> { Left(a: A), Right(b: B) }
art id<T>(x: T) -> T { return x }
art swap<A, B>(p: Pair<A, B>) -> Pair<B, A> {
  return Pair<B, A> { first: p.second, second: p.first }
}
art main() -> Int {
  bind b: Box<Int> = Box<Int> { val: 42 }
  bind x = invoke id<Int>(b.val)
  bind y = invoke id(99)
  bind p: Pair<Int, String> = Pair<Int, String> { first: 7, second: "ok" }
  bind q = invoke swap(p)
  bind nested: Box<Option<Pair<Int, Int>>> = Box<Option<Pair<Int, Int>>> {
    val: Option<Pair<Int, Int>>::Some(Pair<Int, Int> { first: x, second: y })
  }
  bind np: Pair<Int, Int> = invoke opt_unwrap(nested.val)
  bind e1: Either<Int, Int> = Either<Int, Int>::Right(55)
  bind ev = match e1 { Left(a) => a, Right(b2) => b2 }
  geis q.second == 7 && np.first == 42 && np.second == 99 && ev == 55

  bind m = invoke mapof_new<Int, Int>()
  bind mut i = 1
  while i <= 40 {
    invoke mapof_set<Int, Int>(m, i, i * 3)
    set i = i + 1
  }
  geis invoke mapof_len<Int, Int>(m) == 40
  geis invoke opt_unwrap(invoke mapof_get<Int, Int>(m, 17)) == 51
  geis invoke mapof_contains<Int, Int>(m, 999) == 0
  geis invoke opt_unwrap(invoke mapof_remove<Int, Int>(m, 17)) == 51
  geis invoke mapof_len<Int, Int>(m) == 39
  geis invoke opt_is_none(invoke mapof_get<Int, Int>(m, 17)) == 1
  invoke mapof_free<Int, Int>(m)
  return 0
}
`;
    const rStd = runAllBackends('gen_std', std);
    const rSpell = runAllBackends('gen_spell', spell);
    assert.equal(rStd.lowered, rSpell.lowered, 'Standard and Spell generics must lower byte-identically');
    assert.ok(rStd.rc4Obj.equals(rSpell.rc4Obj), 'Standard and Spell rc4_3 objects must match byte-for-byte');
    assert.ok(rStd.optObj.equals(rSpell.optObj), 'Standard and Spell rc4opt_2 objects must match byte-for-byte');
  });

  await t.test('Standard === Spell parity: Option/Result + checked ? (expr, &&, ||, while, closure)', () => {
    const std = `${genericsSrc}
program
fn safe_div(a: Int, b: Int) -> Result<Int, Int> {
  if b == 0 { return Result<Int, Int>::Err(77) }
  return Result<Int, Int>::Ok(a / b)
}
fn ok_to_str(flag: Int) -> Result<String, Int> {
  let v = safe_div(10, flag)?
  if v > 0 { return Result<String, Int>::Ok("pos") }
  return Result<String, Int>::Ok("nonpos")
}
fn calc_sc(a: Int, b: Int) -> Result<Int, Int> {
  let both = (a > 0) && (safe_div(10, b)? == 5)
  let either = (a == 0) || (safe_div(10, b)? == 2)
  if both && either { return Result<Int, Int>::Ok(1) }
  if both { return Result<Int, Int>::Ok(2) }
  if either { return Result<Int, Int>::Ok(3) }
  return Result<Int, Int>::Ok(4)
}
fn opt_pos(n: Int) -> Option<Int> {
  if n <= 0 { return Option<Int>::None }
  return Option<Int>::Some(n)
}
fn while_try(limit: Int) -> Option<Int> {
  let mut i = 1
  let mut sum = 0
  while opt_pos(limit - i + 1)? > 0 {
    sum = sum + i
    i = i + 1
  }
  return Option<Int>::Some(sum)
}
fn main() -> Int {
  geis res_is_ok(ok_to_str(2)) == 1
  geis res_unwrap_err(ok_to_str(0)) == 77
  geis res_unwrap(calc_sc(0, 0)) == 3
  geis res_unwrap(calc_sc(1, 2)) == 2
  geis res_unwrap(calc_sc(1, 5)) == 3
  geis res_unwrap(calc_sc(1, 10)) == 4
  geis res_unwrap_err(calc_sc(1, 0)) == 77
  geis opt_is_none(while_try(3)) == 1
  let f: Fn(Int) -> Result<Int, Int> = |d: Int| -> Result<Int, Int> {
    let q = safe_div(20, d)?
    return Result<Int, Int>::Ok(q + 1)
  }
  geis res_unwrap(f(4)) == 6
  geis res_unwrap_err(f(0)) == 77
  return 0
}
`;
    const spell = `${genericsSrc}
system
art safe_div(a: Int, b: Int) -> Result<Int, Int> {
  if b == 0 { return Result<Int, Int>::Err(77) }
  return Result<Int, Int>::Ok(a / b)
}
art ok_to_str(flag: Int) -> Result<String, Int> {
  bind v = invoke safe_div(10, flag)?
  if v > 0 { return Result<String, Int>::Ok("pos") }
  return Result<String, Int>::Ok("nonpos")
}
art calc_sc(a: Int, b: Int) -> Result<Int, Int> {
  bind both = (a > 0) && (invoke safe_div(10, b)? == 5)
  bind either = (a == 0) || (invoke safe_div(10, b)? == 2)
  if both && either { return Result<Int, Int>::Ok(1) }
  if both { return Result<Int, Int>::Ok(2) }
  if either { return Result<Int, Int>::Ok(3) }
  return Result<Int, Int>::Ok(4)
}
art opt_pos(n: Int) -> Option<Int> {
  if n <= 0 { return Option<Int>::None }
  return Option<Int>::Some(n)
}
art while_try(limit: Int) -> Option<Int> {
  bind mut i = 1
  bind mut sum = 0
  while invoke opt_pos(limit - i + 1)? > 0 {
    set sum = sum + i
    set i = i + 1
  }
  return Option<Int>::Some(sum)
}
art main() -> Int {
  geis invoke res_is_ok(invoke ok_to_str(2)) == 1
  geis invoke res_unwrap_err(invoke ok_to_str(0)) == 77
  geis invoke res_unwrap(invoke calc_sc(0, 0)) == 3
  geis invoke res_unwrap(invoke calc_sc(1, 2)) == 2
  geis invoke res_unwrap(invoke calc_sc(1, 5)) == 3
  geis invoke res_unwrap(invoke calc_sc(1, 10)) == 4
  geis invoke res_unwrap_err(invoke calc_sc(1, 0)) == 77
  geis invoke opt_is_none(invoke while_try(3)) == 1
  bind f: Fn(Int) -> Result<Int, Int> = cast |d: Int| -> Result<Int, Int> {
    bind q = invoke safe_div(20, d)?
    return Result<Int, Int>::Ok(q + 1)
  }
  geis invoke res_unwrap(f(4)) == 6
  geis invoke res_unwrap_err(f(0)) == 77
  return 0
}
`;
    const rStd = runAllBackends('try_std', std);
    const rSpell = runAllBackends('try_spell', spell);
    assert.equal(rStd.lowered, rSpell.lowered);
    assert.ok(rStd.rc4Obj.equals(rSpell.rc4Obj));
    assert.ok(rStd.optObj.equals(rSpell.optObj));
  });

  await t.test('Standard === Spell parity: closures (9-cap, nested, shadowing, struct field, named fn, zero raw ptrs)', () => {
    const std = `${genericsSrc}
program
struct Handler { cb: Fn(Int) -> Int, bias: Int }
fn double(x: Int) -> Int { return x * 2 }
fn apply<A, B>(f: Fn(A) -> B, x: A) -> B { return f(x) }
fn make_adder(k: Int) -> Fn(Int) -> Int {
  return |x: Int| -> Int { x + k }
}
fn main() -> Int {
  let c1 = 1
  let c2 = 2
  let c3 = 3
  let c4 = 4
  let c5 = 5
  let c6 = 6
  let c7 = 7
  let c8 = 8
  let c9 = 9
  let big: Fn(Int) -> Int = |x: Int| -> Int {
    x + c1 + c2 + c3 + c4 + c5 + c6 + c7 + c8 + c9
  }
  geis big(5) == 50

  // 0-arg closure
  let thunk: Fn() -> Int = || -> Int { c8 + c9 }
  geis thunk() == 17

  // Shadowing
  let x = 100
  let shadow: Fn(Int) -> Int = |x: Int| -> Int { x + 1 }
  geis shadow(4) == 5 && x == 100

  // Nested curried closure returning closure
  let outer = 50
  let curried = |a: Int| -> Fn(Int) -> Int {
    return |b: Int| -> Int { outer + a + b }
  }
  let g = curried(20)
  geis g(3) == 73

  // Named fn value + generic HOF + closure in struct field + immediate invocation
  geis apply(double, 21) == 42
  geis apply(make_adder(11), 31) == 42
  let h = Handler { cb: make_adder(10), bias: 2 }
  geis h.cb(30) + h.bias == 42
  geis (|z: Int| -> Int { z * 3 })(14) == 42

  // VecOf map/fold with capturing closures
  let v = vecof_new<Int>()
  vecof_push<Int>(v, 1)
  vecof_push<Int>(v, 2)
  vecof_push<Int>(v, 3)
  let v2 = vecof_map(v, |e: Int| -> Int { e * c2 + c1 })
  let sum = vecof_fold(v2, 0, |acc: Int, e: Int| -> Int { acc + e })
  geis sum == 15
  vecof_free<Int>(v)
  vecof_free<Int>(v2)
  return 0
}
`;
    const spell = `${genericsSrc}
system
form Handler { cb: Fn(Int) -> Int, bias: Int }
art double(x: Int) -> Int { return x * 2 }
art apply<A, B>(f: Fn(A) -> B, x: A) -> B { return f(x) }
art make_adder(k: Int) -> Fn(Int) -> Int {
  return cast |x: Int| -> Int { x + k }
}
art main() -> Int {
  bind c1 = 1
  bind c2 = 2
  bind c3 = 3
  bind c4 = 4
  bind c5 = 5
  bind c6 = 6
  bind c7 = 7
  bind c8 = 8
  bind c9 = 9
  bind big: Fn(Int) -> Int = cast |x: Int| -> Int {
    x + c1 + c2 + c3 + c4 + c5 + c6 + c7 + c8 + c9
  }
  geis big(5) == 50

  bind thunk: Fn() -> Int = cast || -> Int { c8 + c9 }
  geis thunk() == 17

  bind x = 100
  bind shadow: Fn(Int) -> Int = cast |x: Int| -> Int { x + 1 }
  geis shadow(4) == 5 && x == 100

  bind outer = 50
  bind curried = cast |a: Int| -> Fn(Int) -> Int {
    return cast |b: Int| -> Int { outer + a + b }
  }
  bind g = curried(20)
  geis g(3) == 73

  geis invoke apply(double, 21) == 42
  geis invoke apply(invoke make_adder(11), 31) == 42
  bind h = Handler { cb: invoke make_adder(10), bias: 2 }
  geis h.cb(30) + h.bias == 42
  geis (cast |z: Int| -> Int { z * 3 })(14) == 42

  bind v = invoke vecof_new<Int>()
  invoke vecof_push<Int>(v, 1)
  invoke vecof_push<Int>(v, 2)
  invoke vecof_push<Int>(v, 3)
  bind v2 = invoke vecof_map(v, cast |e: Int| -> Int { e * c2 + c1 })
  bind sum = invoke vecof_fold(v2, 0, cast |acc: Int, e: Int| -> Int { acc + e })
  geis sum == 15
  invoke vecof_free<Int>(v)
  invoke vecof_free<Int>(v2)
  return 0
}
`;
    const rStd = runAllBackends('clos_std', std);
    const rSpell = runAllBackends('clos_spell', spell);
    assert.equal(rStd.lowered, rSpell.lowered);
    assert.ok(rStd.rc4Obj.equals(rSpell.rc4Obj));
    assert.ok(rStd.optObj.equals(rSpell.optObj));
    assert.match(rStd.lowered, /fn __r4_clos_call_0\(/);
    assert.match(rStd.lowered, /fn __r4_clos_call_1\(/);
    assert.match(rStd.lowered, /fn __r4_clos_call_2\(/);
    // Verify emitted object uses direct defunctionalized calls (no indirect call reg/mem)
    const dis = execFileSync('objdump', ['-d', path.join(tmpDir, 'clos_std_opt.o')], { encoding: 'utf8', env: CLEAN_ENV });
    const indirectCalls = dis.split('\n').filter(l => /\bcall\s+[^0-9a-fx]/.test(l) && !l.includes('call   __r4_') && !l.match(/\bcall\s+[0-9a-f]+\s+</));
    assert.equal(indirectCalls.length, 0, `unexpected indirect calls:\n${indirectCalls.join('\n')}`);
  });

  await t.test('CLI modes: file arg, -, stdin, --help', () => {
    const samplePath = path.join(tmpDir, 'cli_sample.runelle');
    const sample = 'program\nfn main() -> Int { let f: Fn(Int) -> Int = |x: Int| -> Int { x + 1 }; return f(0) }\n';
    fs.writeFileSync(samplePath, sample);
    const viaStdin = lowerBoth(sample);
    const viaDash = lowerBoth(sample, ['-']);
    const viaFile = lowerBoth('', [samplePath]);
    assert.equal(viaStdin.status, 0);
    assert.equal(viaDash.stdout, viaStdin.stdout);
    assert.equal(viaFile.stdout, viaStdin.stdout);
    const help = runBounded(frontOpt.exePath, ['--help']);
    assert.equal(help.status, 0);
    assert.match(help.stdout.toString('utf8'), /Usage: runellec4-front/);
  });

  await t.test('Compile-time rejections (exit 2 from both front_rc4 and front_rc4opt)', () => {
    const cases = [
      ['try_in_int', `${genericsSrc}\nprogram\nfn bad(r: Result<Int, Int>) -> Int { return r? }\nfn main() -> Int { return 0 }\n`],
      ['try_in_box', `${genericsSrc}\nprogram\nstruct Box<T> { val: T }\nfn bad(o: Option<Int>) -> Box<Int> { let v = o?; return Box<Int> { val: v } }\nfn main() -> Int { return 0 }\n`],
      ['try_opt_in_res', `${genericsSrc}\nprogram\nfn bad(o: Option<Int>) -> Result<Int, Int> { let v = o?; return Result<Int, Int>::Ok(v) }\nfn main() -> Int { return 0 }\n`],
      ['try_err_mismatch', `${genericsSrc}\nprogram\nfn bad(r: Result<Int, String>) -> Result<Int, Int> { let v = r?; return Result<Int, Int>::Ok(v) }\nfn main() -> Int { return 0 }\n`],
      ['bad_struct_targ_arity', 'program\nstruct Box<T> { val: T }\nfn main() -> Int { let b: Box<Int, Int> = Box<Int> { val: 1 }; return 0 }\n'],
      ['bad_enum_targ_arity', `${genericsSrc}\nprogram\nfn main() -> Int { let r: Result<Int> = Result<Int, Int>::Ok(1); return 0 }\n`],
      ['bad_fn_targ_arity', 'program\nfn id<T>(x: T) -> T { return x }\nfn main() -> Int { return id<Int, Int>(1) }\n'],
      ['targs_on_plain_fn', 'program\nfn f(x: Int) -> Int { return x }\nfn main() -> Int { return f<Int>(1) }\n'],
      ['targs_on_plain_struct', 'program\nstruct Plain { x: Int }\nfn main() -> Int { let p: Plain<Int> = Plain { x: 1 }; return 0 }\n'],
      ['box_int_vs_str', 'program\nstruct Box<T> { val: T }\nfn main() -> Int { let b: Box<Int> = Box<String> { val: "x" }; return 0 }\n'],
      ['closure_arity_mismatch', 'program\nfn main() -> Int { let f: Fn(Int) -> Int = |x: Int, y: Int| -> Int { x + y }; return 0 }\n'],
      ['inf_poly_recursion', 'program\nstruct Box<T> { val: T }\nfn inf<T>(x: T) -> Int { return inf<Box<T>>(Box<T> { val: x }) }\nfn main() -> Int { return inf<Int>(1) }\n'],
    ];
    for (const [label, src] of cases) {
      const r = lowerBoth(src);
      assert.equal(r.status, 2, `${label}: expected compile-time exit 2, got ${r.status}`);
      assert.ok(r.stderr.includes('runellec4-front error'), `${label}: missing diagnostic stderr: ${r.stderr}`);
    }
  });

  await t.test('Deterministic runtime traps: UAF closure (exit 2), double-free (exit 2), bad tag (exit 2), opt_unwrap (exit 2), overflow/div0 (exit 3)', () => {
    runAllBackends('trap_uaf_clos', 'program\nextern fn r4_free(h: Int) -> Int\nfn main() -> Int { let k = 5; let f: Fn(Int) -> Int = |x: Int| -> Int { x + k }; r4_free(f); return f(1) }\n', 2, null);
    runAllBackends('trap_dblfree_clos', 'program\nextern fn r4_free(h: Int) -> Int\nfn main() -> Int { let f: Fn(Int) -> Int = |x: Int| -> Int { x }; r4_free(f); r4_free(f); return 0 }\n', 2, null);
    runAllBackends('trap_badtag_clos', 'program\nextern fn r4_alloc(b: Int) -> Int\nextern fn r4_set32(h: Int, i: Int, v: Int) -> Int\nfn main() -> Int { let f: Fn(Int) -> Int = |x: Int| -> Int { x }; let bad: Int = r4_alloc(4); r4_set32(bad, 0, 999); let g: Fn(Int) -> Int = bad; return g(1) }\n', 2, null);
    runAllBackends('trap_opt_unwrap', `${genericsSrc}\nprogram\nfn main() -> Int { let o: Option<Int> = Option<Int>::None; return opt_unwrap(o) }\n`, 2, null);
    runAllBackends('trap_ovf_clos', 'program\nfn main() -> Int { let f: Fn(Int) -> Int = |x: Int| -> Int { x + 1 }; return f(2147483647) }\n', 3, null);
    runAllBackends('trap_div0_res', `${genericsSrc}\nprogram\nfn f(z: Int) -> Result<Int, Int> { return Result<Int, Int>::Ok(10 / z) }\nfn main() -> Int { return res_unwrap(f(0)) }\n`, 3, null);
  });

  await t.test('Native epoll event loop: strict gcc/clang, NEEDED libc.so.6, 64 concurrent TCP echo clients + timers', async () => {
    const evObjGcc = path.join(tmpDir, 'runtime-stage4-eventloop-gcc.o');
    const evObjClang = path.join(tmpDir, 'runtime-stage4-eventloop-clang.o');
    execFileSync('gcc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', EV_RT_C, '-o', evObjGcc], { env: CLEAN_ENV });
    execFileSync('clang', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', EV_RT_C, '-o', evObjClang], { env: CLEAN_ENV });

    const serverSrc = `${evLibSrc}
program
extern fn r4_alloc(bytes: Int) -> Int
extern fn r4_free(h: Int) -> Int
extern fn r4_get32(h: Int, idx: Int) -> Int
extern fn r4_set32(h: Int, idx: Int, v: Int) -> Int
extern fn r4_get8(h: Int, idx: Int) -> Int
extern fn r4_set8(h: Int, idx: Int, v: Int) -> Int
extern fn r4_print_h(h: Int) -> Int
extern fn r4_write(b: Int) -> Int

fn print_i32(v: Int) -> Int {
  if v == 0 { return r4_write(48) }
  let buf = r4_alloc(16)
  let mut x = v
  let mut n = 0
  while x > 0 {
    r4_set8(buf, n, 48 + (x % 10))
    x = x / 10
    n = n + 1
  }
  let mut i = n - 1
  while i >= 0 {
    r4_write(r4_get8(buf, i))
    i = i - 1
  }
  r4_free(buf)
  return 0
}

fn main() -> Int {
  let ev = ev_new()
  let lfd = ev_tcp_listen(0, 128)
  let port = ev_tcp_local_port(lfd)
  ev_watch(ev, lfd, EV_READ, 1000)

  let t_once = ev_timer_add(ev, 40, 0, 2001)
  let t_rep = ev_timer_add(ev, 25, 25, 2002)

  r4_print_h("PORT:")
  print_i32(port)
  r4_write(10)

  let buf = r4_alloc(8192)
  let mut accepted = 0
  let mut closed = 0
  let mut once_cnt = 0
  let mut rep_cnt = 0
  let deadline = ev_now_ms() + 15000

  while (closed < 64 || once_cnt < 1 || rep_cnt < 2) && ev_now_ms() < deadline {
    let n = ev_poll(ev, 50)
    let mut i = 0
    while i < n {
      let fd = ev_event_fd(ev, i)
      let kind = ev_event_kind(ev, i)
      let tag = ev_event_tag(ev, i)
      if (kind & EV_TIMER) != 0 {
        if tag == 2001 { once_cnt = once_cnt + 1 }
        if tag == 2002 { rep_cnt = rep_cnt + 1 }
      } else if tag == 1000 {
        let mut c = ev_tcp_accept(lfd)
        while c > 0 {
          ev_watch(ev, c, EV_READ, 2000)
          accepted = accepted + 1
          c = ev_tcp_accept(lfd)
        }
      } else {
        let nr = ev_read(fd, buf, 0, 8192)
        if nr > 0 {
          let wr = ev_write_all_nb(fd, buf, 0, nr)
          geis wr == nr
        } else if nr == 0 || nr == -2 {
          ev_close(fd)
          closed = closed + 1
        }
      }
      i = i + 1
    }
  }

  geis accepted == 64 && closed == 64 && once_cnt == 1 && rep_cnt >= 2
  ev_timer_cancel(ev, t_once)
  ev_timer_cancel(ev, t_rep)
  ev_close(lfd)
  ev_free(ev)
  r4_free(buf)
  r4_print_h("ECHO64_OK\n")
  return 0
}
`;
    const srv = compileAndLink(rc4opt2.exePath, [rt4Obj, evObjGcc], serverSrc, 'ev64_server', tmpDir);
    assertCleanElf(srv.exePath);

    const out = await new Promise((resolve, reject) => {
      const child = spawn(srv.exePath, [], { env: CLEAN_ENV, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      let started = false;
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error(`ev64_server timed out (stdout=${JSON.stringify(stdout)} stderr=${JSON.stringify(stderr)})`));
      }, 20000);

      child.stderr.on('data', d => { stderr += d.toString(); });
      child.stdout.on('data', d => {
        stdout += d.toString();
        const m = stdout.match(/^PORT:(\d+)\n/);
        if (m && !started) {
          started = true;
          const port = Number(m[1]);
          const clients = Array.from({ length: 64 }, (_, idx) => new Promise((res, rej) => {
            const payload = Buffer.from(
              idx % 8 === 0
                ? `C${idx}:` + 'X'.repeat(5000) + '\n'
                : `client-${idx}-msg-alpha-beta-gamma\n`
            );
            const sock = net.createConnection({ host: '127.0.0.1', port }, () => {
              sock.write(payload);
            });
            let got = Buffer.alloc(0);
            sock.on('data', chunk => {
              got = Buffer.concat([got, chunk]);
              if (got.length >= payload.length) {
                if (!got.equals(payload)) {
                  sock.destroy();
                  rej(new Error(`client ${idx} echo mismatch`));
                  return;
                }
                sock.end();
              }
            });
            sock.on('end', res);
            sock.on('error', rej);
          }));
          Promise.all(clients).catch(err => {
            child.kill('SIGKILL');
            clearTimeout(timer);
            reject(err);
          });
        }
      });
      child.on('error', err => { clearTimeout(timer); reject(err); });
      child.on('close', code => {
        clearTimeout(timer);
        if (code !== 0) reject(new Error(`ev64_server exited ${code}: stdout=${stdout} stderr=${stderr}`));
        else resolve(stdout);
      });
    });

    assert.match(out, /ECHO64_OK\n/);
  });
});
