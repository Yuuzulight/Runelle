'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const STDLIB6_DIR = path.join(REPO_ROOT, 'stdlib', 'stage6');
const STAGE4_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage4');
const STAGE6_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage6');

const SKIP = process.platform !== 'linux' || process.arch !== 'x64';
const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };

const SHARED_RC6 = '/tmp/rc6_shared/rc6_3';
const SHARED_RT6_OBJ = '/tmp/rc6_shared/runtime-stage6-vheap.o';

const MODULES = ['numeric', 'complex'];

function runRc6(compiler, args) {
  return spawnSync(compiler, args, { env: CLEAN_ENV, maxBuffer: 64 << 20, timeout: 60000 });
}

function mustRunRc6(compiler, args) {
  const res = runRc6(compiler, args);
  assert.equal(
    res.status,
    0,
    `${path.basename(compiler)} ${args.join(' ')} failed (${res.status}): ${res.stderr ? res.stderr.toString('utf8') : ''}`
  );
  return res;
}

function acquireCompiler(tmp) {
  if (fs.existsSync(SHARED_RC6) && fs.existsSync(SHARED_RT6_OBJ)) {
    return { rc6: SHARED_RC6, rt6Obj: SHARED_RT6_OBJ };
  }
  const { bootstrapStage4Compilers } = require(path.join(REPO_ROOT, 'tools', 'ci', 'stage4-cross-verify.js'));
  const rt4Src = path.join(STAGE4_DIR, 'runtime-stage4.c');
  const rc4OptSrc = path.join(STAGE4_DIR, 'runellec4-opt.runelle');
  const rt6Src = path.join(STAGE6_DIR, 'runtime-stage6-vheap.c');
  const rc6SsaSrc = path.join(STAGE6_DIR, 'runellec6-ssa.runelle');
  const rc6SelfSrc = path.join(STAGE6_DIR, 'runellec6-selfhost.runelle');

  const rt4Obj = path.join(tmp, 'runtime-stage4.o');
  const rt6Obj = path.join(tmp, 'runtime-stage6-vheap.o');
  execFileSync('gcc', ['-std=c11', '-O2', '-c', rt4Src, '-o', rt4Obj], { env: CLEAN_ENV, timeout: 30000 });
  execFileSync('gcc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic', '-c', rt6Src, '-o', rt6Obj], {
    env: CLEAN_ENV,
    timeout: 30000,
  });

  const boot = bootstrapStage4Compilers(path.join(tmp, 'boot'), ['linux-x64']);
  const rc4 = boot['linux-x64'];
  const c4 = (comp, srcBuf, outObj) => {
    const r = spawnSync(comp, [], { input: srcBuf, env: CLEAN_ENV, maxBuffer: 64 << 20, timeout: 60000 });
    assert.equal(r.status, 0, `${path.basename(comp)} failed: ${r.stderr.toString('utf8')}`);
    fs.writeFileSync(outObj, r.stdout);
  };
  const rc4OptBuf = fs.readFileSync(rc4OptSrc);
  for (let i = 1; i <= 3; i++) {
    const prev = i === 1 ? rc4 : path.join(tmp, `rc4opt_${i - 1}`);
    const obj = path.join(tmp, `rc4opt_${i}.o`);
    c4(prev, rc4OptBuf, obj);
    execFileSync('gcc', ['-no-pie', obj, rt4Obj, '-o', path.join(tmp, `rc4opt_${i}`)], { env: CLEAN_ENV, timeout: 30000 });
  }
  c4(path.join(tmp, 'rc4opt_3'), fs.readFileSync(rc6SsaSrc), path.join(tmp, 's0.o'));
  const s0 = path.join(tmp, 's0');
  execFileSync('gcc', ['-no-pie', path.join(tmp, 's0.o'), rt4Obj, '-o', s0], { env: CLEAN_ENV, timeout: 30000 });
  for (let i = 1; i <= 3; i++) {
    const prev = i === 1 ? s0 : path.join(tmp, `rc6_${i - 1}`);
    const o = path.join(tmp, `rc6_${i}.o`);
    mustRunRc6(prev, [rc6SelfSrc, '-o', o]);
    execFileSync('gcc', ['-no-pie', o, rt6Obj, '-o', path.join(tmp, `rc6_${i}`)], { env: CLEAN_ENV, timeout: 30000 });
  }
  return { rc6: path.join(tmp, 'rc6_3'), rt6Obj };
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

function assertCleanElfExe(exePath) {
  const ph = execFileSync('readelf', ['-lW', exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  assert.match(ph, /GNU_STACK.* RW /, `${exePath} missing GNU_STACK RW`);
  const dyn = execFileSync('readelf', ['-d', exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  const needed = dyn.split('\n').filter((l) => l.includes('(NEEDED)'));
  assert.equal(needed.length, 1, `expected libc.so.6 only (zero libm) in ${exePath}, got: ${needed.join(', ')}`);
  assert.match(needed[0], /\[libc\.so\.6\]/);
}

function f64FromBitsStr(s) {
  const ab = new ArrayBuffer(8);
  const dv = new DataView(ab);
  dv.setBigUint64(0, BigInt(s), true);
  return dv.getFloat64(0, true);
}

test('Runelle Stage-6d Numerical Analysis & Complex64 stdlib (numeric, complex): zero-libm precision & 4-target identity', { skip: SKIP, timeout: 240000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s6-num-'));
  try {
    const { rc6, rt6Obj } = acquireCompiler(tmp);
    const modObjs = [];
    const modRmis = [];

    await t.test('1. Hygiene, 4-target compile (x64-elf, win64-coff, arm64-elf, arm64-macho), .rmi & bit-identical ARM64 .text', () => {
      const forbiddenWord = ['b', 'l', 'o', 'o', 'd'].join('');
      const forbiddenPath = '/' + 'home' + '/';
      const stage4Prefix = 'r4' + '_';
      const forbiddenRe = new RegExp(`(${forbiddenWord}|${forbiddenPath}|\\b${stage4Prefix})`, 'i');
      const stage4SymRe = new RegExp(`\\b${stage4Prefix}`);

      for (const m of MODULES) {
        const srcPath = path.join(STDLIB6_DIR, `${m}.runelle`);
        const text = fs.readFileSync(srcPath, 'utf8');
        assert.equal(forbiddenRe.test(text), false, `${m}.runelle contains forbidden pattern`);

        const objX64 = path.join(tmp, `${m}.o`);
        const rmiPath = path.join(tmp, `${m}.rmi`);
        const objWin = path.join(tmp, `${m}.win64.obj`);
        const objA64Elf = path.join(tmp, `${m}.arm64.o`);
        const objA64Macho = path.join(tmp, `${m}.macho.o`);

        mustRunRc6(rc6, [srcPath, '--lib', '--emit-rmi', rmiPath, '-o', objX64]);
        mustRunRc6(rc6, [srcPath, '--lib', '--target', 'win64-coff', '-o', objWin]);
        mustRunRc6(rc6, [srcPath, '--lib', '--target', 'arm64-elf', '-o', objA64Elf]);
        mustRunRc6(rc6, [srcPath, '--lib', '--target', 'arm64-macho', '-o', objA64Macho]);

        const rmi = fs.readFileSync(rmiPath, 'utf8');
        assert.match(rmi, /^RMI1$/m);
        assert.match(rmi, /^HASH [0-9a-f]{16}$/m);
        assert.match(rmi, new RegExp(`^MODULE s6_${m}$`, 'm'));

        const nmOut = execFileSync('nm', [objX64], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
        assert.doesNotMatch(nmOut, stage4SymRe, `${m}.o must not reference Stage-4 runtime symbols`);

        const coff = fs.readFileSync(objWin);
        assert.equal(coff.readUInt16LE(0), 0x8664, `${m}.win64.obj must be AMD64 COFF`);

        const eBuf = fs.readFileSync(objA64Elf);
        const mBuf = fs.readFileSync(objA64Macho);
        assert.equal(eBuf.readUInt16LE(18), 183, `${m}.arm64.o must be EM_AARCH64`);
        assert.equal(mBuf.readUInt32LE(0), 0xfeedfacf, `${m}.macho.o must be MH_MAGIC_64`);
        const eText = extractArm64Text('arm64-elf', eBuf);
        const mText = extractArm64Text('arm64-macho', mBuf);
        assert.ok(eText.equals(mText), `${m}: arm64-elf and arm64-macho .text must be bit-identical`);

        modObjs.push(objX64);
        modRmis.push(rmiPath);
        t.diagnostic(`${m}: x64=${fs.statSync(objX64).size}B, win64=${coff.length}B, arm64 .text=${eText.length}B IDENTICAL`);
      }
    });

    await t.test('2. Native end-to-end verification: Root Finding, Simpson/Gauss-Legendre, RK4 ODE, Cubic Splines, Horner & Complex64 + 0 leaks', () => {
      const harnessSrc = `program

extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_len(h: Handle) -> u64
extern fn r6_getf64(h: Handle, idx: u64) -> f64
extern fn r6_setf64(h: Handle, idx: u64, v: f64) -> i64
extern fn r6_f64_to_bits(v: f64) -> u64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn abs_local(x: f64) -> f64 {
  if x < 0.0 { return -x }
  return x
}

// Target functions passed as native function pointers across .rmi!
fn f_sq2(x: f64) -> f64 { return x * x - 2.0 }
fn df_sq2(x: f64) -> f64 { return 2.0 * x }
fn f_cubic(x: f64) -> f64 { return x * x * x - x - 2.0 }
fn df_cubic(x: f64) -> f64 { return 3.0 * x * x - 1.0 }
fn f_pi_integrand(x: f64) -> f64 { return 4.0 / (1.0 + x * x) }
fn f_deg9(x: f64) -> f64 {
  let x2: f64 = x * x
  let x4: f64 = x2 * x2
  return 10.0 * x4 * x4 * x
}
fn ode_exp(t: f64, y: f64) -> f64 {
  let _t: f64 = t
  return y
}
fn ode_gauss(t: f64, y: f64) -> f64 {
  return -2.0 * t * y
}
fn osc_dy0(t: f64, y0: f64, y1: f64) -> f64 {
  let _t: f64 = t
  let _y0: f64 = y0
  return y1
}
fn osc_dy1(t: f64, y0: f64, y1: f64) -> f64 {
  let _t: f64 = t
  let _y1: f64 = y1
  return -y0
}

fn test_numeric() -> i64 {
  // 1. Bisection & Newton root finding (sret RootResult)
  let rb: RootResult = bisect_root(f_sq2, 1.0, 2.0, 1.0e-13, 100i64)
  geis rb.ok == 1i64
  geis abs_local(rb.root - sqrt(2.0)) < 1.0e-12

  let rn: RootResult = newton_root(f_sq2, df_sq2, 1.5, 1.0e-14, 20i64)
  geis rn.ok == 1i64 && rn.iters <= 6i64
  geis abs_local(rn.root - sqrt(2.0)) < 1.0e-13

  let rc: RootResult = newton_root(f_cubic, df_cubic, 1.5, 1.0e-14, 30i64)
  geis rc.ok == 1i64
  geis abs_local(rc.root - 1.5213797068045676) < 1.0e-12

  // Invalid bracket & zero derivative cleanly return ok == 0
  let rbad1: RootResult = bisect_root(f_sq2, 2.0, 3.0, 1.0e-9, 50i64)
  geis rbad1.ok == 0i64
  let rbad2: RootResult = newton_root(f_sq2, df_sq2, 0.0, 1.0e-9, 20i64)
  geis rbad2.ok == 0i64

  // 2. Quadrature: Simpson & 5-point Gauss-Legendre
  let pi_simp: f64 = quad_simpson(f_pi_integrand, 0.0, 1.0, 100i64)
  let pi_gl: f64 = quad_gauss_legendre(f_pi_integrand, 0.0, 1.0, 4i64)
  let deg9_gl: f64 = quad_gauss_legendre(f_deg9, 0.0, 1.0, 1i64)
  geis abs_local(deg9_gl - 1.0) < 1.0e-14

  // 3. RK4 scalar ODEs, trajectory trace & 2D harmonic oscillator
  let e_rk4: f64 = rk4_integrate(ode_exp, 0.0, 1.0, 1.0, 100i64)
  let inv_e_rk4: f64 = rk4_integrate(ode_gauss, 0.0, 1.0, 1.0, 100i64)
  let trace: Handle = rk4_integrate_trace(ode_exp, 0.0, 1.0, 1.0, 100i64)
  geis r6_len(trace) == 101u64 * 8u64
  geis abs_local(r6_getf64(trace, 0u64) - 1.0) < 1.0e-14
  geis abs_local(r6_getf64(trace, 100u64) - e_rk4) < 1.0e-14
  r6_free(trace)

  let two_pi: f64 = 6.28318530717958647692
  let osc: OdeState2 = rk4_integrate_sys2(osc_dy0, osc_dy1, 0.0, 1.0, 0.0, two_pi, 200i64)
  geis abs_local(osc.y0 - 1.0) < 1.0e-7
  geis abs_local(osc.y1) < 1.0e-7
  geis abs_local(osc.y0 * osc.y0 + osc.y1 * osc.y1 - 1.0) < 1.0e-7

  // 4. Natural Cubic Spline on sin(x) over [0, pi] (natural BC S''(0)=S''(pi)=0 matches sin!)
  // Use c64_exp(i*x).im to sample exact sin(x) without libm!
  let n_knots: i64 = 17i64
  let xs: Handle = r6_alloc(u64(n_knots) * 8u64)
  let ys: Handle = r6_alloc(u64(n_knots) * 8u64)
  let pi: f64 = 3.14159265358979323846
  let mut i: i64 = 0i64
  while i < n_knots {
    let xk: f64 = pi * f64(i) / f64(n_knots - 1i64)
    let ez: Complex64 = c64_exp(c64_make(0.0, xk))
    r6_setf64(xs, u64(i), xk)
    r6_setf64(ys, u64(i), ez.im)
    i = i + 1i64
  }
  let sp: Handle = spline_new(xs, ys, n_knots)
  // Exact interpolation at every knot
  i = 0i64
  while i < n_knots {
    let xk: f64 = r6_getf64(xs, u64(i))
    let yk: f64 = r6_getf64(ys, u64(i))
    geis abs_local(spline_eval(sp, xk) - yk) < 1.0e-13
    i = i + 1i64
  }
  // Mid-interval value & derivative at x = pi/3 (sin = sqrt(3)/2, cos = 0.5)
  let sp_val: f64 = spline_eval(sp, pi / 3.0)
  let sp_der: f64 = spline_deriv(sp, pi / 3.0)
  geis abs_local(sp_val - sqrt(3.0) * 0.5) < 1.0e-5
  geis abs_local(sp_der - 0.5) < 1.0e-4
  spline_free(sp)
  r6_free(xs)
  r6_free(ys)

  // 2-knot linear spline
  let xs2: Handle = r6_alloc(16u64)
  let ys2: Handle = r6_alloc(16u64)
  r6_setf64(xs2, 0u64, 0.0) r6_setf64(xs2, 1u64, 4.0)
  r6_setf64(ys2, 0u64, 2.0) r6_setf64(ys2, 1u64, 10.0)
  let sp2: Handle = spline_new(xs2, ys2, 2i64)
  geis abs_local(spline_eval(sp2, 1.5) - 5.0) < 1.0e-13
  geis abs_local(spline_deriv(sp2, 1.5) - 2.0) < 1.0e-13
  spline_free(sp2)
  r6_free(xs2)
  r6_free(ys2)

  // 5. Horner polynomial evaluation & derivative: P(x) = 2 - 3x + 5x^2 - x^3 + 4x^4
  let poly: Handle = r6_alloc(40u64)
  r6_setf64(poly, 0u64, 2.0)
  r6_setf64(poly, 1u64, -3.0)
  r6_setf64(poly, 2u64, 5.0)
  r6_setf64(poly, 3u64, -1.0)
  r6_setf64(poly, 4u64, 4.0)
  // At x = 2.5: P = 2 - 7.5 + 31.25 - 15.625 + 156.25 = 166.375
  // P' = -3 + 10x - 3x^2 + 16x^3 = -3 + 25 - 18.75 + 250 = 253.25
  let pv: f64 = poly_eval(poly, 5i64, 2.5)
  let pe: PolyEval = poly_eval_deriv(poly, 5i64, 2.5)
  geis abs_local(pv - 166.375) < 1.0e-12
  geis abs_local(pe.val - 166.375) < 1.0e-12
  geis abs_local(pe.deriv - 253.25) < 1.0e-12
  r6_free(poly)

  // Print key computed f64 results for exact Node reference check
  r6_print_u64(r6_f64_to_bits(pi_simp))
  r6_print_u64(r6_f64_to_bits(pi_gl))
  r6_print_u64(r6_f64_to_bits(e_rk4))
  r6_print_u64(r6_f64_to_bits(inv_e_rk4))
  return 1i64
}

fn test_complex() -> i64 {
  let a: Complex64 = c64_make(3.0, 4.0)
  let b: Complex64 = c64_make(1.0, -2.0)
  let s: Complex64 = c64_add(a, b)
  let d: Complex64 = c64_sub(a, b)
  let m: Complex64 = c64_mul(a, b) // (3+4i)(1-2i) = 11 - 2i
  let q: Complex64 = c64_div(m, b) // back to 3 + 4i
  let cj: Complex64 = c64_conj(a)
  geis abs_local(s.re - 4.0) < 1.0e-13 && abs_local(s.im - 2.0) < 1.0e-13
  geis abs_local(d.re - 2.0) < 1.0e-13 && abs_local(d.im - 6.0) < 1.0e-13
  geis abs_local(m.re - 11.0) < 1.0e-13 && abs_local(m.im + 2.0) < 1.0e-13
  geis abs_local(q.re - 3.0) < 1.0e-13 && abs_local(q.im - 4.0) < 1.0e-13
  geis abs_local(cj.re - 3.0) < 1.0e-13 && abs_local(cj.im + 4.0) < 1.0e-13
  geis abs_local(c64_abs(a) - 5.0) < 1.0e-13

  // Overflow-safe hypot & Smith division at 1e200 scale
  let big_a: Complex64 = c64_make(1.0e200, 2.0e200)
  let big_b: Complex64 = c64_make(1.0e200, 1.0e200)
  let big_q: Complex64 = c64_div(big_a, big_b) // (1+2i)/(1+i) = 1.5 + 0.5i
  geis abs_local(big_q.re - 1.5) < 1.0e-12 && abs_local(big_q.im - 0.5) < 1.0e-12
  let big_h: f64 = c64_abs(c64_make(3.0e200, 4.0e200))
  geis abs_local(big_h - 5.0e200) < 1.0e188

  // Euler's identity: exp(i * pi) == -1 + 0i
  let pi: f64 = 3.14159265358979323846
  let euler: Complex64 = c64_exp(c64_make(0.0, pi))
  geis abs_local(euler.re + 1.0) < 1.0e-13
  geis abs_local(euler.im) < 1.0e-13

  // exp(ln(z)) round-trip in 2nd quadrant (-3 + 4i)
  let z2: Complex64 = c64_make(-3.0, 4.0)
  let rt: Complex64 = c64_exp(c64_ln(z2))
  geis abs_local(rt.re - z2.re) < 1.0e-12 && abs_local(rt.im - z2.im) < 1.0e-12

  // Principal sqrt across all quadrants
  let sq_neg1: Complex64 = c64_sqrt(c64_make(-1.0, 0.0))
  geis abs_local(sq_neg1.re) < 1.0e-14 && abs_local(sq_neg1.im - 1.0) < 1.0e-14
  let sq_34: Complex64 = c64_sqrt(c64_make(3.0, 4.0))
  geis abs_local(sq_34.re - 2.0) < 1.0e-13 && abs_local(sq_34.im - 1.0) < 1.0e-13
  let sq_m34: Complex64 = c64_sqrt(c64_make(-3.0, -4.0))
  geis abs_local(sq_m34.re - 1.0) < 1.0e-13 && abs_local(sq_m34.im + 2.0) < 1.0e-13

  // Complex power: i^i = exp(-pi/2), (1+i)^4 = -4
  let ii: Complex64 = c64_pow(c64_make(0.0, 1.0), c64_make(0.0, 1.0))
  geis abs_local(ii.im) < 1.0e-13
  let p4: Complex64 = c64_pow(c64_make(1.0, 1.0), c64_make(4.0, 0.0))
  geis abs_local(p4.re + 4.0) < 1.0e-12 && abs_local(p4.im) < 1.0e-12
  let z00: Complex64 = c64_pow(c64_make(0.0, 0.0), c64_make(0.0, 0.0))
  geis z00.re == 1.0 && z00.im == 0.0

  // Quadratic roots (sret QuadRoots)
  // 1) Real distinct: z^2 - 5z + 6 = 0 -> {3, 2}
  let qr1: QuadRoots = quad_roots_real(1.0, -5.0, 6.0)
  geis abs_local(qr1.r1_re - 3.0) < 1.0e-13 && abs_local(qr1.r1_im) < 1.0e-13
  geis abs_local(qr1.r2_re - 2.0) < 1.0e-13 && abs_local(qr1.r2_im) < 1.0e-13

  // 2) Complex conjugate: z^2 + 2z + 5 = 0 -> {-1+2i, -1-2i}
  let qr2: QuadRoots = quad_roots_real(1.0, 2.0, 5.0)
  geis abs_local(qr2.r1_re + 1.0) < 1.0e-13 && abs_local(qr2.r1_im - 2.0) < 1.0e-13
  geis abs_local(qr2.r2_re + 1.0) < 1.0e-13 && abs_local(qr2.r2_im + 2.0) < 1.0e-13

  // 3) Complex coefficients: (1+i)z^2 - (3+i)z + 2 = 0 -> verify both roots satisfy polynomial == 0
  let ca: Complex64 = c64_make(1.0, 1.0)
  let cb: Complex64 = c64_make(-3.0, -1.0)
  let cc: Complex64 = c64_make(2.0, 0.0)
  let qr3: QuadRoots = c64_quad_roots(ca, cb, cc)
  let r1: Complex64 = c64_make(qr3.r1_re, qr3.r1_im)
  let r2: Complex64 = c64_make(qr3.r2_re, qr3.r2_im)
  let res1: Complex64 = c64_add(c64_mul(ca, c64_mul(r1, r1)), c64_add(c64_mul(cb, r1), cc))
  let res2: Complex64 = c64_add(c64_mul(ca, c64_mul(r2, r2)), c64_add(c64_mul(cb, r2), cc))
  geis c64_abs(res1) < 1.0e-12 && c64_abs(res2) < 1.0e-12

  r6_print_u64(r6_f64_to_bits(ii.re))
  return 1i64
}

fn main() -> i64 {
  test_numeric()
  test_complex()
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const appSrc = path.join(tmp, 'num_app.runelle');
      const appObj = path.join(tmp, 'num_app.o');
      const appExe = path.join(tmp, 'num_app');
      fs.writeFileSync(appSrc, harnessSrc);

      const importFlags = modRmis.flatMap((r) => ['--import-rmi', r]);
      mustRunRc6(rc6, [appSrc, ...importFlags, '-o', appObj]);
      execFileSync('gcc', ['-no-pie', appObj, ...modObjs, rt6Obj, '-o', appExe], { env: CLEAN_ENV, timeout: 30000 });
      assertCleanElfExe(appExe);

      const run = spawnSync(appExe, [], { env: CLEAN_ENV, encoding: 'utf8', timeout: 20000 });
      assert.equal(run.status, 0, `num_app failed (${run.status}): ${run.stderr}`);
      const lines = run.stdout.trim().split('\n');
      assert.equal(lines.length, 6, `unexpected output:\n${run.stdout}`);

      const checks = [
        ['Simpson pi (n=100)', f64FromBitsStr(lines[0]), Math.PI, 1e-10],
        ['Gauss-Legendre pi (4 panels)', f64FromBitsStr(lines[1]), Math.PI, 1e-13],
        ['RK4 exp(1) (100 steps)', f64FromBitsStr(lines[2]), Math.E, 1e-9],
        ['RK4 exp(-1) (100 steps)', f64FromBitsStr(lines[3]), Math.exp(-1), 1e-9],
        ['Complex64 i^i = exp(-pi/2)', f64FromBitsStr(lines[4]), Math.exp(-Math.PI / 2), 1e-13],
      ];
      for (const [label, got, exp, tol] of checks) {
        const err = Math.abs(got - exp);
        assert.ok(err < tol, `${label} error too large: got=${got}, exp=${exp}, err=${err}`);
        t.diagnostic(`${label}: got=${got.toPrecision(15)} err=${err.toExponential(2)}`);
      }
      assert.equal(lines[5], '0', 'expected zero leaked vheap handles');
    });

    await t.test('3. Deterministic exit 2 safety traps on division by zero, singular quadratic & invalid spline knots', () => {
      const importFlags = modRmis.flatMap((r) => ['--import-rmi', r]);
      const trapCases = [
        ['trap_c64_div0', '', 'let z: Complex64 = c64_div(c64_make(1.0, 2.0), c64_make(0.0, 0.0))\n  return i64_from_f64(z.re)'],
        ['trap_quad_a0', '', 'let q: QuadRoots = quad_roots_real(0.0, 2.0, 1.0)\n  return i64_from_f64(q.r1_re)'],
        ['trap_spline_mono', 'extern fn r6_alloc(bytes: u64) -> Handle\nextern fn r6_free(h: Handle) -> i64\nextern fn r6_setf64(h: Handle, idx: u64, v: f64) -> i64\n', 'let x: Handle = r6_alloc(16u64)\n  let y: Handle = r6_alloc(16u64)\n  r6_setf64(x, 0u64, 2.0) r6_setf64(x, 1u64, 1.0)\n  let sp: Handle = spline_new(x, y, 2i64)\n  spline_free(sp) r6_free(x) r6_free(y)\n  return 0i64'],
        ['trap_simpson_n1', 'fn f1(x: f64) -> f64 { return x }\n', 'let v: f64 = quad_simpson(f1, 0.0, 1.0, 1i64)\n  return i64_from_f64(v)'],
      ];
      for (const [name, decls, body] of trapCases) {
        const sp = path.join(tmp, `${name}.runelle`);
        const op = path.join(tmp, `${name}.o`);
        const ep = path.join(tmp, name);
        fs.writeFileSync(sp, `program\n${decls}fn main() -> i64 {\n  ${body}\n}\n`);
        mustRunRc6(rc6, [sp, ...importFlags, '-o', op]);
        execFileSync('gcc', ['-no-pie', op, ...modObjs, rt6Obj, '-o', ep], { env: CLEAN_ENV, timeout: 30000 });
        const r = spawnSync(ep, [], { env: CLEAN_ENV, timeout: 10000 });
        assert.equal(r.status, 2, `${name} must trap with exit 2, got ${r.status}`);
      }
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
