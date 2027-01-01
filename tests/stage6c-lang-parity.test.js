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

const { bootstrapStage4Compilers } = require(path.join(REPO_ROOT, 'tools', 'ci', 'stage4-cross-verify.js'));

const SKIP = process.platform !== 'linux' || process.arch !== 'x64';
const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };

function runRc6(compiler, args) {
  const res = spawnSync(compiler, args, { env: CLEAN_ENV, timeout: 60000 });
  return res;
}

function mustRunRc6(compiler, args) {
  const res = runRc6(compiler, args);
  assert.equal(res.status, 0, `${path.basename(compiler)} ${args.join(' ')} failed (${res.status}): ${res.stderr ? res.stderr.toString() : ''}`);
  return res;
}

function compileAndRun(rc6, rt6Obj, tmp, name, src, extraObjs = [], extraFlags = []) {
  const sp = path.join(tmp, `${name}.runelle`);
  const op = path.join(tmp, `${name}.o`);
  const ep = path.join(tmp, name);
  fs.writeFileSync(sp, src);
  mustRunRc6(rc6, [sp, ...extraFlags, '-o', op]);
  execFileSync('gcc', ['-no-pie', op, ...extraObjs, rt6Obj, '-o', ep], { env: CLEAN_ENV, timeout: 30000 });
  const r = spawnSync(ep, [], { env: CLEAN_ENV, encoding: 'utf8', timeout: 20000 });
  return { res: r, objPath: op, exePath: ep };
}

function f64ToBits(val) {
  const ab = new ArrayBuffer(8);
  new DataView(ab).setFloat64(0, val, true);
  return new DataView(ab).getBigUint64(0, true).toString();
}

function extractTextSection(target, buf) {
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
  throw new Error(`Unsupported target ${target}`);
}

test('Runelle Stage-6c language parity: enums/match/?, strings/tether/ptr_*, generics/traits/grant, fn-ptrs/closures, large-struct sret & escape/refinement', { skip: SKIP, timeout: 240000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-stage6c-'));
  try {
    const rt4Obj = path.join(tmp, 'runtime-stage4.o');
    const rt6Obj = path.join(tmp, 'runtime-stage6-vheap.o');
    execFileSync('gcc', ['-std=c11', '-O2', '-c', RT4_SRC, '-o', rt4Obj], { env: CLEAN_ENV, timeout: 30000 });
    execFileSync('gcc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic', '-c', RT6_VHEAP_SRC, '-o', rt6Obj], { env: CLEAN_ENV, timeout: 30000 });

    const boot = bootstrapStage4Compilers(path.join(tmp, 'boot'), ['linux-x64']);
    const rc4 = boot['linux-x64'];
    const c4 = (c, src, out) => {
      const r = spawnSync(c, [], { input: src, env: CLEAN_ENV, maxBuffer: 64 * 1024 * 1024, timeout: 60000 });
      assert.equal(r.status, 0);
      fs.writeFileSync(out, r.stdout);
    };
    const rc4optSrc = fs.readFileSync(RC4_OPT_SRC);
    for (let i = 1; i <= 3; i++) {
      const prev = i === 1 ? rc4 : path.join(tmp, `rc4opt_${i - 1}`);
      c4(prev, rc4optSrc, path.join(tmp, `rc4opt_${i}.o`));
      execFileSync('gcc', ['-no-pie', path.join(tmp, `rc4opt_${i}.o`), rt4Obj, '-o', path.join(tmp, `rc4opt_${i}`)], { env: CLEAN_ENV, timeout: 30000 });
    }
    c4(path.join(tmp, 'rc4opt_3'), fs.readFileSync(RC6_SSA_SRC), path.join(tmp, 's0.o'));
    const s0 = path.join(tmp, 's0');
    execFileSync('gcc', ['-no-pie', path.join(tmp, 's0.o'), rt4Obj, '-o', s0], { env: CLEAN_ENV, timeout: 30000 });

    for (let i = 1; i <= 3; i++) {
      const prev = i === 1 ? s0 : path.join(tmp, `rc6_${i - 1}`);
      const o = path.join(tmp, `rc6_${i}.o`);
      mustRunRc6(prev, [RC6_SELFHOST_SRC, '-o', o]);
      execFileSync('gcc', ['-no-pie', o, rt6Obj, '-o', path.join(tmp, `rc6_${i}`)], { env: CLEAN_ENV, timeout: 30000 });
    }
    const rc6 = path.join(tmp, 'rc6_3');
    assert.ok(fs.readFileSync(path.join(tmp, 'rc6_2.o')).equals(fs.readFileSync(path.join(tmp, 'rc6_3.o'))),
      'Stage-6 self-host fixed point differs');
    for (const pass of ['cleanup', 'format', 'owned', 'ranges', 'records', 'dispatch', 'format-expr', 'owned-records', 'object-calls', 'receiver-scope', 'object-targets', 'transfer', 'owned-pairs', 'owned-factory', 'owner-composition']) {
      await t.test('Stage-6 ergonomics / ' + pass, () => {
        execFileSync(process.execPath, [path.join(__dirname, 'stage6-' + pass + '.js'), rc6, rt6Obj],
          { env: CLEAN_ENV, timeout: 60000 });
      });
    }

    await t.test('Stage-6 ergonomics / deterministic cross-object emission', () => {
      const dir = path.join(REPO_ROOT, 'examples', 'stage6', 'ergonomics');
      for (const name of ['bound_trait', 'interpolation', 'owned', 'ranges', 'records_and_bytes', 'scoped-cleanup', 'trait_object', 'receiver_scope', 'transfer', 'owned_factory', 'owned_environment', 'owned_channels']) {
        const file = path.join(dir, name + '.runelle');
        const arm = [];
        for (const target of ['linux-x64', 'win64-coff', 'arm64-elf', 'arm64-macho']) {
          const obj = path.join(tmp, name + '.' + target + '.o');
          const args = [file, ...(target === 'linux-x64' ? [] : ['--target', target]), '-o', obj];
          mustRunRc6(rc6, args);
          const first = fs.readFileSync(obj);
          fs.unlinkSync(obj);
          mustRunRc6(rc6, args);
          assert.ok(first.length && first.equals(fs.readFileSync(obj)), name + ' ' + target);
          if (target.startsWith('arm64')) arm.push(extractTextSection(target, first));
        }
        assert.ok(arm[0].length && arm[0].equals(arm[1]), name + ' ARM64 text mismatch');
      }
    });

    await t.test('1. enum/element + exhaustive match + ? propagation (with unwind) + .rmi enum import + negative check', () => {
      // Export enum across .rmi boundary
      const depSrc = `module enum_dep
export enum Res {
  Ok(i64),
  Err(i64),
}

export fn div_checked_res(a: i64, b: i64) -> Res {
  if b == 0i64 { return Res::Err(99i64) }
  return Res::Ok(a / b)
}
`;
      const depSrcPath = path.join(tmp, 'enum_dep.runelle');
      const depObj = path.join(tmp, 'enum_dep.o');
      const depRmi = path.join(tmp, 'enum_dep.rmi');
      fs.writeFileSync(depSrcPath, depSrc);
      mustRunRc6(rc6, [depSrcPath, '--lib', '--emit-rmi', depRmi, '-o', depObj]);
      const rmiText = fs.readFileSync(depRmi, 'utf8');
      assert.match(rmiText, /^ENUM Res 2 Ok:0:i64 Err:1:i64$/m, `unexpected RMI enum line:\n${rmiText}`);

      const appSrc = `program
element Mana {
  Fire(i64),
  Ice(i64),
  Void,
}

struct Pair { a: i64, b: i64 }

service Bias {
  fn delta() -> i64
}

extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_vheap_live_handles() -> u64

fn bias_one() -> i64 { return 1i64 }
fn bias_ten() -> i64 { return 10i64 }

fn compute_with_q(a: i64, b: i64, buf: Handle) -> Res {
  provide Bias { delta: bias_ten } {
    tether buf as p, n {
      let q: i64 = div_checked_res(a, b)?
      let extra: i64 = ptr_get64(p, 0u64, n / 8u64)
      return Res::Ok(q + Bias::delta() + extra)
    }
  }
  return Res::Err(1i64)
}

fn mana_power(m: Mana) -> i64 {
  return match m {
    Mana::Fire(v) => v * 3i64,
    Ice(v) => v * 2i64,
    Void => 5i64,
  }
}

fn mana_pair(m: Mana) -> Pair {
  return match m {
    Mana::Fire(v) => Pair { a: v, b: 1i64 },
    _ => Pair { a: 0i64, b: 0i64 },
  }
}

fn int_class(x: i64) -> i64 {
  return match x {
    0i64 => 100i64,
    1i64 => 200i64,
    _ => 300i64,
  }
}

fn main() -> i64 {
  r6_print_i64(mana_power(Mana::Fire(7i64)))
  r6_print_i64(mana_power(Mana::Ice(9i64)))
  r6_print_i64(mana_power(Mana::Void))
  let p1: Pair = mana_pair(Mana::Fire(12i64))
  r6_print_i64(p1.a + p1.b)
  r6_print_i64(int_class(0i64))
  r6_print_i64(int_class(99i64))

  let buf: Handle = r6_alloc(16u64)
  tether buf as p, n {
    ptr_set64(p, 0u64, n / 8u64, 4i64)
  }
  provide Bias { delta: bias_one } {
    let ok_v: i64 = match compute_with_q(20i64, 4i64, buf) {
      Res::Ok(v) => v,
      Res::Err(e) => -e,
    }
    let err_v: i64 = match compute_with_q(20i64, 0i64, buf) {
      Res::Ok(v) => v,
      Res::Err(e) => -e,
    }
    r6_print_i64(ok_v)
    r6_print_i64(err_v)
    // Verify Bias service was restored to bias_one even after '?' early return!
    r6_print_i64(Bias::delta())
  }
  // Verify tether was exited even after '?' early return so r6_free succeeds!
  r6_free(buf)
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'enum_app', appSrc, [depObj], ['--import-rmi', depRmi]);
      assert.equal(res.status, 0, `enum_app failed (${res.status}): ${res.stderr}`);
      assert.deepEqual(res.stdout.trim().split('\n'), ['21', '18', '5', '13', '100', '300', '19', '-99', '1', '0']);

      // Negative test: non-exhaustive match MUST fail compilation
      const badMatch = path.join(tmp, 'bad_match.runelle');
      fs.writeFileSync(badMatch, `program
enum Color { Red, Green, Blue }
fn f(c: Color) -> i64 {
  return match c {
    Color::Red => 1i64,
    Color::Green => 2i64,
  }
}
fn main() -> i64 { return f(Color::Red) }
`);
      const badRes = runRc6(rc6, [badMatch, '-o', path.join(tmp, 'bad_match.o')]);
      assert.notEqual(badRes.status, 0, 'non-exhaustive match must fail compilation');
    });

    await t.test('2. First-class strings, lexical tether/anchor, inline ptr_* & deterministic exit 2 traps', () => {
      const src = `program
extern fn r6_str_eq(a: str, b: str) -> i64
extern fn r6_str_concat(a: str, b: str) -> String
extern fn r6_print_str(s: str) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_f64_to_bits(v: f64) -> u64
extern fn r6_len(h: Handle) -> u64
extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_vheap_live_handles() -> u64

fn early_exit_tether(h: Handle) -> i64 {
  anchor h as p, n {
    ptr_set8(p, 0u64, n, 65i64)
    return ptr_get8(p, 0u64, n)
  }
  return 0i64
}

fn main() -> i64 {
  let a: str = "Runelle"
  let b: String = " 6c"
  let c: str = r6_str_concat(a, b)
  let lit1: str = "line1\\t\\"ok\\""
  let lit2: str = "Runelle 6c"
  r6_print_str(c)
  r6_print_str(lit1)
  r6_print_i64(r6_str_eq(c, lit2))
  r6_print_i64(r6_str_eq(a, b))
  r6_print_u64(r6_len(c))
  r6_free(a)
  r6_free(b)
  r6_free(c)
  r6_free(lit1)
  r6_free(lit2)

  let buf: Handle = r6_alloc(32u64)
  r6_print_i64(early_exit_tether(buf))
  tether buf as p, n {
    ptr_set64(p, 1u64, n / 8u64, 987654321i64)
    ptr_setf64(p, 2u64, n / 8u64, 3.25)
    r6_print_i64(ptr_get64(p, 1u64, n / 8u64))
    r6_print_u64(r6_f64_to_bits(ptr_getf64(p, 2u64, n / 8u64)))
  }
  r6_free(buf)
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'str_tether', src);
      assert.equal(res.status, 0, `str_tether failed (${res.status}): ${res.stderr}`);
      assert.deepEqual(res.stdout.trim().split('\n'), [
        'Runelle 6c',
        'line1\t"ok"',
        '1',
        '0',
        '10',
        '65',
        '987654321',
        f64ToBits(3.25),
        '0',
      ]);

      // Trap test A: free inside tether -> exit 2
      const trapFree = `program
extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
fn main() -> i64 {
  let h: Handle = r6_alloc(16u64)
  tether h as p, n {
    r6_free(h)
  }
  return 0i64
}
`;
      assert.equal(compileAndRun(rc6, rt6Obj, tmp, 'trap_tether_free', trapFree).res.status, 2);

      // Trap test B: out-of-bounds ptr_get64 -> exit 2
      const trapOob = `program
extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
fn bad_read(h: Handle, idx: u64) -> i64 {
  tether h as p, n {
    return ptr_get64(p, idx, n / 8u64)
  }
  return 0i64
}
fn main() -> i64 {
  let h: Handle = r6_alloc(16u64)
  let v: i64 = bad_read(h, 2u64)
  r6_free(h)
  return v
}
`;
      assert.equal(compileAndRun(rc6, rt6Obj, tmp, 'trap_ptr_oob', trapOob).res.status, 2);
    });

    await t.test('3. Monomorphized generics (struct<T>, fn<T>) + trait/impl + Spell grant Trait for Type (zero vtables)', () => {
      const src = `program
struct Box<T> { val: T }
struct Alpha { v: i64 }
struct Beta { w: i64 }

trait Metric {
  fn score(self) -> i64
}

impl Alpha {
  fn scale(self, k: i64) -> Alpha {
    return Alpha { v: self.v * k }
  }
  fn make(v: i64) -> Alpha {
    return Alpha { v: v }
  }
}

impl Metric for Alpha {
  fn score(self) -> i64 { return self.v + 10i64 }
}

grant Metric for Beta {
  fn score(self) -> i64 { return self.w * 10i64 }
}

fn id<T>(x: T) -> T {
  return x
}

export fn measure<T: Metric>(x: T) -> i64 {
  return x.score()
}

extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_f64_to_bits(v: f64) -> u64

fn main() -> i64 {
  let bi: Box<i64> = Box<i64> { val: 42i64 }
  let bf: Box<f64> = Box<f64> { val: 2.5 }
  r6_print_i64(bi.val)
  r6_print_u64(r6_f64_to_bits(bf.val))
  r6_print_i64(id(19i64))
  r6_print_i64(id<i64>(7i64))
  r6_print_u64(r6_f64_to_bits(id(3.5)))

  let a: Alpha = Alpha::make(5i64).scale(4i64)
  let b: Beta = Beta { w: 6i64 }
  r6_print_i64(measure(a))
  r6_print_i64(measure(b))
  return 0i64
}
`;
      const { res, objPath } = compileAndRun(rc6, rt6Obj, tmp, 'gen_traits', src);
      assert.equal(res.status, 0, `gen_traits failed (${res.status}): ${res.stderr}`);
      assert.deepEqual(res.stdout.trim().split('\n'), ['42', f64ToBits(2.5), '19', '7', f64ToBits(3.5), '30', '60']);

      // Confirm zero indirect calls (`call *%`) in monomorphized measure specializations
      const dis = execFileSync('objdump', ['-d', objPath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
      assert.ok(!/call\s+\*/.test(dis), `expected zero indirect calls in monomorphized object:\n${dis}`);
    });

    await t.test('4. Function pointers (fn(...) -> R) & closures (0-cap, 1-cap inline, multi-cap & returned factory)', () => {
      const src = `program
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_f64_to_bits(v: f64) -> u64

fn add1(x: i64) -> i64 { return x + 1i64 }

fn apply_fp(f: fn(i64) -> i64, x: i64) -> i64 {
  return f(x)
}

fn apply_cl(f: Fn(i64) -> i64, x: i64) -> i64 {
  return f(x)
}

fn make_affine(m: i64, b: i64) -> Fn(i64) -> i64 {
  return |x: i64| -> i64 { x * m + b }
}

fn main() -> i64 {
  r6_print_i64(apply_fp(add1, 41i64))
  let z: Fn() -> i64 = || -> i64 { 7i64 }
  r6_print_i64(z())

  let base: i64 = 100i64
  let c1: Fn(i64) -> i64 = |x: i64| -> i64 { x + base }
  r6_print_i64(c1(23i64))
  r6_print_i64(apply_cl(c1, 5i64))

  let aff: Fn(i64) -> i64 = make_affine(3i64, 4i64)
  r6_print_i64(aff(10i64))
  r6_print_i64(apply_cl(aff, 6i64))

  let scale: f64 = 2.5
  let off: f64 = 1.25
  let fc: Fn(f64) -> f64 = |x: f64| -> f64 { x * scale + off }
  r6_print_u64(r6_f64_to_bits(fc(4.0)))
  return 0i64
}
`;
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'fn_clos', src);
      assert.equal(res.status, 0, `fn_clos failed (${res.status}): ${res.stderr}`);
      assert.deepEqual(res.stdout.trim().split('\n'), ['42', '7', '123', '105', '34', '22', f64ToBits(11.25)]);
    });

    await t.test('5. Large-struct (3..8 fields) hidden-sret return ABI incl. mixed fields & .rmi separate compilation', () => {
      const depSrc = `module sret_dep
export struct Vec4 { x: f64, y: f64, z: f64, w: f64 }
export struct Rec6 { a: i64, b: f64, c: i32, d: i64, e: f32, f: i64 }

export fn make_vec4(s: f64) -> Vec4 {
  return Vec4 { x: s, y: s + 1.0, z: s + 2.0, w: s + 3.0 }
}

export fn make_rec6(k: i64) -> Rec6 {
  return Rec6 { a: k, b: f64(k) * 1.5, c: i32(k + 2i64), d: k * 10i64, e: f32(2.25), f: k - 3i64 }
}
`;
      const depPath = path.join(tmp, 'sret_dep.runelle');
      const depObj = path.join(tmp, 'sret_dep.o');
      const depRmi = path.join(tmp, 'sret_dep.rmi');
      fs.writeFileSync(depPath, depSrc);
      mustRunRc6(rc6, [depPath, '--lib', '--emit-rmi', depRmi, '-o', depObj]);

      const appSrc = `program
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_f64_to_bits(v: f64) -> u64

fn pick_vec4(flag: Bool) -> Vec4 {
  return if flag { make_vec4(10.0) } else { make_vec4(1.0) }
}

fn main() -> i64 {
  let v: Vec4 = pick_vec4(true)
  r6_print_u64(r6_f64_to_bits(v.x + v.y + v.z + v.w))
  let r: Rec6 = make_rec6(4i64)
  r6_print_i64(r.a)
  r6_print_u64(r6_f64_to_bits(r.b))
  r6_print_i64(i64(r.c))
  r6_print_i64(r.d)
  r6_print_u64(r6_f64_to_bits(f64_from_f32(r.e)))
  r6_print_i64(r.f)
  return 0i64
}
`;
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'sret_app', appSrc, [depObj], ['--import-rmi', depRmi]);
      assert.equal(res.status, 0, `sret_app failed (${res.status}): ${res.stderr}`);
      assert.deepEqual(res.stdout.trim().split('\n'), [
        f64ToBits(46.0),
        '4',
        f64ToBits(6.0),
        '6',
        '40',
        f64ToBits(2.25),
        '1',
      ]);
    });

    await t.test('Loop preheaders preserve aliasing, zero trips, strict faults and mutable bounds', () => {
      const src = `program
extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
export fn alias_sum(h: Handle, count: u64, idx: u64) -> i64 {
  let mut acc: i64 = 0i64
  tether h as p, cap {
    let mut i: u64 = 0u64
    while i < count {
      let v: i64 = ptr_get8(p, idx, cap)
      ptr_set8(p, idx, cap, v + 1i64)
      acc = acc + v
      i = i + 1u64
    }
  }
  return acc
}
export fn flagged(h: Handle, count: u64, a: u64, b: u64) -> u64 {
  let mut acc: u64 = 0u64
  tether h as p, cap {
    geis count <= cap
    let mut i: u64 = 0u64
    while i < count {
      let v: u64 = u64(ptr_get8(p, i, cap))
      acc = acc + (v & (a | b))
      i = i + 1u64
    }
  }
  return acc
}
export fn ordered(h: Handle, count: u64, idx: u64, x: i64) -> i64 {
  let mut acc: i64 = 0i64
  tether h as p, cap {
    let mut i: u64 = 0u64
    while i < count {
      let y: i64 = x + 1i64
      acc = y + ptr_get8(p, idx, cap)
      i = i + 1u64
    }
  }
  return acc
}
fn changing(h: Handle, count: u64) -> i64 {
  let mut acc: i64 = 0i64
  tether h as p, cap {
    let mut i: u64 = 0u64
    while i < count {
      i = i + 1u64
      acc = acc + ptr_get8(p, i, count)
    }
  }
  return acc
}
fn main() -> i64 {
  let h: Handle = r6_alloc(4u64)
  tether h as p, n {
    let mut k: u64 = 0u64
    while k < n {
      ptr_set8(p, k, n, 0i64)
      k = k + 1u64
    }
  }
  let z: i64 = alias_sum(h, 0u64, 4u64)
  let x: i64 = alias_sum(h, 4u64, 3u64)
  let y: u64 = flagged(h, 4u64, 2u64, 4u64)
  let result: i64 = RESULT
  r6_free(h)
  return result
}
`;
      const cases = [
        ['loop_ok', 'x + z + i64(y)', 10],
        ['loop_empty', 'ordered(h, 0u64, 4u64, 9223372036854775807i64)', 0],
        ['loop_bounds', 'alias_sum(h, 1u64, 4u64)', 2],
        ['loop_limit', 'i64(flagged(h, 5u64, 2u64, 4u64))', 2],
        ['loop_first', 'ordered(h, 1u64, 4u64, 9223372036854775807i64)', 3],
        ['loop_step', 'changing(h, 2u64)', 2],
      ];
      for (const [name, expr, status] of cases) {
        const {res, objPath} = compileAndRun(rc6, rt6Obj, tmp, name, src.replace('RESULT', expr));
        assert.equal(res.status, status, name);
        if (name !== 'loop_ok') continue;
        // Recompile the same source twice per target through the native CLI.
        const targets = new Map();
        for (const target of ['x64-elf', 'win64-coff', 'arm64-elf', 'arm64-macho']) {
          const output = path.join(tmp, name + '-' + target + '.o');
          const flags = [path.join(tmp, name + '.runelle'), '--target', target, '-o', output];
          mustRunRc6(rc6, flags);
          const first = fs.readFileSync(output);
          mustRunRc6(rc6, flags);
          assert.deepEqual(fs.readFileSync(output), first, target);
          targets.set(target, first);
        }
        assert.deepEqual(targets.get('x64-elf'), fs.readFileSync(objPath));
        assert.deepEqual(extractTextSection('arm64-elf', targets.get('arm64-elf')),
          extractTextSection('arm64-macho', targets.get('arm64-macho')));
        const dis = fn => execFileSync('objdump', ['-d', '--disassemble=' + fn, objPath], {encoding:'utf8', env:CLEAN_ENV});
        const flags = dis('flagged');
        assert.equal(flags.match(/\bjae\b/g)?.length, 1, flags);
        assert.match(flags, /\bjbe\b[\s\S]*\bor\b[\s\S]*\bjae\b/, flags);
        const alias = dis('alias_sum');
        assert.equal(alias.match(/\bjae\b/g)?.length, 3, alias);
        assert.match(alias, /\bjae\b[\s\S]*\bjae\b[\s\S]*\bjae\b[\s\S]*\bmovzb/, alias);
      }
    });

    await t.test('6. Escape-to-region (0 vheap allocs), refinement trap/bounds elision & ARM64 .text identity', () => {
      const src = `program
extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_set64(h: Handle, idx: u64, v: i64) -> i64
extern fn r6_get64(h: Handle, idx: u64) -> i64
extern fn r6_vheap_alloc_count() -> u64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64

export fn escaped_sum() -> i64 {
  let buf: Handle = r6_alloc(128u64)
  let mut i: i64 = 0i64
  while i < 16i64 {
    r6_set64(buf, u64(i), i * 3i64)
    i = i + 1i64
  }
  let mut acc: i64 = 0i64
  let mut j: i64 = 0i64
  while j < 16i64 {
    acc = acc + r6_get64(buf, u64(j))
    j = j + 1i64
  }
  r6_free(buf)
  return acc
}

export fn refined_math(x: i64) -> i64 {
  let m: i64 = x & 255i64
  let d: i64 = (m % 7i64) + 1i64
  return (m * 3i64) / d
}

export fn refined_loop_sum(h: Handle) -> i64 {
  let mut total: i64 = 0i64
  tether h as p, n {
    let mut i: u64 = 0u64
    while i < n {
      total = total + ptr_get8(p, i, n)
      i = i + 1u64
    }
  }
  return total
}

fn main() -> i64 {
  let before: u64 = r6_vheap_alloc_count()
  let s: i64 = escaped_sum()
  let after: u64 = r6_vheap_alloc_count()
  r6_print_i64(s)
  r6_print_u64(after - before)
  r6_print_i64(refined_math(100i64))
  let h: Handle = r6_alloc(4u64)
  tether h as p, n {
    ptr_set8(p, 0u64, n, 1i64)
    ptr_set8(p, 1u64, n, 2i64)
    ptr_set8(p, 2u64, n, 3i64)
    ptr_set8(p, 3u64, n, 4i64)
  }
  r6_print_i64(refined_loop_sum(h))
  r6_free(h)
  return 0i64
}
`;
      const { res, objPath } = compileAndRun(rc6, rt6Obj, tmp, 'opt_s6c', src);
      assert.equal(res.status, 0, `opt_s6c failed (${res.status}): ${res.stderr}`);
      assert.deepEqual(res.stdout.trim().split('\n'), ['360', '0', '100', '10']);

      const disEsc = execFileSync('objdump', ['-dr', '--disassemble=escaped_sum', objPath], { encoding: 'utf8', env: CLEAN_ENV });
      assert.match(disEsc, /r6_region_enter/, 'escaped_sum must enter region frame');
      assert.match(disEsc, /r6_region_alloc_u64/, 'escaped_sum must allocate from region');
      assert.match(disEsc, /r6_region_exit/, 'escaped_sum must exit region frame');
      assert.doesNotMatch(disEsc, /\br6_alloc\b/, 'escaped_sum must not call r6_alloc');

      const disMath = execFileSync('objdump', ['-d', '--disassemble=refined_math', objPath], { encoding: 'utf8', env: CLEAN_ENV });
      assert.doesNotMatch(disMath, /\bjo\b/, `refined_math should elide overflow jo traps:\n${disMath}`);

      const disLoop = execFileSync('objdump', ['-d', '--disassemble=refined_loop_sum', objPath], { encoding: 'utf8', env: CLEAN_ENV });
      const jaeLines = disLoop.split('\n').filter(l => /\bjae\b/.test(l));
      assert.equal(jaeLines.length, 1, `expected only the unsigned while i < n loop-exit jae:\n${disLoop}`);
      assert.match(jaeLines[0], /<refined_loop_sum\+/, `jae must be loop exit, not trap2:\n${disLoop}`);

      // Unrefined runtime overflow & div-by-zero still trap with exit 3
      const trapOvf = `program
fn bad_add(a: i64, b: i64) -> i64 { return a + b }
fn main() -> i64 { return bad_add(9223372036854775807i64, 1i64) }
`;
      assert.equal(compileAndRun(rc6, rt6Obj, tmp, 'unrefined_ovf', trapOvf).res.status, 3);
      const trapDiv = `program
fn bad_div(a: i64, b: i64) -> i64 { return a / b }
fn main() -> i64 { return bad_div(10i64, 0i64) }
`;
      assert.equal(compileAndRun(rc6, rt6Obj, tmp, 'unrefined_div', trapDiv).res.status, 3);

      // Cross-target emit & bit-identical AArch64 .text words
      const optSrcPath = path.join(tmp, 'opt_s6c.runelle');
      const winObj = path.join(tmp, 'opt_s6c.obj');
      const elfObj = path.join(tmp, 'opt_s6c.arm64.o');
      const machoObj = path.join(tmp, 'opt_s6c.macho.o');
      mustRunRc6(rc6, [optSrcPath, '--target', 'win64-coff', '-o', winObj]);
      mustRunRc6(rc6, [optSrcPath, '--target', 'arm64-elf', '-o', elfObj]);
      mustRunRc6(rc6, [optSrcPath, '--target', 'arm64-macho', '-o', machoObj]);
      const eText = extractTextSection('arm64-elf', fs.readFileSync(elfObj));
      const mText = extractTextSection('arm64-macho', fs.readFileSync(machoObj));
      assert.ok(eText.equals(mText), `arm64-elf vs arm64-macho Stage-6c .text mismatch (${eText.length}B vs ${mText.length}B)`);
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
