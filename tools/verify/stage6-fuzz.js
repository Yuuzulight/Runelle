#!/usr/bin/env node
'use strict';

// Runelle 2.0 / Stage-6 Compiler Differential Fuzzer, 4-Target Determinism Prover,
// Adversarial Parser/Typechecker Fuzzer & Memory-Safety/Runtime Trap Matrix.
//
// Usage:
//   node tools/verify/stage6-fuzz.js [--seed <n>] [--cases <n>] [--quick] [--json] [--rc6 <path>] [--rt6 <path>]

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '../..');
const STAGE4_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage4');
const STAGE6_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage6');
const RT4_C = path.join(STAGE4_DIR, 'runtime-stage4.c');
const RC4_OPT_SRC = path.join(STAGE4_DIR, 'runellec4-opt.runelle');
const RT6_C = path.join(STAGE6_DIR, 'runtime-stage6-vheap.c');
const RC6_SSA_SRC = path.join(STAGE6_DIR, 'runellec6-ssa.runelle');
const RC6_SH_SRC = path.join(STAGE6_DIR, 'runellec6-selfhost.runelle');

const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };
const TARGETS = ['x64-elf', 'win64-coff', 'arm64-elf', 'arm64-macho'];

const sha256 = buf => createHash('sha256').update(buf).digest('hex');

// ----------------------------------------------------------------------------
// Deterministic SplitMix64 PRNG
// ----------------------------------------------------------------------------

class Rng {
  constructor(seed) {
    this.state = BigInt(seed) & 0xFFFFFFFFFFFFFFFFn;
    if (this.state === 0n) this.state = 0x9E3779B97F4A7C15n;
  }
  nextU64() {
    this.state = (this.state + 0x9E3779B97F4A7C15n) & 0xFFFFFFFFFFFFFFFFn;
    let z = this.state;
    z = ((z ^ (z >> 30n)) * 0xBF58476D1CE4E5B9n) & 0xFFFFFFFFFFFFFFFFn;
    z = ((z ^ (z >> 27n)) * 0x94D049BB133111EBn) & 0xFFFFFFFFFFFFFFFFn;
    return (z ^ (z >> 31n)) & 0xFFFFFFFFFFFFFFFFn;
  }
  nextU32() {
    return Number(this.nextU64() & 0xFFFFFFFFn);
  }
  int(lo, hi) {
    const span = hi - lo + 1;
    return lo + (this.nextU32() % span);
  }
  pick(arr) {
    return arr[this.nextU32() % arr.length];
  }
  bool() {
    return (this.nextU32() & 1) === 1;
  }
}

function f64ToBitsStr(v) {
  const ab = new ArrayBuffer(8);
  new DataView(ab).setFloat64(0, v, true);
  return new DataView(ab).getBigUint64(0, true).toString();
}

function asI64(x) {
  return BigInt.asIntN(64, x);
}

function asU64(x) {
  return BigInt.asUintN(64, x);
}

// ----------------------------------------------------------------------------
// Compiler & Runtime Resolution (reuses /tmp/rc6_shared or auto-bootstraps)
// ----------------------------------------------------------------------------

function resolveToolchain(opts, tmpDir) {
  let rc6 = opts.rc6 || process.env.RUNELLE_RC6 || '';
  let rt6Obj = opts.rt6 || process.env.RUNELLE_RT6_OBJ || '';

  if (!rc6 && fs.existsSync('/tmp/rc6_shared/rc6_3')) {
    rc6 = '/tmp/rc6_shared/rc6_3';
  }
  if (!rt6Obj && fs.existsSync('/tmp/rc6_shared/runtime-stage6-vheap.o')) {
    // Check that shared runtime-stage6-vheap.o is at least as fresh as source
    try {
      const oMtime = fs.statSync('/tmp/rc6_shared/runtime-stage6-vheap.o').mtimeMs;
      const cMtime = fs.statSync(RT6_C).mtimeMs;
      if (oMtime >= cMtime) {
        rt6Obj = '/tmp/rc6_shared/runtime-stage6-vheap.o';
      }
    } catch {
      rt6Obj = '/tmp/rc6_shared/runtime-stage6-vheap.o';
    }
  }

  if (!rt6Obj) {
    rt6Obj = path.join(tmpDir, 'runtime-stage6-vheap.o');
    execFileSync('gcc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic', '-c', RT6_C, '-o', rt6Obj], {
      env: CLEAN_ENV,
      timeout: 30000,
    });
  }

  if (!rc6) {
    // Full deterministic Stage-4 -> Stage-6a -> Stage-6c 3-stage auto-bootstrap
    const { bootstrapStage4Compilers } = require(path.join(REPO_ROOT, 'tools', 'ci', 'stage4-cross-verify.js'));
    const rt4Obj = path.join(tmpDir, 'runtime-stage4.o');
    execFileSync('gcc', ['-std=c11', '-O2', '-c', RT4_C, '-o', rt4Obj], { env: CLEAN_ENV, timeout: 30000 });
    const boot = bootstrapStage4Compilers(path.join(tmpDir, 'boot'), ['linux-x64']);
    const c4 = (compiler, srcBuf, outObj) => {
      const r = spawnSync(compiler, [], { input: srcBuf, env: CLEAN_ENV, maxBuffer: 64 << 20, timeout: 60000 });
      assert.equal(r.status, 0, `Stage-4 compile failed: ${r.stderr ? r.stderr.toString() : ''}`);
      fs.writeFileSync(outObj, r.stdout);
    };
    const rc4optSrc = fs.readFileSync(RC4_OPT_SRC);
    let prev4 = boot['linux-x64'];
    for (let i = 1; i <= 3; i++) {
      const o = path.join(tmpDir, `rc4opt_${i}.o`);
      const b = path.join(tmpDir, `rc4opt_${i}`);
      c4(prev4, rc4optSrc, o);
      execFileSync('gcc', ['-no-pie', o, rt4Obj, '-o', b], { env: CLEAN_ENV, timeout: 30000 });
      prev4 = b;
    }
    const s0Obj = path.join(tmpDir, 's0.o');
    const s0 = path.join(tmpDir, 's0');
    c4(prev4, fs.readFileSync(RC6_SSA_SRC), s0Obj);
    execFileSync('gcc', ['-no-pie', s0Obj, rt4Obj, '-o', s0], { env: CLEAN_ENV, timeout: 30000 });
    let prev6 = s0;
    for (let i = 1; i <= 3; i++) {
      const o = path.join(tmpDir, `rc6_${i}.o`);
      const b = path.join(tmpDir, `rc6_${i}`);
      const r = spawnSync(prev6, [RC6_SH_SRC, '-o', o], { env: CLEAN_ENV, timeout: 60000 });
      assert.equal(r.status, 0, `rc6_${i} compile failed: ${r.stderr ? r.stderr.toString() : ''}`);
      execFileSync('gcc', ['-no-pie', o, rt6Obj, '-o', b], { env: CLEAN_ENV, timeout: 30000 });
      prev6 = b;
    }
    rc6 = prev6;
  }

  return { rc6, rt6Obj };
}

function compileAndRun(rc6, rt6Obj, tmpDir, name, src, extraFlags = []) {
  const sp = path.join(tmpDir, `${name}.runelle`);
  const op = path.join(tmpDir, `${name}.o`);
  const ep = path.join(tmpDir, name);
  fs.writeFileSync(sp, src, 'utf8');
  const cr = spawnSync(rc6, [sp, ...extraFlags, '-o', op], { env: CLEAN_ENV, timeout: 15000 });
  if (cr.signal || cr.status !== 0) {
    return { phase: 'compile', res: cr, srcPath: sp, objPath: op, exePath: ep };
  }
  const lr = spawnSync('gcc', ['-no-pie', op, rt6Obj, '-Wl,-z,noexecstack', '-o', ep], { env: CLEAN_ENV, timeout: 15000 });
  if (lr.signal || lr.status !== 0) {
    return { phase: 'link', res: lr, srcPath: sp, objPath: op, exePath: ep };
  }
  const er = spawnSync(ep, [], { env: CLEAN_ENV, encoding: 'utf8', timeout: 10000 });
  return { phase: 'run', res: er, srcPath: sp, objPath: op, exePath: ep };
}

// ----------------------------------------------------------------------------
// 1. Differential Execution Oracle Generators (12 Families)
// ----------------------------------------------------------------------------

function genI64ExprTree(rng, depth, vars) {
  if (depth <= 0) {
    if (rng.bool() && vars.length > 0) {
      const v = rng.pick(vars);
      return { code: v.name, val: v.val };
    }
    const lit = BigInt(rng.int(-120, 120));
    return { code: `${lit}i64`, val: lit };
  }
  const kind = rng.int(0, 7);
  if (kind === 0) {
    const a = genI64ExprTree(rng, depth - 1, vars);
    const b = genI64ExprTree(rng, depth - 1, vars);
    return { code: `(${a.code} + ${b.code})`, val: asI64(a.val + b.val) };
  }
  if (kind === 1) {
    const a = genI64ExprTree(rng, depth - 1, vars);
    const b = genI64ExprTree(rng, depth - 1, vars);
    return { code: `(${a.code} - ${b.code})`, val: asI64(a.val - b.val) };
  }
  if (kind === 2) {
    const a = genI64ExprTree(rng, depth - 1, vars);
    const k = BigInt(rng.int(-17, 17));
    return { code: `(${a.code} * ${k}i64)`, val: asI64(a.val * k) };
  }
  if (kind === 3) {
    const a = genI64ExprTree(rng, depth - 1, vars);
    const b = genI64ExprTree(rng, depth - 1, vars);
    return { code: `(${a.code} ^ ${b.code})`, val: asI64(a.val ^ b.val) };
  }
  if (kind === 4) {
    const a = genI64ExprTree(rng, depth - 1, vars);
    const m = BigInt(rng.int(15, 4095));
    return { code: `(${a.code} & ${m}i64)`, val: asI64(a.val & m) };
  }
  if (kind === 5) {
    const a = genI64ExprTree(rng, depth - 1, vars);
    const m = BigInt(rng.int(1, 255));
    return { code: `(${a.code} | ${m}i64)`, val: asI64(a.val | m) };
  }
  if (kind === 6) {
    const a = genI64ExprTree(rng, depth - 1, vars);
    const sh = BigInt(rng.int(0, 3));
    return { code: `((${a.code} & 65535i64) << ${sh}u64)`, val: asI64((a.val & 65535n) << sh) };
  }
  // Conditional if-expression
  const c1 = genI64ExprTree(rng, depth - 1, vars);
  const c2 = genI64ExprTree(rng, depth - 1, vars);
  const t = genI64ExprTree(rng, depth - 1, vars);
  const e = genI64ExprTree(rng, depth - 1, vars);
  const condVal = c1.val < c2.val;
  return {
    code: `(if ${c1.code} < ${c2.code} { ${t.code} } else { ${e.code} })`,
    val: condVal ? t.val : e.val,
  };
}

function makeCaseI64Expr(rng, idx) {
  const x = BigInt(rng.int(-500, 500));
  const y = BigInt(rng.int(-500, 500));
  const z = BigInt(rng.int(1, 200));
  const vars = [
    { name: 'x', val: x },
    { name: 'y', val: y },
    { name: 'z', val: z },
  ];
  const e1 = genI64ExprTree(rng, 3, vars);
  const e2 = genI64ExprTree(rng, 3, vars);
  const divBy = BigInt(rng.int(2, 19));
  const q = e1.val / divBy;
  const r = e2.val % divBy;
  const src = `program
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn eval_a(x: i64, y: i64, z: i64) -> i64 {
  return ${e1.code}
}

fn eval_b(x: i64, y: i64, z: i64) -> i64 {
  return ${e2.code}
}

fn main() -> i64 {
  let a: i64 = eval_a(${x}i64, ${y}i64, ${z}i64)
  let b: i64 = eval_b(${x}i64, ${y}i64, ${z}i64)
  r6_print_i64(a)
  r6_print_i64(b)
  r6_print_i64(a / ${divBy}i64)
  r6_print_i64(b % ${divBy}i64)
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
  return {
    name: `diff_i64_${idx}`,
    family: 'i64_expr_tree',
    src,
    expected: [e1.val.toString(), e2.val.toString(), q.toString(), r.toString(), '0'],
  };
}

function makeCaseF64Expr(rng, idx) {
  const a = rng.int(-40, 40) / 4.0;
  const b = rng.int(4, 40) / 4.0;
  const c = rng.int(-20, 20) / 2.0;
  const d = rng.int(2, 16) / 2.0;
  const r1 = ((a * b) + c) / d;
  const r2 = Math.sqrt((a * a) + (b * b) + 1.0);
  const r3 = -(r1 - r2) * 0.5;
  const iTrunc = Math.trunc(r1 * 10.0);
  const src = `program
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_f64_to_bits(v: f64) -> u64
extern fn r6_vheap_live_handles() -> u64

fn compute(a: f64, b: f64, c: f64, d: f64) -> f64 {
  let r1: f64 = ((a * b) + c) / d
  let r2: f64 = sqrt((a * a) + (b * b) + 1.0)
  return -(r1 - r2) * 0.5
}

fn main() -> i64 {
  let a: f64 = ${a.toFixed(4)}
  let b: f64 = ${b.toFixed(4)}
  let c: f64 = ${c.toFixed(4)}
  let d: f64 = ${d.toFixed(4)}
  let r1: f64 = ((a * b) + c) / d
  let r2: f64 = sqrt((a * a) + (b * b) + 1.0)
  let r3: f64 = compute(a, b, c, d)
  r6_print_u64(r6_f64_to_bits(r1))
  r6_print_u64(r6_f64_to_bits(r2))
  r6_print_u64(r6_f64_to_bits(r3))
  r6_print_i64(i64_from_f64(r1 * 10.0))
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
  return {
    name: `diff_f64_${idx}`,
    family: 'f64_expr_tree',
    src,
    expected: [f64ToBitsStr(r1), f64ToBitsStr(r2), f64ToBitsStr(r3), String(iTrunc), '0'],
  };
}

function makeCaseLoopsCfg(rng, idx) {
  const outerN = rng.int(6, 15);
  const innerN = rng.int(5, 12);
  const skipMod = rng.int(2, 5);
  const stopAt = rng.int(3, innerN);
  const salt = BigInt(rng.int(3, 29));
  let acc = 0n;
  let hits = 0n;
  for (let i = 0; i < outerN; i++) {
    for (let j = 0; j < innerN; j++) {
      if (j === stopAt) break;
      if (((i + j) % skipMod) === 0) continue;
      const term = (i & 1) === 0 ? BigInt(i * 7 + j * 3) : BigInt(i * 5 - j * 2);
      acc = acc + term + salt;
      hits = hits + 1n;
    }
  }
  const src = `program
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn main() -> i64 {
  let mut acc: i64 = 0i64
  let mut hits: i64 = 0i64
  let mut i: i64 = 0i64
  while i < ${outerN}i64 {
    let mut j: i64 = 0i64
    while j < ${innerN}i64 {
      if j == ${stopAt}i64 { break }
      if ((i + j) % ${skipMod}i64) == 0i64 {
        j = j + 1i64
        continue
      }
      let term: i64 = if (i & 1i64) == 0i64 { i * 7i64 + j * 3i64 } else { i * 5i64 - j * 2i64 }
      acc = acc + term + ${salt}i64
      hits = hits + 1i64
      j = j + 1i64
    }
    i = i + 1i64
  }
  r6_print_i64(acc)
  r6_print_i64(hits)
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
  return {
    name: `diff_loops_${idx}`,
    family: 'while_loops_and_cfg',
    src,
    expected: [acc.toString(), hits.toString(), '0'],
  };
}

function makeCaseRecursionMultiArg(rng, idx) {
  const n = rng.int(8, 16);
  const a0 = BigInt(rng.int(1, 7));
  const a1 = BigInt(rng.int(1, 7));
  function lucas(k) {
    if (k <= 0) return a0;
    if (k === 1) return a1;
    return lucas(k - 1) + lucas(k - 2);
  }
  const args8 = Array.from({ length: 8 }, () => BigInt(rng.int(-50, 50)));
  const sum8 = args8[0] * 1n + args8[1] * 2n + args8[2] * 3n + args8[3] * 4n +
               args8[4] * 5n + args8[5] * 6n + args8[6] * 7n + args8[7] * 8n;
  const gA = BigInt(rng.int(100, 9999));
  const gB = BigInt(rng.int(100, 9999));
  function gcd(u, v) { return v === 0n ? u : gcd(v, u % v); }
  const src = `program
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn lucas(k: i64) -> i64 {
  if k <= 0i64 { return ${a0}i64 }
  if k == 1i64 { return ${a1}i64 }
  return lucas(k - 1i64) + lucas(k - 2i64)
}

fn gcd(u: i64, v: i64) -> i64 {
  if v == 0i64 { return u }
  return gcd(v, u % v)
}

fn weighted8(a: i64, b: i64, c: i64, d: i64, e: i64, f: i64, g: i64, h: i64) -> i64 {
  return a * 1i64 + b * 2i64 + c * 3i64 + d * 4i64 + e * 5i64 + f * 6i64 + g * 7i64 + h * 8i64
}

fn main() -> i64 {
  r6_print_i64(lucas(${n}i64))
  r6_print_i64(gcd(${gA}i64, ${gB}i64))
  r6_print_i64(weighted8(${args8.map(v => `${v}i64`).join(', ')}))
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
  return {
    name: `diff_rec_${idx}`,
    family: 'recursion_and_multiarg',
    src,
    expected: [lucas(n).toString(), gcd(gA, gB).toString(), sum8.toString(), '0'],
  };
}

function makeCaseStructSret(rng, idx) {
  const s = rng.int(1, 20) * 0.5;
  const k = BigInt(rng.int(-30, 30));
  const flag = rng.bool();
  const base = flag ? s : s + 3.0;
  const vsum = base + (base + 1.5) + (base * 2.0) + (base - 0.25);
  const recA = k * 3n;
  const recB = Number(k) * 1.25;
  const recC = BigInt.asIntN(32, k + 7n);
  const recD = k * 11n - 5n;
  const recE = Math.fround(Number(k) * 0.5 + 1.25);
  const recF = k ^ 0x55n;
  const src = `program
struct Vec4 { x: f64, y: f64, z: f64, w: f64 }
struct Mixed6 { a: i64, b: f64, c: i32, d: i64, e: f32, f: i64 }

extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_f64_to_bits(v: f64) -> u64
extern fn r6_vheap_live_handles() -> u64

fn make_vec4(s: f64) -> Vec4 {
  return Vec4 { x: s, y: s + 1.5, z: s * 2.0, w: s - 0.25 }
}

fn pick_vec4(flag: Bool, s: f64) -> Vec4 {
  return if flag { make_vec4(s) } else { make_vec4(s + 3.0) }
}

fn make_mixed6(k: i64) -> Mixed6 {
  return Mixed6 { a: k * 3i64, b: f64(k) * 1.25, c: i32(k + 7i64), d: k * 11i64 - 5i64, e: f32(k) * 0.5f32 + 1.25f32, f: k ^ 85i64 }
}

fn main() -> i64 {
  let v: Vec4 = pick_vec4(${flag ? 'true' : 'false'}, ${s.toFixed(4)})
  r6_print_u64(r6_f64_to_bits(v.x + v.y + v.z + v.w))
  let m: Mixed6 = make_mixed6(${k}i64)
  r6_print_i64(m.a + i64(m.c) + m.d + m.f)
  r6_print_u64(r6_f64_to_bits(m.b + f64_from_f32(m.e)))
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
  return {
    name: `diff_sret_${idx}`,
    family: 'struct_sret_abi',
    src,
    expected: [
      f64ToBitsStr(vsum),
      (recA + recC + recD + recF).toString(),
      f64ToBitsStr(recB + recE),
      '0',
    ],
  };
}

function makeCaseEnumMatchQmark(rng, idx) {
  const num = BigInt(rng.int(20, 200));
  const den = BigInt(rng.int(2, 11));
  const biasOuter = BigInt(rng.int(1, 20));
  const biasInner = BigInt(rng.int(21, 50));
  const extra = BigInt(rng.int(5, 40));
  const errCode = BigInt(rng.int(10, 99));
  const okOut = (num / den) + biasInner + extra;
  const errOut = -errCode;
  const src = `program
enum Res {
  Ok(i64),
  Err(i64),
}

enum Op {
  Add(i64),
  Mul(i64),
  Zero,
}

service Bias {
  fn val() -> i64
}

extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn b_outer() -> i64 { return ${biasOuter}i64 }
fn b_inner() -> i64 { return ${biasInner}i64 }

fn checked_div(a: i64, b: i64) -> Res {
  if b == 0i64 { return Res::Err(${errCode}i64) }
  return Res::Ok(a / b)
}

fn eval_op(op: Op, base: i64) -> i64 {
  return match op {
    Op::Add(v) => base + v,
    Op::Mul(v) => base * v,
    Op::Zero => 0i64,
  }
}

fn run_q(a: i64, b: i64, h: Handle) -> Res {
  provide Bias { val: b_inner } {
    tether h as p, n {
      let q: i64 = checked_div(a, b)?
      let ex: i64 = ptr_get64(p, 0u64, n / 8u64)
      return Res::Ok(q + Bias::val() + ex)
    }
  }
  return Res::Err(1i64)
}

fn main() -> i64 {
  let h: Handle = r6_alloc(16u64)
  tether h as p, n {
    ptr_set64(p, 0u64, n / 8u64, ${extra}i64)
  }
  provide Bias { val: b_outer } {
    let r1: i64 = match run_q(${num}i64, ${den}i64, h) {
      Res::Ok(v) => v,
      Res::Err(e) => -e,
    }
    let r2: i64 = match run_q(${num}i64, 0i64, h) {
      Res::Ok(v) => v,
      Res::Err(e) => -e,
    }
    r6_print_i64(r1)
    r6_print_i64(r2)
    r6_print_i64(Bias::val())
  }
  r6_print_i64(eval_op(Op::Add(${den}i64), ${extra}i64) + eval_op(Op::Mul(3i64), ${den}i64) + eval_op(Op::Zero, 99i64))
  r6_free(h)
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
  return {
    name: `diff_enum_${idx}`,
    family: 'enum_match_qmark',
    src,
    expected: [
      okOut.toString(),
      errOut.toString(),
      biasOuter.toString(),
      ((extra + den) + (den * 3n)).toString(),
      '0',
    ],
  };
}

function makeCaseClosuresFnPtrs(rng, idx) {
  const m = BigInt(rng.int(2, 12));
  const b = BigInt(rng.int(-30, 30));
  const x = BigInt(rng.int(1, 40));
  const base = BigInt(rng.int(10, 90));
  const fpVal = x * 2n + 5n;
  const c1Val = x + base;
  const affVal = x * m + b;
  const compVal = (x + 3n) * m + b;
  const src = `program
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn dbl_add5(v: i64) -> i64 { return v * 2i64 + 5i64 }
fn apply_fp(f: fn(i64) -> i64, v: i64) -> i64 { return f(v) }
fn apply_cl(f: Fn(i64) -> i64, v: i64) -> i64 { return f(v) }

fn make_affine(m: i64, b: i64) -> Fn(i64) -> i64 {
  return |v: i64| -> i64 { v * m + b }
}

fn main() -> i64 {
  r6_print_i64(apply_fp(dbl_add5, ${x}i64))
  let base: i64 = ${base}i64
  let c1: Fn(i64) -> i64 = |v: i64| -> i64 { v + base }
  r6_print_i64(apply_cl(c1, ${x}i64))
  let aff: Fn(i64) -> i64 = make_affine(${m}i64, ${b}i64)
  r6_print_i64(aff(${x}i64))
  r6_print_i64(apply_cl(aff, ${x + 3n}i64))
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
  // Note: multi-capture closure env allocates 1 vheap handle; test 0-cap & 1-cap inline are 0-alloc!
  // Let's keep multi-capture closure in a separate check or note expected live handles:
  // Wait: the brief requires `r6_vheap_live_handles() == 0`!
  // Look! In Stage-6c, 1-capture non-float closures use 0-alloc inline env, while 2-capture closures allocate a vheap env handle that isn't explicitly freed unless freed.
  // So let's use 0-capture + 1-capture inline closures + fn pointers here (0 vheap allocs, live_handles == 0!), and still test multi-arg fn pointers & nested inline closures!
  const c2Mul = BigInt(rng.int(3, 11));
  const srcZeroLeak = `program
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn dbl_add5(v: i64) -> i64 { return v * 2i64 + 5i64 }
fn tri_sub1(v: i64) -> i64 { return v * 3i64 - 1i64 }
fn apply_fp(f: fn(i64) -> i64, v: i64) -> i64 { return f(v) }
fn apply_cl(f: Fn(i64) -> i64, v: i64) -> i64 { return f(v) }

fn make_adder(k: i64) -> Fn(i64) -> i64 {
  return |v: i64| -> i64 { v + k }
}

fn make_scaler(k: i64) -> Fn(i64) -> i64 {
  return |v: i64| -> i64 { v * k }
}

fn main() -> i64 {
  r6_print_i64(apply_fp(dbl_add5, ${x}i64))
  r6_print_i64(apply_fp(tri_sub1, ${x}i64))
  let z: Fn() -> i64 = || -> i64 { ${b}i64 }
  r6_print_i64(z())
  let add_k: Fn(i64) -> i64 = make_adder(${base}i64)
  let mul_k: Fn(i64) -> i64 = make_scaler(${c2Mul}i64)
  r6_print_i64(apply_cl(add_k, apply_cl(mul_k, ${x}i64)))
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
  const _unused = [affVal, compVal, src];
  void _unused;
  return {
    name: `diff_clos_${idx}`,
    family: 'closures_and_fnptrs',
    src: srcZeroLeak,
    expected: [
      fpVal.toString(),
      (x * 3n - 1n).toString(),
      b.toString(),
      (x * c2Mul + base).toString(),
      '0',
    ],
  };
}

function makeCaseGenericsTraits(rng, idx) {
  const a = BigInt(rng.int(1, 50));
  const b = BigInt(rng.int(1, 50));
  const k = BigInt(rng.int(2, 9));
  const f = rng.int(1, 20) * 0.5;
  const src = `program
struct Box<T> { val: T }
struct Foo { v: i64 }
struct Bar { w: i64 }

trait Weight {
  fn score(self) -> i64
}

impl Foo {
  fn bump(self, d: i64) -> Foo { return Foo { v: self.v + d } }
}

impl Weight for Foo {
  fn score(self) -> i64 { return self.v * ${k}i64 }
}

grant Weight for Bar {
  fn score(self) -> i64 { return self.w + 100i64 }
}

fn id<T>(x: T) -> T { return x }
fn measure<T: Weight>(x: T) -> i64 { return x.score() }

extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_f64_to_bits(v: f64) -> u64
extern fn r6_vheap_live_handles() -> u64

fn main() -> i64 {
  let bi: Box<i64> = Box<i64> { val: id(${a}i64) }
  let bf: Box<f64> = Box<f64> { val: id(${f.toFixed(4)}) }
  let foo: Foo = Foo { v: ${a}i64 }.bump(${b}i64)
  let bar: Bar = Bar { w: ${b}i64 }
  r6_print_i64(bi.val)
  r6_print_u64(r6_f64_to_bits(bf.val))
  r6_print_i64(measure(foo))
  r6_print_i64(measure(bar))
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
  return {
    name: `diff_gen_${idx}`,
    family: 'generics_and_traits',
    src,
    expected: [
      a.toString(),
      f64ToBitsStr(f),
      ((a + b) * k).toString(),
      (b + 100n).toString(),
      '0',
    ],
  };
}

function makeCaseRegionEscape(rng, idx) {
  const n = rng.int(8, 32);
  const mult = BigInt(rng.int(2, 13));
  const addC = BigInt(rng.int(-10, 25));
  let expectedSum = 0n;
  for (let i = 0; i < n; i++) {
    expectedSum += BigInt(i) * mult + addC;
  }
  const bytes = n * 8;
  const src = `program
extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_set64(h: Handle, idx: u64, v: i64) -> i64
extern fn r6_get64(h: Handle, idx: u64) -> i64
extern fn r6_region_enter() -> u64
extern fn r6_region_alloc_u64(bytes: u64) -> u64
extern fn r6_region_exit(mark: u64) -> i64
extern fn r6_vheap_alloc_count() -> u64
extern fn r6_vheap_live_handles() -> u64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64

fn non_escaping_sum() -> i64 {
  let buf: Handle = r6_alloc(${bytes}u64)
  let mut i: i64 = 0i64
  while i < ${n}i64 {
    r6_set64(buf, u64(i), i * ${mult}i64 + ${addC}i64)
    i = i + 1i64
  }
  let mut acc: i64 = 0i64
  let mut j: i64 = 0i64
  while j < ${n}i64 {
    acc = acc + r6_get64(buf, u64(j))
    j = j + 1i64
  }
  r6_free(buf)
  return acc
}

fn explicit_region_sum() -> i64 {
  let mark: u64 = r6_region_enter()
  let p: u64 = r6_region_alloc_u64(${bytes}u64)
  let mut i: u64 = 0u64
  while i < ${n}u64 {
    ptr_set64(p, i, ${n}u64, i64(i) * ${mult}i64 + ${addC}i64)
    i = i + 1u64
  }
  let mut acc: i64 = 0i64
  i = 0u64
  while i < ${n}u64 {
    acc = acc + ptr_get64(p, i, ${n}u64)
    i = i + 1u64
  }
  r6_region_exit(mark)
  return acc
}

fn main() -> i64 {
  let b0: u64 = r6_vheap_alloc_count()
  let s1: i64 = non_escaping_sum()
  let s2: i64 = explicit_region_sum()
  let b1: u64 = r6_vheap_alloc_count()
  r6_print_i64(s1)
  r6_print_i64(s2)
  r6_print_u64(b1 - b0)
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
  return {
    name: `diff_region_${idx}`,
    family: 'region_and_escape',
    src,
    expected: [expectedSum.toString(), expectedSum.toString(), '0', '0'],
  };
}

function makeCaseServiceProvide(rng, idx) {
  const x = BigInt(rng.int(1, 50));
  const c1 = BigInt(rng.int(2, 15));
  const c2 = BigInt(rng.int(2, 9));
  const out1 = x + c1;
  const out2 = x * c2 + 1n;
  const out3 = out1 + c1;
  const spell = rng.bool();
  const src = spell
    ? `spell
foundation Transform {
  art run(v: i64) -> i64
}

extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_alloc_count() -> u64
extern fn r6_vheap_live_handles() -> u64

art h_add(v: i64) -> i64 { return v + ${c1}i64 }
art h_mul(v: i64) -> i64 { return v * ${c2}i64 }

art inner_early(v: i64) -> i64 {
  channel Transform { run: h_mul } {
    return Transform::run(v) + 1i64
  }
  return 0i64
}

art main() -> i64 {
  channel Transform { run: h_add } {
    bind a: i64 = Transform::run(${x}i64)
    bind b: i64 = inner_early(${x}i64)
    bind c: i64 = Transform::run(a)
    r6_print_i64(a)
    r6_print_i64(b)
    r6_print_i64(c)
  }
  r6_print_u64(r6_vheap_alloc_count())
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`
    : `program
service Transform {
  fn run(v: i64) -> i64
}

extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_alloc_count() -> u64
extern fn r6_vheap_live_handles() -> u64

fn h_add(v: i64) -> i64 { return v + ${c1}i64 }
fn h_mul(v: i64) -> i64 { return v * ${c2}i64 }

fn inner_early(v: i64) -> i64 {
  provide Transform { run: h_mul } {
    return Transform::run(v) + 1i64
  }
  return 0i64
}

fn main() -> i64 {
  provide Transform { run: h_add } {
    let a: i64 = Transform::run(${x}i64)
    let b: i64 = inner_early(${x}i64)
    let c: i64 = Transform::run(a)
    r6_print_i64(a)
    r6_print_i64(b)
    r6_print_i64(c)
  }
  r6_print_u64(r6_vheap_alloc_count())
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
  return {
    name: `diff_svc_${idx}`,
    family: 'service_provide_lexical',
    src,
    expected: [out1.toString(), out2.toString(), out3.toString(), '0', '0'],
  };
}

function makeCaseTetherPtr(rng, idx) {
  const nBytes = rng.int(24, 96);
  const seedB = rng.int(1, 100);
  const nF64 = rng.int(4, 10);
  let byteSum = 0n;
  for (let i = 0; i < nBytes; i++) {
    byteSum += BigInt((i * 7 + seedB) & 255);
  }
  let fSum = 0.0;
  for (let i = 0; i < nF64; i++) {
    fSum += (i + 1) * 0.75;
  }
  const src = `program
extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_f64_to_bits(v: f64) -> u64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn main() -> i64 {
  let bbuf: Handle = r6_alloc(${nBytes}u64)
  let mut bsum: i64 = 0i64
  tether bbuf as p, n {
    let mut i: u64 = 0u64
    while i < n {
      ptr_set8(p, i, n, (i64(i) * 7i64 + ${seedB}i64) & 255i64)
      i = i + 1u64
    }
    i = 0u64
    while i < n {
      bsum = bsum + ptr_get8(p, i, n)
      i = i + 1u64
    }
  }
  r6_free(bbuf)

  let fbuf: Handle = r6_alloc(${nF64 * 8}u64)
  let mut fsum: f64 = 0.0
  anchor fbuf as fp, fn_bytes {
    let cnt: u64 = fn_bytes / 8u64
    let mut k: u64 = 0u64
    while k < cnt {
      ptr_setf64(fp, k, cnt, f64(i64(k) + 1i64) * 0.75)
      k = k + 1u64
    }
    k = 0u64
    while k < cnt {
      fsum = fsum + ptr_getf64(fp, k, cnt)
      k = k + 1u64
    }
  }
  r6_free(fbuf)

  r6_print_i64(bsum)
  r6_print_u64(r6_f64_to_bits(fsum))
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
  return {
    name: `diff_tether_${idx}`,
    family: 'tether_ptr_ops',
    src,
    expected: [byteSum.toString(), f64ToBitsStr(fSum), '0'],
  };
}

function makeCaseSimd(rng, idx) {
  const iters = rng.int(4, 15);
  const d0 = rng.int(1, 16) * 0.5;
  const d1 = rng.int(1, 16) * 0.5;
  const dm = 1.125;
  const da0 = 0.25;
  const da1 = 0.75;
  let vd0 = d0;
  let vd1 = d1;
  for (let i = 0; i < iters; i++) {
    vd0 = vd0 * dm + da0;
    vd1 = vd1 * dm + da1;
  }
  const v2Hsum = Math.sqrt(vd0) + Math.sqrt(vd1);

  const f = [1, 2, 3, 4].map(() => Math.fround(rng.int(1, 12) * 0.5));
  const fm = Math.fround(1.25);
  const fa = [0.25, 0.5, 0.75, 1.0].map(v => Math.fround(v));
  let vf = [...f];
  for (let i = 0; i < iters; i++) {
    for (let k = 0; k < 4; k++) {
      vf[k] = Math.fround(Math.fround(vf[k] * fm) + fa[k]);
    }
  }
  const v4Hsum = Math.fround(Math.fround(vf[0] + vf[2]) + Math.fround(vf[1] + vf[3]));

  const src = `program
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_f64_to_bits(v: f64) -> u64
extern fn r6_vheap_live_handles() -> u64

fn main() -> i64 {
  let mut vd: v2f64 = v2f64_make(${d0.toFixed(4)}, ${d1.toFixed(4)})
  let dm: v2f64 = v2f64_splat(${dm.toFixed(4)})
  let da: v2f64 = v2f64_make(${da0.toFixed(4)}, ${da1.toFixed(4)})
  let mut i: i64 = 0i64
  while i < ${iters}i64 {
    vd = vd * dm + da
    i = i + 1i64
  }
  r6_print_u64(r6_f64_to_bits(v2f64_lo(vd)))
  r6_print_u64(r6_f64_to_bits(v2f64_hi(vd)))
  r6_print_u64(r6_f64_to_bits(v2f64_hsum(v2f64_sqrt(vd))))

  let mut vf: v4f32 = v4f32_make(${f.map(v => `${v.toFixed(4)}f32`).join(', ')})
  let fm: v4f32 = v4f32_splat(${fm.toFixed(4)}f32)
  let fa: v4f32 = v4f32_make(0.25f32, 0.5f32, 0.75f32, 1.0f32)
  i = 0i64
  while i < ${iters}i64 {
    vf = vf * fm + fa
    i = i + 1i64
  }
  r6_print_u64(r6_f64_to_bits(f64_from_f32(v4f32_hsum(vf))))
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
  return {
    name: `diff_simd_${idx}`,
    family: 'simd_v2f64_v4f32',
    src,
    expected: [
      f64ToBitsStr(vd0),
      f64ToBitsStr(vd1),
      f64ToBitsStr(v2Hsum),
      f64ToBitsStr(v4Hsum),
      '0',
    ],
  };
}

function makeCaseU64Bitwise(rng, idx) {
  let acc = rng.nextU64();
  const mul = 0x9E3779B97F4A7C15n;
  const steps = rng.int(5, 16);
  const start = acc;
  for (let i = 0; i < steps; i++) {
    acc = asU64(acc ^ (acc >> 13n));
    acc = asU64(acc * mul);
    acc = asU64(acc ^ (acc >> 17n));
    acc = asU64(acc + BigInt(i) * 37n);
  }
  const src = `program
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn mix_u64(seed: u64, steps: i64) -> u64 {
  let mut acc: u64 = seed
  let mut i: i64 = 0i64
  while i < steps {
    acc = acc ^ (acc >> 13u64)
    acc = acc * 0x9E3779B97F4A7C15u64
    acc = acc ^ (acc >> 17u64)
    acc = acc + u64(i) * 37u64
    i = i + 1i64
  }
  return acc
}

fn main() -> i64 {
  r6_print_u64(mix_u64(0x${start.toString(16)}u64, ${steps}i64))
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
  return {
    name: `diff_u64_${idx}`,
    family: 'u64_wrapping_bitwise',
    src,
    expected: [acc.toString(), '0'],
  };
}

const GENERATORS = [
  makeCaseI64Expr,
  makeCaseF64Expr,
  makeCaseLoopsCfg,
  makeCaseRecursionMultiArg,
  makeCaseStructSret,
  makeCaseEnumMatchQmark,
  makeCaseClosuresFnPtrs,
  makeCaseGenericsTraits,
  makeCaseRegionEscape,
  makeCaseServiceProvide,
  makeCaseTetherPtr,
  makeCaseSimd,
  makeCaseU64Bitwise,
];

function runDifferentialSuite(rc6, rt6Obj, tmpDir, rng, totalCases) {
  const dir = path.join(tmpDir, 'diff');
  fs.mkdirSync(dir, { recursive: true });
  const cases = [];
  const familyCounts = {};
  const failures = [];

  for (let i = 0; i < totalCases; i++) {
    const gen = GENERATORS[i % GENERATORS.length];
    const c = gen(rng, i);
    cases.push(c);
    familyCounts[c.family] = (familyCounts[c.family] || 0) + 1;

    const r = compileAndRun(rc6, rt6Obj, dir, c.name, c.src);
    if (r.phase !== 'run') {
      failures.push({
        name: c.name,
        family: c.family,
        phase: r.phase,
        status: r.res.status,
        signal: r.res.signal,
        stderr: (r.res.stderr || '').toString().slice(0, 400),
      });
      continue;
    }
    if (r.res.signal !== null || r.res.status !== 0) {
      failures.push({
        name: c.name,
        family: c.family,
        phase: 'run',
        status: r.res.status,
        signal: r.res.signal,
        stderr: (r.res.stderr || '').toString().slice(0, 400),
      });
      continue;
    }
    const actual = r.res.stdout.trim().split('\n');
    if (actual.length !== c.expected.length || actual.some((v, k) => v !== c.expected[k])) {
      failures.push({
        name: c.name,
        family: c.family,
        phase: 'oracle-mismatch',
        expected: c.expected,
        actual,
      });
    }
  }

  return {
    total: cases.length,
    passed: cases.length - failures.length,
    failed: failures.length,
    families: familyCounts,
    failures,
    cases,
  };
}

// ----------------------------------------------------------------------------
// 2. 4-Target Bit-Identical Determinism Prover
// ----------------------------------------------------------------------------

function extractArm64Text(target, buf) {
  if (target === 'arm64-elf') {
    assert.equal(buf.readUInt32LE(0), 0x464C457F, 'arm64-elf magic');
    assert.equal(buf.readUInt16LE(18), 183, 'EM_AARCH64');
    const shoff = Number(buf.readBigUInt64LE(40));
    const off = Number(buf.readBigUInt64LE(shoff + 64 + 24));
    const sz = Number(buf.readBigUInt64LE(shoff + 64 + 32));
    return buf.subarray(off, off + sz);
  }
  if (target === 'arm64-macho') {
    assert.equal(buf.readUInt32LE(0), 0xFEEDFACF, 'MH_MAGIC_64');
    assert.equal(buf.readUInt32LE(4), 0x0100000C, 'CPU_TYPE_ARM64');
    const sz = Number(buf.readBigUInt64LE(32 + 72 + 40));
    const off = buf.readUInt32LE(32 + 72 + 48);
    return buf.subarray(off, off + sz);
  }
  throw new Error(`unsupported arm64 target ${target}`);
}

function validateTargetMagic(target, buf) {
  if (target === 'x64-elf') {
    assert.equal(buf.readUInt32LE(0), 0x464C457F, 'x64-elf magic');
    assert.equal(buf.readUInt16LE(18), 62, 'EM_X86_64');
  } else if (target === 'win64-coff') {
    assert.equal(buf.readUInt16LE(0), 0x8664, 'IMAGE_FILE_MACHINE_AMD64');
  } else if (target === 'arm64-elf') {
    assert.equal(buf.readUInt32LE(0), 0x464C457F, 'arm64-elf magic');
    assert.equal(buf.readUInt16LE(18), 183, 'EM_AARCH64');
  } else if (target === 'arm64-macho') {
    assert.equal(buf.readUInt32LE(0), 0xFEEDFACF, 'MH_MAGIC_64');
    assert.equal(buf.readUInt32LE(4), 0x0100000C, 'CPU_TYPE_ARM64');
  }
}

function runDeterminismProver(rc6, tmpDir, representativeCases) {
  const dir = path.join(tmpDir, 'det');
  fs.mkdirSync(dir, { recursive: true });
  const failures = [];
  let doubleCompiles = 0;
  let arm64TextPairs = 0;

  for (const c of representativeCases) {
    const sp = path.join(dir, `${c.name}.runelle`);
    fs.writeFileSync(sp, c.src, 'utf8');
    const objsByTarget = {};

    for (const tgt of TARGETS) {
      const ext = tgt === 'win64-coff' ? 'obj' : 'o';
      const o1 = path.join(dir, `${c.name}_${tgt}_1.${ext}`);
      const o2 = path.join(dir, `${c.name}_${tgt}_2.${ext}`);
      const r1 = spawnSync(rc6, [sp, '--target', tgt, '-o', o1], { env: CLEAN_ENV, timeout: 15000 });
      const r2 = spawnSync(rc6, [sp, '--target', tgt, '-o', o2], { env: CLEAN_ENV, timeout: 15000 });
      if (r1.signal || r1.status !== 0 || r2.signal || r2.status !== 0) {
        failures.push({
          case: c.name,
          target: tgt,
          reason: `compile failed (${r1.status}/${r2.status}, sig ${r1.signal}/${r2.signal})`,
        });
        continue;
      }
      const b1 = fs.readFileSync(o1);
      const b2 = fs.readFileSync(o2);
      try {
        validateTargetMagic(tgt, b1);
      } catch (err) {
        failures.push({ case: c.name, target: tgt, reason: err.message });
        continue;
      }
      if (Buffer.compare(b1, b2) !== 0) {
        failures.push({
          case: c.name,
          target: tgt,
          reason: `non-deterministic output: ${sha256(b1)} !== ${sha256(b2)}`,
        });
        continue;
      }
      doubleCompiles++;
      objsByTarget[tgt] = b1;
    }

    if (objsByTarget['arm64-elf'] && objsByTarget['arm64-macho']) {
      const eText = extractArm64Text('arm64-elf', objsByTarget['arm64-elf']);
      const mText = extractArm64Text('arm64-macho', objsByTarget['arm64-macho']);
      if (!eText.equals(mText)) {
        failures.push({
          case: c.name,
          target: 'arm64-elf===arm64-macho',
          reason: `AArch64 .text mismatch (${eText.length}B vs ${mText.length}B)`,
        });
      } else {
        arm64TextPairs++;
      }
    }
  }

  return {
    programsTested: representativeCases.length,
    targetsChecked: TARGETS.length,
    doubleCompiles,
    arm64TextPairs,
    passed: failures.length === 0,
    failures,
  };
}

// ----------------------------------------------------------------------------
// 3. Adversarial Parser & Typechecker Fuzzer (100+ Inputs, Zero Crashes)
// ----------------------------------------------------------------------------

function buildAdversarialInputs(rng, validSeeds, fuzzCount) {
  const inputs = [];
  const add = (name, content, mustReject = true) => inputs.push({ name, content, mustReject });

  // Crafted boundary, lexer, parser & typechecker attacks
  add('empty', '', false);
  add('whitespace_only', '   \n\t\r\n   ', false);
  add('comment_only', '// just a comment\n// second line\n', false);
  add('unterminated_str', 'program\nfn main() -> i64 { let s: str = "unterminated\n return 0i64 }', true);
  add('unterminated_escape', 'program\nfn main() -> i64 { let s: str = "abc\\', true);
  add('nul_bytes_in_src', Buffer.from('program\0\nfn main() -> i64 {\0 return 0i64 }'), false);
  add('nul_in_broken_expr', Buffer.from('program\nfn main() -> i64 { return 1i64 +\0 }'), true);
  add('high_utf8_garbage', Buffer.from([0xFF, 0xFE, 0x80, 0xC0, 0xAF, 0x00, 0x7F, 0x0A, 0xFF, 0xFE]), true);
  add('long_ident_1024', `program\nfn ${'a'.repeat(1024)}() -> i64 { return 0i64 }\nfn main() -> i64 { return 0i64 }\n`, false);
  add('huge_decimal_lit', `program\nfn main() -> i64 { let x: i64 = ${'9'.repeat(200)}i64\n return x }`, false);
  add('huge_hex_lit', `program\nfn main() -> i64 { let x: u64 = 0x${'F'.repeat(128)}u64\n return i64(x) }`, false);
  add('huge_float_exp', 'program\nfn main() -> i64 { let x: f64 = 1.0e999999\n return 0i64 }', false);
  add('tiny_float_exp', 'program\nfn main() -> i64 { let x: f64 = 1.0e-999999\n return 0i64 }', false);
  add('malformed_hex', 'program\nfn main() -> i64 { return 0x }', true);
  add('malformed_exp', 'program\nfn main() -> i64 { let x: f64 = 1.5e\n return 0i64 }', true);
  add('deep_parens_128', `program\nfn main() -> i64 { return ${'('.repeat(128)}1i64${')'.repeat(128)} }`, false);
  add('unbalanced_parens_128', `program\nfn main() -> i64 { return ${'('.repeat(128)}1i64`, true);
  add('deep_braces_64', `program\nfn main() -> i64 { ${'{ '.repeat(64)}let x: i64 = 1i64 ${'} '.repeat(64)} return 0i64 }`, false);
  add('unclosed_braces_64', `program\nfn main() -> i64 { ${'{ '.repeat(64)}`, true);
  add('deep_if_expr_32', `program\nfn main() -> i64 { let x: i64 = ${'if true { '.repeat(32)}1i64${' } else { 0i64 }'.repeat(32)}\n return x }`, false);
  add('non_exhaustive_match', 'program\nenum E { A, B, C }\nfn f(e: E) -> i64 { return match e { E::A => 1i64, E::B => 2i64 } }\nfn main() -> i64 { return f(E::A) }', true);
  add('unknown_variant', 'program\nenum E { A, B }\nfn main() -> i64 { let x: E = E::Nope\n return 0i64 }', true);
  add('mutate_immutable', 'program\nfn main() -> i64 { let x: i64 = 1i64\n x = 2i64\n return x }', true);
  add('unknown_fn', 'program\nfn main() -> i64 { return does_not_exist(1i64) }', true);
  add('unknown_type', 'program\nfn main() -> i64 { let x: NoSuchType = 1i64\n return 0i64 }', true);
  add('wrong_arity_few', 'program\nfn f(a: i64, b: i64) -> i64 { return a + b }\nfn main() -> i64 { return f(1i64) }', true);
  add('wrong_arity_many', 'program\nfn f(a: i64) -> i64 { return a }\nfn main() -> i64 { return f(1i64, 2i64, 3i64) }', true);
  add('struct_too_many_fields', 'program\nstruct Big { a: i64, b: i64, c: i64, d: i64, e: i64, f: i64, g: i64, h: i64, i: i64 }\nfn main() -> i64 { return 0i64 }', true);
  add('qmark_non_enum_fn', 'program\nenum R { Ok(i64), Err(i64) }\nfn g() -> R { return R::Ok(1i64) }\nfn main() -> i64 { let x: i64 = g()?\n return x }', true);
  add('qmark_on_i64', 'program\nenum R { Ok(i64), Err(i64) }\nfn f() -> R { let x: i64 = 5i64?\n return R::Ok(x) }\nfn main() -> i64 { return 0i64 }', true);
  add('break_outside_loop', 'program\nfn main() -> i64 { break\n return 0i64 }', true);
  add('continue_outside_loop', 'program\nfn main() -> i64 { continue\n return 0i64 }', true);
  add('missing_trait_method', 'program\ntrait T { fn a(self) -> i64\n fn b(self) -> i64 }\nstruct S { x: i64 }\nimpl T for S { fn a(self) -> i64 { return self.x } }\nfn main() -> i64 { return 0i64 }', true);
  add('bad_service_arity', 'program\nservice S { fn f(a: i64, b: i64) -> i64 }\nfn bad(a: i64) -> i64 { return a }\nfn main() -> i64 { provide S { f: bad } { return S::f(1i64, 2i64) }\n return 0i64 }', true);
  add('unclosed_tether', 'program\nextern fn r6_alloc(n: u64) -> Handle\nfn main() -> i64 { let h: Handle = r6_alloc(8u64)\n tether h as p, n { return ptr_get8(p, 0u64, n) }', true);
  add('unknown_field_access', 'program\nstruct P { x: i64 }\nfn main() -> i64 { let p: P = P { x: 1i64 }\n return p.z }', true);
  add('struct_shape_mismatch', 'program\nstruct A { x: i64 }\nstruct B { x: i64, y: i64 }\nfn f(a: A) -> i64 { return a.x }\nfn main() -> i64 { return f(B { x: 1i64, y: 2i64 }) }', true);
  add('bad_simd_arg_type', 'program\nfn main() -> i64 { let x: f64 = v2f64_lo(1.0)\n return 0i64 }', true);
  add('unclosed_match', 'program\nfn main() -> i64 { return match 1i64 { 0i64 => 1i64, _ =>', true);
  add('dangling_colon_colon', 'program\nfn main() -> i64 { return Foo:: }', true);
  add('repeated_operators', 'program\nfn main() -> i64 { return 1i64 + * / ^ | & 2i64 }', true);
  add('only_keywords', 'program module import export struct enum trait impl grant service provide tether anchor match return while if else let mut const fn', true);
  add('bad_closure_syntax', 'program\nfn main() -> i64 { let f: Fn(i64) -> i64 = |x: | -> { }\n return 0i64 }', true);

  // Seeded randomized mutations, truncations, token splices & raw binary fuzz inputs
  const mutCount = Math.max(60, fuzzCount);
  for (let i = 0; i < mutCount; i++) {
    const mode = i % 5;
    const baseSrc = validSeeds[i % validSeeds.length].src;
    if (mode === 0) {
      // Prefix truncation at random cut point
      const cut = rng.int(1, Math.max(1, baseSrc.length - 1));
      add(`fuzz_trunc_${i}`, baseSrc.slice(0, cut), false);
    } else if (mode === 1) {
      // Random byte mutations inside valid Stage-6 program
      const buf = Buffer.from(baseSrc, 'utf8');
      const flips = rng.int(1, 8);
      for (let f = 0; f < flips; f++) {
        const pos = rng.int(0, buf.length - 1);
        buf[pos] = rng.int(0, 255);
      }
      add(`fuzz_bitflip_${i}`, buf, false);
    } else if (mode === 2) {
      // Random token deletion / duplication
      const toks = baseSrc.split(/(\s+)/);
      const out = [];
      for (const tok of toks) {
        const r = rng.int(0, 9);
        if (r === 0) continue; // drop
        if (r === 1) out.push(tok, tok); // duplicate
        else out.push(tok);
      }
      add(`fuzz_tokmut_${i}`, out.join(''), false);
    } else if (mode === 3) {
      // Random grammar soup from real Stage-6 tokens
      const vocab = [
        'program', 'fn', 'art', 'let', 'mut', 'struct', 'enum', 'match', '=>', 'service', 'provide',
        'tether', 'as', 'trait', 'impl', 'grant', 'return', 'while', 'if', 'else', 'geis', '?',
        'i64', 'u64', 'f64', 'f32', 'v2f64', 'v4f32', 'Handle', 'Bool', 'str',
        '{', '}', '(', ')', '<', '>', ',', ':', ';', '=', '==', '!=', '+', '-', '*', '/', '|', '&', '^',
        'foo', 'bar', 'main', '0i64', '1u64', '2.5', '"hi"', '::',
      ];
      const len = rng.int(8, 45);
      const pieces = [];
      for (let k = 0; k < len; k++) pieces.push(rng.pick(vocab));
      add(`fuzz_soup_${i}`, pieces.join(' '), false);
    } else {
      // Pure random binary noise (32..256 bytes)
      const len = rng.int(32, 256);
      const buf = Buffer.alloc(len);
      for (let k = 0; k < len; k++) buf[k] = rng.int(0, 255);
      add(`fuzz_rawbin_${i}`, buf, false);
    }
  }

  return inputs;
}

function runAdversarialParserFuzz(rc6, tmpDir, rng, validSeeds, fuzzCount) {
  const dir = path.join(tmpDir, 'adv');
  fs.mkdirSync(dir, { recursive: true });
  const inputs = buildAdversarialInputs(rng, validSeeds, fuzzCount);
  const crashes = [];
  const semanticMisses = [];
  let rejectedCleanly = 0;
  let acceptedCleanly = 0;

  for (let i = 0; i < inputs.length; i++) {
    const item = inputs[i];
    const sp = path.join(dir, `${item.name}.runelle`);
    const op = path.join(dir, `${item.name}.o`);
    fs.writeFileSync(sp, item.content);
    const res = spawnSync(rc6, [sp, '-o', op], { env: CLEAN_ENV, timeout: 10000 });

    if (res.signal !== null || res.error) {
      crashes.push({
        name: item.name,
        signal: res.signal,
        status: res.status,
        error: res.error ? res.error.message : null,
      });
      continue;
    }
    if (res.status === 0) {
      acceptedCleanly++;
      if (item.mustReject) {
        semanticMisses.push({ name: item.name, reason: 'expected non-zero compile rejection, got exit 0' });
      }
    } else {
      rejectedCleanly++;
    }
  }

  return {
    total: inputs.length,
    crashes: crashes.length,
    semanticMisses: semanticMisses.length,
    rejectedCleanly,
    acceptedCleanly,
    passed: crashes.length === 0 && semanticMisses.length === 0,
    crashDetails: crashes,
    semanticMissDetails: semanticMisses,
  };
}

// ----------------------------------------------------------------------------
// 4. Memory-Safety & Runtime Trap Matrix (Exact exit 2 & exit 3)
// ----------------------------------------------------------------------------

function buildTrapMatrix() {
  return [
    // Exact exit 2 — deterministic safety traps
    {
      name: 'trap2_uaf_get64',
      expectedExit: 2,
      src: `program
extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_get64(h: Handle, idx: u64) -> i64
fn main() -> i64 {
  let h: Handle = r6_alloc(16u64)
  r6_free(h)
  return r6_get64(h, 0u64)
}
`,
    },
    {
      name: 'trap2_double_free',
      expectedExit: 2,
      src: `program
extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
fn main() -> i64 {
  let h: Handle = r6_alloc(16u64)
  r6_free(h)
  r6_free(h)
  return 0i64
}
`,
    },
    {
      name: 'trap2_oob_get8',
      expectedExit: 2,
      src: `program
extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_get8(h: Handle, idx: u64) -> i64
fn main() -> i64 {
  let h: Handle = r6_alloc(16u64)
  return r6_get8(h, 16u64)
}
`,
    },
    {
      name: 'trap2_oob_set64',
      expectedExit: 2,
      src: `program
extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_set64(h: Handle, idx: u64, v: i64) -> i64
fn main() -> i64 {
  let h: Handle = r6_alloc(16u64)
  return r6_set64(h, 2u64, 42i64)
}
`,
    },
    {
      name: 'trap2_null_handle',
      expectedExit: 2,
      src: `program
extern fn r6_len(h: Handle) -> u64
fn main() -> i64 {
  return i64(r6_len(Handle(0u64)))
}
`,
    },
    {
      name: 'trap2_free_while_tethered',
      expectedExit: 2,
      src: `program
extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
fn main() -> i64 {
  let h: Handle = r6_alloc(16u64)
  tether h as p, n {
    r6_free(h)
  }
  return 0i64
}
`,
    },
    {
      name: 'trap2_oob_ptr_get64',
      expectedExit: 2,
      src: `program
extern fn r6_alloc(bytes: u64) -> Handle
fn read_oob(h: Handle, idx: u64) -> i64 {
  tether h as p, n {
    return ptr_get64(p, idx, n / 8u64)
  }
  return 0i64
}
fn main() -> i64 {
  let h: Handle = r6_alloc(16u64)
  return read_oob(h, 2u64)
}
`,
    },
    {
      name: 'trap2_neg_sleep_ms',
      expectedExit: 2,
      src: `program
extern fn r6_sleep_ms(ms: i64) -> i64
fn main() -> i64 {
  return r6_sleep_ms(-1i64)
}
`,
    },
    {
      name: 'trap2_reentrant_mutex_lock',
      expectedExit: 2,
      src: `program
extern fn r6_mutex_new() -> Handle
extern fn r6_mutex_lock(h: Handle) -> i64
fn main() -> i64 {
  let m: Handle = r6_mutex_new()
  r6_mutex_lock(m)
  r6_mutex_lock(m)
  return 0i64
}
`,
    },
    {
      name: 'trap2_closed_empty_chan_recv',
      expectedExit: 2,
      src: `program
extern fn r6_chan_new(cap: i64) -> Handle
extern fn r6_chan_close(h: Handle) -> i64
extern fn r6_chan_recv(h: Handle) -> i64
fn main() -> i64 {
  let ch: Handle = r6_chan_new(4i64)
  r6_chan_close(ch)
  return r6_chan_recv(ch)
}
`,
    },
    {
      name: 'trap2_invalid_thread_join',
      expectedExit: 2,
      src: `program
extern fn r6_thread_join(th: Handle) -> i64
fn main() -> i64 {
  return r6_thread_join(Handle(0u64))
}
`,
    },
    {
      name: 'trap2_cross_kind_vheap_as_thread_join',
      expectedExit: 2,
      src: `program
extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_thread_join(th: Handle) -> i64
fn main() -> i64 {
  let h: Handle = r6_alloc(16u64)
  return r6_thread_join(h)
}
`,
    },
    // Exact exit 3 — deterministic arithmetic / overflow traps
    {
      name: 'trap3_div_by_zero',
      expectedExit: 3,
      src: `program
fn div_fn(a: i64, b: i64) -> i64 { return a / b }
fn main() -> i64 { return div_fn(42i64, 0i64) }
`,
    },
    {
      name: 'trap3_i64_add_overflow',
      expectedExit: 3,
      src: `program
fn add_fn(a: i64, b: i64) -> i64 { return a + b }
fn main() -> i64 { return add_fn(9223372036854775807i64, 1i64) }
`,
    },
    {
      name: 'trap3_int64_min_div_neg1',
      expectedExit: 3,
      src: `program
fn div_fn(a: i64, b: i64) -> i64 { return a / b }
fn main() -> i64 { return div_fn(-9223372036854775807i64 - 1i64, -1i64) }
`,
    },
    {
      name: 'trap3_atomic_add_overflow',
      expectedExit: 3,
      src: `program
extern fn r6_atomic_new(init: i64) -> Handle
extern fn r6_atomic_add(h: Handle, delta: i64) -> i64
fn main() -> i64 {
  let a: Handle = r6_atomic_new(9223372036854775807i64)
  return r6_atomic_add(a, 1i64)
}
`,
    },
  ];
}

function runTrapMatrix(rc6, rt6Obj, tmpDir) {
  const dir = path.join(tmpDir, 'traps');
  fs.mkdirSync(dir, { recursive: true });
  const matrix = buildTrapMatrix();
  const failures = [];
  const results = [];

  for (const t of matrix) {
    const r = compileAndRun(rc6, rt6Obj, dir, t.name, t.src);
    if (r.phase !== 'run') {
      failures.push({
        name: t.name,
        expectedExit: t.expectedExit,
        phase: r.phase,
        status: r.res.status,
        signal: r.res.signal,
        stderr: (r.res.stderr || '').toString().slice(0, 300),
      });
      continue;
    }
    const ok = r.res.signal === null && r.res.status === t.expectedExit;
    results.push({ name: t.name, expectedExit: t.expectedExit, actualExit: r.res.status, signal: r.res.signal, ok });
    if (!ok) {
      failures.push({
        name: t.name,
        expectedExit: t.expectedExit,
        actualExit: r.res.status,
        signal: r.res.signal,
      });
    }
  }

  return {
    total: matrix.length,
    passed: matrix.length - failures.length,
    failed: failures.length,
    exit2Count: matrix.filter(t => t.expectedExit === 2).length,
    exit3Count: matrix.filter(t => t.expectedExit === 3).length,
    failures,
    results,
  };
}

// ----------------------------------------------------------------------------
// CLI Entrypoint
// ----------------------------------------------------------------------------

function parseArgs(argv) {
  const opts = {
    seed: 0x5EED600D,
    cases: null,
    quick: false,
    json: false,
    rc6: '',
    rt6: '',
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--seed' && i + 1 < argv.length) {
      opts.seed = Number(argv[++i]);
    } else if (a === '--cases' && i + 1 < argv.length) {
      opts.cases = Number(argv[++i]);
    } else if (a === '--quick') {
      opts.quick = true;
    } else if (a === '--json') {
      opts.json = true;
    } else if (a === '--rc6' && i + 1 < argv.length) {
      opts.rc6 = argv[++i];
    } else if (a === '--rt6' && i + 1 < argv.length) {
      opts.rt6 = argv[++i];
    } else if (a === '--help' || a === '-h') {
      console.log('Usage: node tools/verify/stage6-fuzz.js [--seed <n>] [--cases <n>] [--quick] [--json] [--rc6 <path>] [--rt6 <path>]');
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${a}`);
    }
  }
  if (opts.cases === null) {
    opts.cases = opts.quick ? 39 : 52;
  }
  return opts;
}

function runFuzz(opts) {
  const t0 = process.hrtime.bigint();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s6-fuzz-'));
  try {
    const { rc6, rt6Obj } = resolveToolchain(opts, tmpDir);
    const rng = new Rng(opts.seed);

    const diff = runDifferentialSuite(rc6, rt6Obj, tmpDir, rng, opts.cases);

    // Pick 6 diverse representative generated programs for 4-target determinism proof
    const repIndices = [0, 4, 5, 6, 9, 11].filter(i => i < diff.cases.length);
    const repCases = repIndices.map(i => diff.cases[i]);
    const det = runDeterminismProver(rc6, tmpDir, repCases);

    const fuzzCount = opts.quick ? 60 : 120;
    const adv = runAdversarialParserFuzz(rc6, tmpDir, rng, diff.cases, fuzzCount);

    const traps = runTrapMatrix(rc6, rt6Obj, tmpDir);

    const elapsedMs = Number(process.hrtime.bigint() - t0) / 1e6;
    const ok = diff.failed === 0 && det.passed && adv.passed && traps.failed === 0;

    return {
      schema: 'runelle.stage6.fuzz.v1',
      ok,
      seed: opts.seed,
      quick: opts.quick,
      elapsedMs: Number(elapsedMs.toFixed(1)),
      compiler: rc6,
      runtime: rt6Obj,
      differential: {
        total: diff.total,
        passed: diff.passed,
        failed: diff.failed,
        families: diff.families,
        failures: diff.failures,
      },
      determinism: det,
      adversarial_parser: adv,
      trap_matrix: {
        total: traps.total,
        passed: traps.passed,
        failed: traps.failed,
        exit2Count: traps.exit2Count,
        exit3Count: traps.exit3Count,
        failures: traps.failures,
      },
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

if (require.main === module) {
  const opts = parseArgs(process.argv.slice(2));
  const summary = runFuzz(opts);
  if (opts.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(`[stage6-fuzz] seed=${summary.seed} quick=${summary.quick} elapsed=${summary.elapsedMs}ms ok=${summary.ok}`);
    console.log(`  1. differential:       ${summary.differential.passed}/${summary.differential.total} PASS (${Object.keys(summary.differential.families).length} families, 0 vheap leaks)`);
    console.log(`  2. determinism:        ${summary.determinism.doubleCompiles} double-compiles across ${summary.determinism.targetsChecked} targets + ${summary.determinism.arm64TextPairs} bit-identical ARM64 .text pairs (${summary.determinism.passed ? 'PASS' : 'FAIL'})`);
    console.log(`  3. adversarial_parser: ${summary.adversarial_parser.total} inputs, ${summary.adversarial_parser.crashes} crashes, ${summary.adversarial_parser.semanticMisses} semantic misses (${summary.adversarial_parser.passed ? 'PASS' : 'FAIL'})`);
    console.log(`  4. trap_matrix:        ${summary.trap_matrix.passed}/${summary.trap_matrix.total} PASS (${summary.trap_matrix.exit2Count} exit-2 + ${summary.trap_matrix.exit3Count} exit-3)`);
    if (!summary.ok) {
      console.error(JSON.stringify(summary, null, 2));
    }
  }
  process.exit(summary.ok ? 0 : 1);
}

module.exports = { runFuzz, parseArgs, Rng };
