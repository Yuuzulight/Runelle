'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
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
const sha = buf => createHash('sha256').update(buf).digest('hex');

function assertCleanElfExe(exePath) {
  const ph = execFileSync('readelf', ['-lW', exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  assert.match(ph, /GNU_STACK.* RW /, `${exePath} missing GNU_STACK RW`);
  const dyn = execFileSync('readelf', ['-d', exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  const needed = dyn.split('\n').filter(l => l.includes('(NEEDED)'));
  assert.equal(needed.length, 1, `expected libc.so.6 only in ${exePath}, got: ${needed.join(', ')}`);
  assert.match(needed[0], /\[libc\.so\.6\]/);
}

function compileStage4ToObj(compiler, src, outObj) {
  const r = spawnSync(compiler, [], {
    input: Buffer.isBuffer(src) ? src : Buffer.from(src, 'utf8'),
    env: CLEAN_ENV,
    maxBuffer: 64 << 20,
    timeout: 120000,
  });
  assert.equal(r.status, 0, `${path.basename(compiler)} failed (${r.status}): ${r.stderr.toString('utf8')}`);
  fs.writeFileSync(outObj, r.stdout);
  return r.stdout;
}

function runRc6(rc6Bin, args, input) {
  const r = spawnSync(rc6Bin, args, {
    input: input === undefined ? undefined : (Buffer.isBuffer(input) ? input : Buffer.from(input, 'utf8')),
    env: CLEAN_ENV,
    maxBuffer: 64 << 20,
    timeout: 60000,
  });
  assert.equal(r.status, 0, `${path.basename(rc6Bin)} ${args.join(' ')} failed (${r.status}): ${r.stderr.toString('utf8')}`);
  return r.stdout;
}

function linkExe(objs, outExe) {
  execFileSync('cc', [...objs, '-Wl,-z,noexecstack', '-o', outExe], { env: CLEAN_ENV, timeout: 30000 });
  return outExe;
}

function runExe(exe) {
  return spawnSync(exe, [], { env: CLEAN_ENV, maxBuffer: 8 << 20, timeout: 60000 });
}

function benchMedianMs(exe, runs = 5) {
  const times = [];
  let outBuf = null;
  for (let i = 0; i < runs; i++) {
    const t0 = process.hrtime.bigint();
    const r = runExe(exe);
    const t1 = process.hrtime.bigint();
    assert.equal(r.status, 0, `${exe} exited ${r.status}: ${r.stderr.toString('utf8')}`);
    times.push(Number(t1 - t0) / 1e6);
    if (!outBuf) outBuf = r.stdout;
    else assert.deepEqual(r.stdout, outBuf);
  }
  times.sort((a, b) => a - b);
  return { ms: times[Math.floor(runs / 2)], out: outBuf };
}

function f64ToBitsBigInt(v) {
  const ab = new ArrayBuffer(8);
  new DataView(ab).setFloat64(0, v, true);
  return new DataView(ab).getBigUint64(0, true);
}

function f64FromBitsBigInt(b) {
  const ab = new ArrayBuffer(8);
  const dv = new DataView(ab);
  dv.setBigUint64(0, b, true);
  return dv.getFloat64(0, true);
}

function hasClang() {
  const r = spawnSync('clang', ['--version'], { env: CLEAN_ENV, timeout: 10000 });
  return r.status === 0;
}

test('Runelle Stage-6b full foundation: pure self-host fixed point, block-param SSA CFG, SIMD, lexical services & cross-OS backends', { skip: SKIP, timeout: 240000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-stage6b-'));
  try {
    const rt4Obj = path.join(tmp, 'runtime-stage4.o');
    const rt6Obj = path.join(tmp, 'runtime-stage6-vheap.o');
    const rc6Stage0Obj = path.join(tmp, 'runellec6-ssa.o');
    const rc6Stage0 = path.join(tmp, 'runellec6-ssa');
    const rc6_1Obj = path.join(tmp, 'rc6_1.o');
    const rc6_1 = path.join(tmp, 'rc6_1');
    const rc6_2Obj = path.join(tmp, 'rc6_2.o');
    const rc6_2 = path.join(tmp, 'rc6_2');
    const rc6_3Obj = path.join(tmp, 'rc6_3.o');
    const rc6_3 = path.join(tmp, 'rc6_3');

    await t.test('1. Pure Stage-6 3-stage self-hosting (rc6_1 -> rc6_2 === rc6_3) & build hygiene', () => {
      // Compile runtime-stage6-vheap.c strictly under C11 -Wall -Wextra -Werror -Wpedantic
      execFileSync('gcc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic', '-c', RT6_VHEAP_SRC, '-o', rt6Obj], {
        env: CLEAN_ENV,
        timeout: 30000,
      });
      // Keep the application runtime intact. Only rc6 links collect sections.
      const compilerRt = path.join(tmp, 'rt6-compiler.o');
      execFileSync('gcc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic', '-ffunction-sections', '-fdata-sections', '-c', RT6_VHEAP_SRC, '-o', compilerRt], {
        env: CLEAN_ENV,
        timeout: 30000,
      });
      if (hasClang()) {
        const rt6Clang = path.join(tmp, 'rt6-clang.o');
        execFileSync('clang', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic', '-c', RT6_VHEAP_SRC, '-o', rt6Clang], {
          env: CLEAN_ENV,
          timeout: 30000,
        });
      }

      // Bootstrap rc4opt_3 cleanly in empty HOME CI, then build Stage-6a/b stage0 compiler
      execFileSync('gcc', ['-std=c11', '-O2', '-c', RT4_SRC, '-o', rt4Obj], { env: CLEAN_ENV, timeout: 30000 });
      const boot = bootstrapStage4Compilers(path.join(tmp, 'boot'), ['linux-x64']);
      const rc4 = boot['linux-x64'];
      const rc4optSrc = fs.readFileSync(RC4_OPT_SRC);
      compileStage4ToObj(rc4, rc4optSrc, path.join(tmp, 'rc4opt_1.o'));
      const rc4opt1 = linkExe([rt4Obj, path.join(tmp, 'rc4opt_1.o')], path.join(tmp, 'rc4opt_1'));
      compileStage4ToObj(rc4opt1, rc4optSrc, path.join(tmp, 'rc4opt_2.o'));
      const rc4opt2 = linkExe([rt4Obj, path.join(tmp, 'rc4opt_2.o')], path.join(tmp, 'rc4opt_2'));
      compileStage4ToObj(rc4opt2, rc4optSrc, path.join(tmp, 'rc4opt_3.o'));
      const rc4Opt = linkExe([rt4Obj, path.join(tmp, 'rc4opt_3.o')], path.join(tmp, 'rc4opt_3'));
      compileStage4ToObj(rc4Opt, fs.readFileSync(RC6_SSA_SRC), rc6Stage0Obj);
      execFileSync('gcc', ['-no-pie', rc6Stage0Obj, rt4Obj, '-o', rc6Stage0], { env: CLEAN_ENV, timeout: 30000 });

      const s0Size = fs.statSync(rc6Stage0).size;
      assert.ok(s0Size < 200 * 1024, `runellec6-ssa size ${s0Size} exceeds 200 KiB`);
      assertCleanElfExe(rc6Stage0);

      // Pure Stage-6 3-stage bootstrap (linked ONLY with runtime-stage6-vheap.o)
      runRc6(rc6Stage0, [RC6_SELFHOST_SRC, '-o', rc6_1Obj]);
      execFileSync('gcc', ['-no-pie', '-Wl,--gc-sections,-u,r6_svc_push', rc6_1Obj, compilerRt, '-o', rc6_1], { env: CLEAN_ENV, timeout: 30000 });

      runRc6(rc6_1, [RC6_SELFHOST_SRC, '-o', rc6_2Obj]);
      execFileSync('gcc', ['-no-pie', '-Wl,--gc-sections,-u,r6_svc_push', rc6_2Obj, compilerRt, '-o', rc6_2], { env: CLEAN_ENV, timeout: 30000 });

      runRc6(rc6_2, [RC6_SELFHOST_SRC, '-o', rc6_3Obj]);
      execFileSync('gcc', ['-no-pie', '-Wl,--gc-sections,-u,r6_svc_push', rc6_3Obj, compilerRt, '-o', rc6_3], { env: CLEAN_ENV, timeout: 30000 });

      const b2 = fs.readFileSync(rc6_2Obj);
      const b3 = fs.readFileSync(rc6_3Obj);
      assert.equal(Buffer.compare(b2, b3), 0, `fixed-point mismatch: rc6_2.o=${sha(b2)} rc6_3.o=${sha(b3)}`);

      const rc63Size = fs.statSync(rc6_3).size;
      assert.ok(rc63Size < 384 * 1024, `rc6_3 size ${rc63Size} exceeds 384 KiB`);
      assertCleanElfExe(rc6_3);

      const nmOut = execFileSync('nm', [rc6_3], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
      assert.doesNotMatch(nmOut, /\br4_/, 'rc6_3 must not reference any Stage-4 r4_* symbols');
      assert.doesNotMatch(nmOut, /\bg_cells\b/, 'rc6_3 must not contain fixed g_cells global array');
      assert.match(nmOut, /\br6_alloc\b/);
      assert.match(nmOut, /\br6_sget\b/);
      assert.match(nmOut, /\br6_svc_push\b/);

      t.diagnostic(`runellec6-ssa=${s0Size}B (${(s0Size / 1024).toFixed(1)} KiB), rc6_3=${rc63Size}B (${(rc63Size / 1024).toFixed(1)} KiB), rc6_2.o===rc6_3.o sha256=${sha(b3)}`);
    });

    await t.test('2. Block-parameter multi-block SSA CFG, nested if-expressions, const/rune & >6-arg SysV calls', () => {
      const src = path.join(tmp, 'cfg_ssa.runelle');
      const obj = path.join(tmp, 'cfg_ssa.o');
      fs.writeFileSync(src, `program
const POS_BASE: i64 = 100
const NEG_FALLBACK: i64 = -7
const PI_SCALE: f64 = 2.5

struct Vec2 { x: f64, y: f64 }

extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_f64_to_bits(v: f64) -> u64
extern fn r6_vheap_alloc_count() -> u64

fn classify(k: i64) -> i64 {
  let v: i64 = if k > 0i64 {
    if k > 5i64 { POS_BASE + k } else { 42i64 }
  } else {
    if k == 0i64 { 0i64 } else { NEG_FALLBACK }
  }
  return v
}

fn pick_vec(flag: Bool, a: Vec2, b: Vec2) -> Vec2 {
  let out: Vec2 = if flag {
    let tx: f64 = a.x * PI_SCALE
    Vec2 { x: tx, y: a.y + 1.0 }
  } else {
    Vec2 { x: b.x - 1.0, y: b.y * 2.0 }
  }
  return out
}

fn sum8(a: i64, b: i64, c: i64, d: i64, e: i64, f: i64, g: i64, h: i64) -> i64 {
  return a + b + c + d + e + f + g + h
}

fn main() -> i64 {
  r6_print_i64(classify(10i64))
  r6_print_i64(classify(3i64))
  r6_print_i64(classify(0i64))
  r6_print_i64(classify(-9i64))
  let mut acc: i64 = 0i64
  let mut i: i64 = 0i64
  while i < 10i64 {
    acc = acc + if (i & 1i64) == 0i64 { i } else { i * 2i64 }
    i = i + 1i64
  }
  r6_print_i64(acc)
  let va: Vec2 = Vec2 { x: 4.0, y: 5.0 }
  let vb: Vec2 = Vec2 { x: 10.0, y: 3.0 }
  let v1: Vec2 = pick_vec(true, va, vb)
  let v2: Vec2 = pick_vec(false, va, vb)
  r6_print_u64(r6_f64_to_bits(v1.x + v1.y + v2.x + v2.y))
  r6_print_i64(sum8(1i64, 2i64, 3i64, 4i64, 5i64, 6i64, 7i64, 8i64))
  r6_print_u64(r6_vheap_alloc_count())
  return 0i64
}
`);
      runRc6(rc6_3, [src, '-o', obj]);
      const exe = linkExe([rt6Obj, obj], path.join(tmp, 'cfg_ssa'));
      const res = runExe(exe);
      assert.equal(res.status, 0, res.stderr.toString('utf8'));
      const lines = res.stdout.toString('utf8').trim().split('\n');
      assert.deepEqual(lines, [
        '110',
        '42',
        '0',
        '-7',
        '70', // evens (0+2+4+6+8=20) + 2*odds (2*(1+3+5+7+9)=50) = 70
        f64ToBitsBigInt(31.0).toString(), // (10 + 6) + (9 + 6) = 31.0
        '36',
        '0',
      ]);
    });

    await t.test('3. Native 128-bit SIMD (v2f64 & v4f32): bit-exactness, SSE2 opcodes & paired speedup benchmarks', () => {
      const simdSrc = path.join(tmp, 'simd_test.runelle');
      const simdObj = path.join(tmp, 'simd_test.o');
      fs.writeFileSync(simdSrc, `program
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_f64_to_bits(v: f64) -> u64

fn spill_barrier(k: i64) -> i64 { return k + 1i64 }

fn spilled_hsum_v2(a: f64, b: f64) -> f64 {
  let mut acc: v2f64 = v2f64_make(a, b)
  let t1: i64 = spill_barrier(0i64)
  acc = acc + v2f64_make(1.0, 2.0)
  let t2: i64 = spill_barrier(t1)
  let s: f64 = v2f64_hsum(acc)
  let _t3: i64 = spill_barrier(t2)
  return s
}

fn spilled_hsum_v2_regdst(a: f64, b: f64) -> f64 {
  let mut acc: v2f64 = v2f64_make(a, b)
  let t1: i64 = spill_barrier(0i64)
  acc = acc + v2f64_make(1.0, 2.0)
  let _t2: i64 = spill_barrier(t1)
  return v2f64_hsum(acc)
}

fn spilled_hsum_v4(a: f32, b: f32, c: f32, d: f32) -> f32 {
  let mut acc: v4f32 = v4f32_make(a, b, c, d)
  let t1: i64 = spill_barrier(0i64)
  acc = acc + v4f32_make(1.0f32, 2.0f32, 3.0f32, 4.0f32)
  let t2: i64 = spill_barrier(t1)
  let s: f32 = v4f32_hsum(acc)
  let _t3: i64 = spill_barrier(t2)
  return s
}

fn zero_arg_clobber() -> i64 {
  let a: i64 = 12345i64
  let b: i64 = 67890i64
  let c: f64 = 999.5
  let d: f64 = 888.25
  return (a ^ b) + i64_from_f64(c * d + 1.0)
}

fn param_after_call(x: i64, y: f64) -> f64 {
  let _junk: i64 = zero_arg_clobber()
  return f64(x) + y
}

fn fp_clobber(z: f64) -> f64 {
  return z * 7.0 + 3.0
}

fn cse_across_ind_call(f: fn(f64) -> f64, x: f64, y: f64) -> f64 {
  let a: f64 = x * y
  let mid: f64 = f(a)
  let b: f64 = x * y
  return mid + b
}

fn cse_same_block_live(x: f64, y: f64, z: f64) -> f64 {
  let a: f64 = x * y
  let mid: f64 = z * z
  let b: f64 = x * y
  return a + mid + b
}

fn main() -> i64 {
  let a: v2f64 = v2f64_make(3.0, 4.0)
  let b: v2f64 = v2f64_splat(2.0)
  let c: v2f64 = (a * b + b - v2f64_make(0.0, 0.0)) / v2f64_splat(2.0)
  r6_print_u64(r6_f64_to_bits(v2f64_lo(c)))
  r6_print_u64(r6_f64_to_bits(v2f64_hi(c)))
  r6_print_u64(r6_f64_to_bits(v2f64_hsum(v2f64_sqrt(a * b + b))))

  let x: v4f32 = v4f32_make(1.0f32, 2.0f32, 3.0f32, 4.0f32)
  let y: v4f32 = v4f32_splat(2.0f32)
  let z: v4f32 = (x * y + y - v4f32_splat(1.0f32)) / v4f32_splat(1.0f32)
  r6_print_u64(r6_f64_to_bits(f64_from_f32(v4f32_hsum(z))))
  r6_print_u64(r6_f64_to_bits(f64_from_f32(v4f32_hsum(v4f32_sqrt(v4f32_make(4.0f32, 9.0f32, 16.0f32, 25.0f32))))))
  r6_print_u64(r6_f64_to_bits(spilled_hsum_v2(10.0, 3.0)))
  r6_print_u64(r6_f64_to_bits(spilled_hsum_v2_regdst(10.0, 3.0)))
  r6_print_u64(r6_f64_to_bits(f64_from_f32(spilled_hsum_v4(10.0f32, 20.0f32, 30.0f32, 40.0f32))))
  r6_print_u64(r6_f64_to_bits(param_after_call(40i64, 2.5)))
  r6_print_u64(r6_f64_to_bits(cse_across_ind_call(fp_clobber, 2.0, 3.0)))
  r6_print_u64(r6_f64_to_bits(cse_same_block_live(2.0, 3.0, 5.0)))
  return 0i64
}
`);
      runRc6(rc6_3, [simdSrc, '-o', simdObj]);
      const dis = execFileSync('objdump', ['-d', simdObj], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
      for (const mnem of ['addpd', 'mulpd', 'sqrtpd', 'addps', 'mulps']) {
        assert.match(dis, new RegExp(`\\b${mnem}\\b`), `missing ${mnem} in SIMD disassembly`);
      }
      const simdExe = linkExe([rt6Obj, simdObj], path.join(tmp, 'simd_test'));
      const res = runExe(simdExe);
      assert.equal(res.status, 0);
      assert.deepEqual(res.stdout.toString('utf8').trim().split('\n'), [
        f64ToBitsBigInt(4.0).toString(),
        f64ToBitsBigInt(5.0).toString(),
        f64ToBitsBigInt(Math.sqrt(8.0) + Math.sqrt(10.0)).toString(),
        f64ToBitsBigInt(24.0).toString(), // 3+5+7+9 = 24
        f64ToBitsBigInt(14.0).toString(), // 2+3+4+5 = 14
        f64ToBitsBigInt(16.0).toString(), // spilled v2f64_hsum (spilled dst): 11 + 5 = 16
        f64ToBitsBigInt(16.0).toString(), // spilled v2f64_hsum (reg dst): 11 + 5 = 16
        f64ToBitsBigInt(110.0).toString(), // spilled v4f32_hsum: 11 + 22 + 33 + 44 = 110
        f64ToBitsBigInt(42.5).toString(), // param live across 0-arg call at IR 0: 40 + 2.5 = 42.5
        f64ToBitsBigInt(51.0).toString(), // CSE across indirect fn-ptr call: (6*7+3) + 6 = 51
        f64ToBitsBigInt(37.0).toString(), // CSE same-block live copy prop: 6 + 25 + 6 = 37
      ]);

      // Paired SIMD speedup benchmarks (median of 5 runs): 40M vector iterations = 160M f32 / 80M f64 ops
      const v4Src = path.join(tmp, 'bench_v4.runelle');
      const s4Src = path.join(tmp, 'bench_s4.runelle');
      const v2Src = path.join(tmp, 'bench_v2.runelle');
      const s2Src = path.join(tmp, 'bench_s2.runelle');

      fs.writeFileSync(v4Src, `program
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_f64_to_bits(v: f64) -> u64
fn bench_v4(n: i64) -> f32 {
  let mut acc: v4f32 = v4f32_make(1.0f32, 2.0f32, 3.0f32, 4.0f32)
  let m: v4f32 = v4f32_splat(1.000001f32)
  let a: v4f32 = v4f32_make(0.25f32, 0.5f32, 0.75f32, 1.0f32)
  let mut i: i64 = 0i64
  while i < n {
    acc = acc * m + a
    i = i + 1i64
  }
  return v4f32_hsum(acc)
}
fn main() -> i64 {
  r6_print_u64(r6_f64_to_bits(f64_from_f32(bench_v4(20000000i64))))
  return 0i64
}
`);
      fs.writeFileSync(s4Src, `program
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_f64_to_bits(v: f64) -> u64
fn bench_s4(n: i64) -> f32 {
  let mut x0: f32 = 1.0f32
  let mut x1: f32 = 2.0f32
  let mut x2: f32 = 3.0f32
  let mut x3: f32 = 4.0f32
  let m: f32 = 1.000001f32
  let mut i: i64 = 0i64
  while i < n {
    x0 = x0 * m + 0.25f32
    x1 = x1 * m + 0.5f32
    x2 = x2 * m + 0.75f32
    x3 = x3 * m + 1.0f32
    i = i + 1i64
  }
  return (x0 + x2) + (x1 + x3)
}
fn main() -> i64 {
  r6_print_u64(r6_f64_to_bits(f64_from_f32(bench_s4(20000000i64))))
  return 0i64
}
`);
      fs.writeFileSync(v2Src, `program
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_f64_to_bits(v: f64) -> u64
fn bench_v2(n: i64) -> f64 {
  let mut acc: v2f64 = v2f64_make(1.0, 2.0)
  let m: v2f64 = v2f64_splat(1.00000001)
  let a: v2f64 = v2f64_make(0.25, 0.75)
  let mut i: i64 = 0i64
  while i < n {
    acc = acc * m + a
    i = i + 1i64
  }
  return v2f64_hsum(acc)
}
fn main() -> i64 {
  r6_print_u64(r6_f64_to_bits(bench_v2(20000000i64)))
  return 0i64
}
`);
      fs.writeFileSync(s2Src, `program
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_f64_to_bits(v: f64) -> u64
fn bench_s2(n: i64) -> f64 {
  let mut x0: f64 = 1.0
  let mut x1: f64 = 2.0
  let m: f64 = 1.00000001
  let mut i: i64 = 0i64
  while i < n {
    x0 = x0 * m + 0.25
    x1 = x1 * m + 0.75
    i = i + 1i64
  }
  return x0 + x1
}
fn main() -> i64 {
  r6_print_u64(r6_f64_to_bits(bench_s2(20000000i64)))
  return 0i64
}
`);
      const build = (src, tag) => {
        const o = path.join(tmp, `${tag}.o`);
        runRc6(rc6_3, [src, '-o', o]);
        return linkExe([rt6Obj, o], path.join(tmp, tag));
      };
      const bv4 = benchMedianMs(build(v4Src, 'bv4'));
      const bs4 = benchMedianMs(build(s4Src, 'bs4'));
      const bv2 = benchMedianMs(build(v2Src, 'bv2'));
      const bs2 = benchMedianMs(build(s2Src, 'bs2'));

      assert.deepEqual(bv4.out, bs4.out, 'v4f32 bench output must be bit-identical to scalar f32');
      assert.deepEqual(bv2.out, bs2.out, 'v2f64 bench output must be bit-identical to scalar f64');

      const sp4 = bs4.ms / bv4.ms;
      const sp2 = bs2.ms / bv2.ms;
      t.diagnostic(`BENCH SIMD v4f32 (20M x4): scalar=${bs4.ms.toFixed(2)}ms v4f32=${bv4.ms.toFixed(2)}ms speedup=${sp4.toFixed(2)}x | val=${f64FromBitsBigInt(BigInt(bv4.out.toString().trim())).toFixed(2)}`);
      t.diagnostic(`BENCH SIMD v2f64 (20M x2): scalar=${bs2.ms.toFixed(2)}ms v2f64=${bv2.ms.toFixed(2)}ms speedup=${sp2.toFixed(2)}x | val=${f64FromBitsBigInt(BigInt(bv2.out.toString().trim())).toFixed(2)}`);
      assert.ok(sp4 >= 1.8, `expected v4f32 speedup >= 1.8x, got ${sp4.toFixed(2)}x`);
      assert.ok(sp2 >= 1.2, `expected v2f64 speedup >= 1.2x, got ${sp2.toFixed(2)}x`);
    });

    await t.test('4. Lexical service/provide & Spell foundation/channel: parity, restore, .rmi import & exit 2 trap', () => {
      const stdSrc = path.join(tmp, 'svc_std.runelle');
      const splSrc = path.join(tmp, 'svc_spl.runelle');
      const stdO = path.join(tmp, 'svc_std.o');
      const splO = path.join(tmp, 'svc_spl.o');
      const stdRmi = path.join(tmp, 'svc_std.rmi');
      const splRmi = path.join(tmp, 'svc_spl.rmi');

      fs.writeFileSync(stdSrc, `program
module svc_mod
const OFFSET: i64 = 10
export service Calc {
  fn apply(x: i64) -> i64
}
export fn add_impl(x: i64) -> i64 {
  geis x >= 0i64
  let r: i64 = x + OFFSET
  return r
}
export fn mul_impl(x: i64) -> i64 {
  return x * 3i64
}
export fn run_nested(x: i64) -> i64 {
  provide Calc { apply: add_impl } {
    let a: i64 = Calc::apply(x)
    provide Calc { apply: mul_impl } {
      let b: i64 = Calc::apply(x)
      geis b == x * 3i64
    }
    let c: i64 = Calc::apply(a)
    return c
  }
  return 0i64
}
`);
      fs.writeFileSync(splSrc, `system
domain svc_mod
rune OFFSET: i64 = 10
grant foundation Calc {
  art apply(x: i64) -> i64
}
grant art add_impl(x: i64) -> i64 {
  ward x >= 0i64
  bind r: i64 = x + OFFSET
  return r
}
grant art mul_impl(x: i64) -> i64 {
  return x * 3i64
}
grant art run_nested(x: i64) -> i64 {
  channel Calc { apply: add_impl } {
    bind a: i64 = Calc::apply(x)
    channel Calc { apply: mul_impl } {
      bind b: i64 = Calc::apply(x)
      ward b == x * 3i64
    }
    bind c: i64 = Calc::apply(a)
    return c
  }
  return 0i64
}
`);
      runRc6(rc6_3, [stdSrc, '--lib', '--emit-rmi', stdRmi, '-o', stdO]);
      runRc6(rc6_3, [splSrc, '--lib', '--emit-rmi', splRmi, '-o', splO]);
      assert.equal(Buffer.compare(fs.readFileSync(stdO), fs.readFileSync(splO)), 0, 'Standard vs Spell .o must be bit-identical');
      assert.equal(Buffer.compare(fs.readFileSync(stdRmi), fs.readFileSync(splRmi)), 0, 'Standard vs Spell .rmi must be bit-identical');
      const rmiText = fs.readFileSync(stdRmi, 'utf8');
      assert.match(rmiText, /^SERVICE Calc 1 apply:\d+:1:i64->i64$/m);

      // Cross-module consumer importing ONLY svc_std.rmi (provider source never passed!)
      const appSrc = path.join(tmp, 'svc_app.runelle');
      const appO = path.join(tmp, 'svc_app.o');
      fs.writeFileSync(appSrc, `program
import svc_mod
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_alloc_count() -> u64

fn early_ret(x: i64) -> i64 {
  provide Calc { apply: mul_impl } {
    return Calc::apply(x) + 1i64
  }
  return 0i64
}

fn main() -> i64 {
  r6_print_i64(run_nested(5i64))
  provide Calc { apply: add_impl } {
    r6_print_i64(Calc::apply(4i64))
    r6_print_i64(early_ret(4i64))
    r6_print_i64(Calc::apply(4i64))
  }
  r6_print_u64(r6_vheap_alloc_count())
  return 0i64
}
`);
      runRc6(rc6_3, [appSrc, '--import-rmi', stdRmi, '-o', appO]);
      const exe = linkExe([rt6Obj, appO, stdO], path.join(tmp, 'svc_app'));
      const res = runExe(exe);
      assert.equal(res.status, 0, res.stderr.toString('utf8'));
      assert.deepEqual(res.stdout.toString('utf8').trim().split('\n'), [
        '25', // (5 + 10) + 10 = 25
        '14', // 4 + 10 = 14
        '13', // early_ret: 4 * 3 + 1 = 13
        '14', // LIFO restored after early return!
        '0',  // zero heap allocations
      ]);

      // Unhandled service call must trap deterministically with exit 2
      const trapSrc = path.join(tmp, 'svc_trap.runelle');
      const trapO = path.join(tmp, 'svc_trap.o');
      fs.writeFileSync(trapSrc, `program
import svc_mod
fn main() -> i64 {
  return Calc::apply(1i64)
}
`);
      runRc6(rc6_3, [trapSrc, '--import-rmi', stdRmi, '-o', trapO]);
      const trapExe = linkExe([rt6Obj, trapO, stdO], path.join(tmp, 'svc_trap'));
      const trapRes = runExe(trapExe);
      assert.equal(trapRes.status, 2, `unhandled service must exit 2, got ${trapRes.status}`);
    });

    await t.test('Loop leaf inlining keeps traps, argument effects and non-leaf fallbacks', () => {
      const src = path.join(tmp, 'loop-leaf.runelle');
      const obj = path.join(tmp, 'loop-leaf.o');
      fs.writeFileSync(src, `program
extern fn r6_argc() -> i64
extern fn r6_print_i64(x:i64) -> i64
fn product(x:i64,y:i64)->i64 { return x * y }
fn difference(x:i64,y:i64)->i64 { return x - y }
fn sum(x:i64,y:i64)->i64 { return x + y }
fn trace(x:i64,y:i64)->i64 { r6_print_i64(x) return x + y }
export fn hot(x:i64,y:i64,n:i64)->i64 {
  let mut acc = x
  let mut i = 0
  while i < n { acc = product(acc,y) i = i + 1 }
  return acc
}
export fn cold(x:i64,y:i64)->i64 { return product(x,y) }
export fn effects(n:i64)->i64 {
  let mut i = 0
  let mut acc = 0
  while i < n {
    acc = sum(acc,difference(trace(i,7),trace(i+1,3)))
    i = i + 1
  }
  return acc
}
fn main()->i64 {
  let mode = r6_argc()
  let max = 9223372036854775807i64
  if mode == 2 { return hot(max,2,1) }
  if mode == 3 {
    let mut i = 0
    while i < 1 { sum(max,1) i = i + 1 }
    return 1
  }
  if mode == 4 { return hot(0 - max - 1,0 - 1,1) }
  r6_print_i64(hot(max,2,0))
  r6_print_i64(hot(3,0 - 2,5))
  r6_print_i64(cold(7,9))
  r6_print_i64(effects(2))
  return 0
}
`);
      runRc6(rc6_3, [src, '-o', obj]);
      const disasm = symbol => execFileSync('objdump', ['-d', '--disassemble=' + symbol, obj],
        { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
      const hot = disasm('hot');
      assert.match(hot, /\bimul\b[^\n]*\n[^\n]*\bjo\b/);
      assert.doesNotMatch(hot, /\bcallq?\b/);
      assert.match(disasm('cold'), /\bcallq?\b/);
      assert.equal((disasm('effects').match(/\bcallq?\b/g) || []).length, 2);
      const exe = linkExe([rt6Obj, obj], path.join(tmp, 'loop-leaf'));
      const result = runExe(exe);
      assert.equal(result.status, 0);
      assert.deepEqual(result.stdout.toString().trim().split('\n'),
        ['9223372036854775807', '-96', '63', '0', '1', '1', '2', '6']);
      for (const count of [1, 2, 3]) {
        const trap = spawnSync(exe, Array(count).fill('x'), { env: CLEAN_ENV, timeout: 15000 });
        assert.equal(trap.status, 3);
      }
    });

    await t.test('5. Multi-target cross-OS backends: win64-coff, arm64-elf & arm64-macho (identical .text words)', () => {
      const src = path.join(tmp, 'xtarget.runelle');
      const coffObj = path.join(tmp, 'xtarget_w64.obj');
      const a64Elf = path.join(tmp, 'xtarget_a64.o');
      const a64Macho = path.join(tmp, 'xtarget_a64.macho.o');
      fs.writeFileSync(src, `program
extern fn ext_sink(v: i64) -> i64
export fn compute(a: i64, b: i64, c: i64, d: i64) -> i64 {
  let x: v2f64 = v2f64_make(1.5, 2.5)
  let y: v2f64 = v2f64_splat(2.0)
  let z: v2f64 = x * y + y
  let p: v4f32 = v4f32_make(1.0f32, 2.0f32, 3.0f32, 4.0f32)
  let q: v4f32 = p * v4f32_splat(2.0f32) + v4f32_splat(1.0f32)
  let s: i64 = i64_from_f64(v2f64_hsum(z)) + i64_from_f64(f64_from_f32(v4f32_hsum(q)))
  return ext_sink(a + b + c + d + s)
}
fn main() -> i64 {
  return compute(1i64, 2i64, 3i64, 4i64)
}
`);
      runRc6(rc6_3, [src, '--target', 'win64-coff', '-o', coffObj]);
      runRc6(rc6_3, [src, '--target', 'arm64-elf', '-o', a64Elf]);
      runRc6(rc6_3, [src, '--target', 'arm64-macho', '-o', a64Macho]);

      // Win64 PE/COFF checks
      const coff = fs.readFileSync(coffObj);
      assert.equal(coff.readUInt16LE(0), 0x8664, 'COFF machine must be IMAGE_FILE_MACHINE_AMD64 (0x8664)');
      assert.equal(coff.readUInt16LE(2), 2, 'COFF must have .text and .rdata sections');
      assert.equal(coff.subarray(20, 26).toString('ascii'), '.text\0');
      assert.equal(coff.subarray(60, 67).toString('ascii'), '.rdata\0');
      const relocOff = coff.readUInt32LE(20 + 24);
      const relocCnt = coff.readUInt16LE(20 + 32);
      assert.ok(relocCnt > 0);
      for (let i = 0; i < relocCnt; i++) {
        assert.equal(coff.readUInt16LE(relocOff + i * 10 + 8), 4, 'COFF reloc must be IMAGE_REL_AMD64_REL32 (4)');
      }
      const wdis = execFileSync('objdump', ['-d', coffObj], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
      assert.match(wdis, /file format pe-x86-64/);
      assert.match(wdis, /sub\s+\$0x28,%rsp/);
      assert.match(wdis, /(%rcx|%rdx|%r8|%r9)\b/);
      assert.match(wdis, /\bud2\b/);
      assert.match(wdis, /\bmulpd\b/);
      assert.match(wdis, /\baddpd\b/);
      assert.match(wdis, /\bmulps\b/);
      assert.match(wdis, /\baddps\b/);

      // ARM64 ELF64 checks
      const elf = fs.readFileSync(a64Elf);
      assert.equal(elf.readUInt32LE(0), 0x464c457f);
      assert.equal(elf.readUInt16LE(16), 1, 'ET_REL');
      assert.equal(elf.readUInt16LE(18), 183, 'EM_AARCH64 (183)');
      const shoff = Number(elf.readBigUInt64LE(40));
      const elfTextOff = Number(elf.readBigUInt64LE(shoff + 64 + 24));
      const elfTextSz = Number(elf.readBigUInt64LE(shoff + 64 + 32));
      const elfText = elf.subarray(elfTextOff, elfTextOff + elfTextSz);
      const relaOff = Number(elf.readBigUInt64LE(shoff + 7 * 64 + 24));
      const relaSz = Number(elf.readBigUInt64LE(shoff + 7 * 64 + 32));
      const rtypes = new Set();
      for (let off = relaOff; off < relaOff + relaSz; off += 24) {
        rtypes.add(elf.readUInt32LE(off + 8));
      }
      assert.ok(rtypes.has(275), 'missing R_AARCH64_ADR_PREL_PG_HI21 (275)');
      assert.ok(rtypes.has(277), 'missing R_AARCH64_ADD_ABS_LO12_NC (277)');
      assert.ok(rtypes.has(283), 'missing R_AARCH64_CALL26 (283)');
      assert.equal(elfText.readUInt32LE(0), 0xa9bf7bfd, 'AArch64 entry stp x29, x30, [sp, #-16]!');
      assert.equal(elfText.readUInt32LE(16), 0xd65f03c0, 'AArch64 entry ret');
      assert.equal(elfText.readUInt32LE(20), 0xd2800040, 'AArch64 trap2 mov x0, #2');
      assert.equal(elfText.readUInt32LE(24), 0x94000000, 'AArch64 trap2 bl r6_abort');
      assert.equal(elfText.readUInt32LE(28), 0xd4200040, 'AArch64 trap2 brk #2');
      assert.equal(elfText.readUInt32LE(32), 0xd2800060, 'AArch64 trap3 mov x0, #3');
      assert.equal(elfText.readUInt32LE(36), 0x94000000, 'AArch64 trap3 bl r6_abort');
      assert.equal(elfText.readUInt32LE(40), 0xd4200060, 'AArch64 trap3 brk #3');
      const secHdrs = execFileSync('readelf', ['-SW', a64Elf], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
      assert.match(secHdrs, /\.note\.GNU-stack\s+PROGBITS\s+[0-9a-f]+\s+[0-9a-f]+\s+0+\s+00\s+0/, 'GNU-stack must be non-executable');

      // ARM64 Mach-O checks
      const macho = fs.readFileSync(a64Macho);
      assert.equal(macho.readUInt32LE(0), 0xfeedfacf, 'MH_MAGIC_64');
      assert.equal(macho.readUInt32LE(4), 0x0100000c, 'CPU_TYPE_ARM64');
      assert.equal(macho.readUInt32LE(16), 4, '4 load commands');
      const mTextSz = Number(macho.readBigUInt64LE(32 + 72 + 40));
      const mTextOff = macho.readUInt32LE(32 + 72 + 48);
      const machoText = macho.subarray(mTextOff, mTextOff + mTextSz);
      const lcCmds = [];
      let cmdOff = 32;
      for (let i = 0; i < 4; i++) {
        lcCmds.push(macho.readUInt32LE(cmdOff));
        cmdOff += macho.readUInt32LE(cmdOff + 4);
      }
      assert.deepEqual(lcCmds, [0x19, 0x32, 0x02, 0x0b], 'LC_SEGMENT_64, LC_BUILD_VERSION, LC_SYMTAB, LC_DYSYMTAB');
      assert.ok(macho.includes(Buffer.from('_runelle_stage6_entry\0')), 'missing _runelle_stage6_entry symbol in Mach-O');

      // Bit-identical AArch64 .text machine code words across ELF64 and Mach-O!
      assert.equal(Buffer.compare(elfText, machoText), 0, 'arm64-elf and arm64-macho .text words must be 100% bit-identical');
      t.diagnostic(`cross-OS: win64-coff=${coff.length}B (${relocCnt} relocs), arm64-elf=${elf.length}B, arm64-macho=${macho.length}B, shared AArch64 .text=${elfText.length}B IDENTICAL`);
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
