'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const REPO_ROOT = path.resolve(__dirname, '..');
const STDLIB6_DIR = path.join(REPO_ROOT, 'stdlib', 'stage6');
const STAGE4_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage4');
const STAGE6_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage6');

const SKIP = process.platform !== 'linux' || process.arch !== 'x64';
const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };

const SHARED_RC6 = '/tmp/rc6_shared/rc6_3';
const SHARED_RT6_OBJ = '/tmp/rc6_shared/runtime-stage6-vheap.o';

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
  // Standalone CI fallback: bootstrap rc6_3 and runtime-stage6-vheap.o from repo sources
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
    const obj = path.join(tmp, `rc6_${i}.o`);
    mustRunRc6(prev, [rc6SelfSrc, '-o', obj]);
    execFileSync('gcc', ['-no-pie', obj, rt6Obj, '-o', path.join(tmp, `rc6_${i}`)], { env: CLEAN_ENV, timeout: 30000 });
  }
  return { rc6: path.join(tmp, 'rc6_3'), rt6Obj };
}

function compileAndRun(rc6, rt6Obj, tmp, name, src, extraObjs, extraRmis) {
  const srcPath = path.join(tmp, `${name}.runelle`);
  const objPath = path.join(tmp, `${name}.o`);
  const exePath = path.join(tmp, name);
  fs.writeFileSync(srcPath, src, 'utf8');
  const flags = [];
  for (const rmi of extraRmis) {
    flags.push('--import-rmi', rmi);
  }
  mustRunRc6(rc6, [srcPath, ...flags, '-o', objPath]);
  execFileSync('gcc', ['-no-pie', objPath, ...extraObjs, rt6Obj, '-Wl,-z,noexecstack', '-o', exePath], {
    env: CLEAN_ENV,
    timeout: 30000,
  });
  const res = spawnSync(exePath, [], { env: CLEAN_ENV, encoding: 'utf8', maxBuffer: 16 << 20, timeout: 30000 });
  return { res, objPath, exePath };
}

function bitsToF64(decStr) {
  const ab = new ArrayBuffer(8);
  const dv = new DataView(ab);
  dv.setBigUint64(0, BigInt(decStr), true);
  return dv.getFloat64(0, true);
}

function assertClose(actual, expected, tol, label) {
  const diff = Math.abs(actual - expected);
  assert.ok(
    Number.isFinite(actual) && diff <= tol,
    `${label}: expected ${expected} +/- ${tol}, got ${actual} (diff=${diff})`
  );
}

function crc32Buf(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let b = 0; b < 8; b++) {
      crc = (crc & 1) ? ((crc >>> 1) ^ 0xedb88320) : (crc >>> 1);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function assertCleanElfExe(exePath) {
  const ph = execFileSync('readelf', ['-lW', exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  assert.match(ph, /GNU_STACK.* RW /, `${exePath} missing GNU_STACK RW`);
  const dyn = execFileSync('readelf', ['-d', exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  const needed = dyn.split('\n').filter((l) => l.includes('(NEEDED)'));
  assert.equal(needed.length, 1, `expected libc.so.6 only in ${exePath}, got: ${needed.join(', ')}`);
  assert.match(needed[0], /\[libc\.so\.6\]/);
  const nm = execFileSync('nm', [exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  assert.doesNotMatch(nm, /\br4_/, `${exePath} must not contain any Stage-4 r4_* symbols`);
}

test('Stage-6 Media & ML stdlib: s6_tensor (SIMD), s6_math3d (sret/Mat4/Ray), s6_canvas2d (RGBA/PPM/PNG), s6_audio_dsp (Biquad/Mix/WAV)', { skip: SKIP, timeout: 240000 }, async (t) => {
  const tmpBase = '/tmp/test_s6_media_ml';
  fs.mkdirSync(tmpBase, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(tmpBase, 'run-'));

  try {
    const { rc6, rt6Obj } = acquireCompiler(tmp);

    const mods = ['tensor', 'math3d', 'canvas2d', 'audio_dsp'];
    const modObjs = {};
    const modRmis = {};

    await t.test('0. Compile all 4 Stage-6 modules via --lib --emit-rmi & verify SIMD opcodes + zero r4_*', () => {
      for (const m of mods) {
        const src = path.join(STDLIB6_DIR, `${m}.runelle`);
        const obj = path.join(tmp, `${m}.o`);
        const rmi = path.join(tmp, `${m}.rmi`);
        mustRunRc6(rc6, [src, '--lib', '--emit-rmi', rmi, '-o', obj]);
        modObjs[m] = obj;
        modRmis[m] = rmi;

        const rmiText = fs.readFileSync(rmi, 'utf8');
        assert.match(rmiText, new RegExp(`^MODULE s6_${m}$`, 'm'), `missing MODULE s6_${m} in ${m}.rmi`);
        const nm = execFileSync('nm', [obj], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
        assert.doesNotMatch(nm, /\br4_/, `${m}.o must not reference any Stage-4 r4_* symbol`);
      }

      // Confirm genuine 128-bit SSE2 SIMD codegen in tensor, math3d, and audio_dsp
      const disTensor = execFileSync('objdump', ['-d', modObjs.tensor], { encoding: 'utf8', env: CLEAN_ENV });
      for (const op of ['mulps', 'addps', 'mulpd', 'addpd']) {
        assert.match(disTensor, new RegExp(`\\b${op}\\b`), `tensor.o missing native SIMD instruction ${op}`);
      }
      const disMath3d = execFileSync('objdump', ['-d', modObjs.math3d], { encoding: 'utf8', env: CLEAN_ENV });
      assert.match(disMath3d, /\bmulpd\b/, 'math3d.o missing mulpd');
      assert.match(disMath3d, /\baddpd\b/, 'math3d.o missing addpd');
      const disDsp = execFileSync('objdump', ['-d', modObjs.audio_dsp], { encoding: 'utf8', env: CLEAN_ENV });
      assert.match(disDsp, /\bmulpd\b/, 'audio_dsp.o missing mulpd');
      assert.match(disDsp, /\baddpd\b/, 'audio_dsp.o missing addpd');
    });

    await t.test('1. s6_tensor: SIMD dot_f32/dot_f64, gemm_f32/gemm_f64, rmsnorm_f64, softmax_f64, silu_f64, q8_dot', () => {
      const app = `program
import s6_tensor

extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_set8(h: Handle, idx: u64, v: i64) -> i64
extern fn r6_setf32(h: Handle, idx: u64, v: f32) -> i64
extern fn r6_getf32(h: Handle, idx: u64) -> f32
extern fn r6_setf64(h: Handle, idx: u64, v: f64) -> i64
extern fn r6_getf64(h: Handle, idx: u64) -> f64
extern fn r6_f64_to_bits(v: f64) -> u64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn print_f64(v: f64) -> i64 {
  return r6_print_u64(r6_f64_to_bits(v))
}

fn main() -> i64 {
  // 1a. sqrt_f64 & exp_f64 accuracy
  print_f64(sqrt_f64(2.0))
  print_f64(sqrt_f64(144.0))
  print_f64(sqrt_f64(1.0e-10))
  print_f64(sqrt_f64(1.0e12))
  print_f64(exp_f64(0.0))
  print_f64(exp_f64(1.0))
  print_f64(exp_f64(-2.5))
  print_f64(exp_f64(10.0))
  print_f64(exp_f64(-800.0))

  // 1b. SIMD dot_f32 (n = 11: 2x v4f32 + 3 scalar tail)
  let a32: Handle = r6_alloc(44u64)
  let b32: Handle = r6_alloc(44u64)
  let mut i: i64 = 0i64
  while i < 11i64 {
    r6_setf32(a32, u64(i), f32(i + 1i64) * 0.5f32)
    r6_setf32(b32, u64(i), f32(11i64 - i) * 0.25f32)
    i = i + 1i64
  }
  print_f64(f64_from_f32(dot_f32(a32, b32, 11i64)))
  r6_free(a32)
  r6_free(b32)

  // 1c. SIMD dot_f64 (n = 11: 5x v2f64 + 1 scalar tail)
  let a64: Handle = r6_alloc(88u64)
  let b64: Handle = r6_alloc(88u64)
  i = 0i64
  while i < 11i64 {
    r6_setf64(a64, u64(i), f64(i + 1i64) * 1.25)
    r6_setf64(b64, u64(i), f64(i - 5i64) * 0.5)
    i = i + 1i64
  }
  print_f64(dot_f64(a64, b64, 11i64))
  r6_free(a64)
  r6_free(b64)

  // 1d. gemm_f32: (3 x 5) * (5 x 4) = (3 x 4)
  let ga32: Handle = r6_alloc(60u64)
  let gb32: Handle = r6_alloc(80u64)
  let gc32: Handle = r6_alloc(48u64)
  i = 0i64
  while i < 15i64 {
    r6_setf32(ga32, u64(i), f32(i + 1i64) * 0.5f32)
    i = i + 1i64
  }
  i = 0i64
  while i < 20i64 {
    r6_setf32(gb32, u64(i), f32((i % 7i64) - 3i64))
    i = i + 1i64
  }
  gemm_f32(ga32, gb32, gc32, 3i64, 4i64, 5i64)
  i = 0i64
  while i < 12i64 {
    print_f64(f64_from_f32(r6_getf32(gc32, u64(i))))
    i = i + 1i64
  }
  r6_free(ga32)
  r6_free(gb32)
  r6_free(gc32)

  // 1e. gemm_f64: (3 x 5) * (5 x 3) = (3 x 3)
  let ga64: Handle = r6_alloc(120u64)
  let gb64: Handle = r6_alloc(120u64)
  let gc64: Handle = r6_alloc(72u64)
  i = 0i64
  while i < 15i64 {
    r6_setf64(ga64, u64(i), f64(i + 1i64) * 0.25)
    r6_setf64(gb64, u64(i), f64(15i64 - i) * 0.5)
    i = i + 1i64
  }
  gemm_f64(ga64, gb64, gc64, 3i64, 3i64, 5i64)
  i = 0i64
  while i < 9i64 {
    print_f64(r6_getf64(gc64, u64(i)))
    i = i + 1i64
  }
  r6_free(ga64)
  r6_free(gb64)
  r6_free(gc64)

  // 1f. rmsnorm_f64
  let rx: Handle = r6_alloc(40u64)
  let rw: Handle = r6_alloc(40u64)
  let ro: Handle = r6_alloc(40u64)
  r6_setf64(rx, 0u64, 1.0)
  r6_setf64(rx, 1u64, -2.0)
  r6_setf64(rx, 2u64, 3.0)
  r6_setf64(rx, 3u64, -4.0)
  r6_setf64(rx, 4u64, 2.0)
  r6_setf64(rw, 0u64, 1.0)
  r6_setf64(rw, 1u64, 0.5)
  r6_setf64(rw, 2u64, 2.0)
  r6_setf64(rw, 3u64, 1.5)
  r6_setf64(rw, 4u64, 0.25)
  rmsnorm_f64(rx, rw, ro, 5i64, 1.0e-6)
  i = 0i64
  while i < 5i64 {
    print_f64(r6_getf64(ro, u64(i)))
    i = i + 1i64
  }
  r6_free(rx)
  r6_free(rw)
  r6_free(ro)

  // 1g. softmax_f64 (large shifted logits to verify max-shift stability)
  let sx: Handle = r6_alloc(40u64)
  let so: Handle = r6_alloc(40u64)
  r6_setf64(sx, 0u64, 1000.0)
  r6_setf64(sx, 1u64, 1001.0)
  r6_setf64(sx, 2u64, 1002.0)
  r6_setf64(sx, 3u64, 999.0)
  r6_setf64(sx, 4u64, 1000.5)
  softmax_f64(sx, so, 5i64)
  i = 0i64
  while i < 5i64 {
    print_f64(r6_getf64(so, u64(i)))
    i = i + 1i64
  }
  r6_free(sx)
  r6_free(so)

  // 1h. silu_f64
  let lx: Handle = r6_alloc(40u64)
  let lo: Handle = r6_alloc(40u64)
  r6_setf64(lx, 0u64, -100.0)
  r6_setf64(lx, 1u64, -2.0)
  r6_setf64(lx, 2u64, 0.0)
  r6_setf64(lx, 3u64, 1.5)
  r6_setf64(lx, 4u64, 5.0)
  silu_f64(lx, lo, 5i64)
  i = 0i64
  while i < 5i64 {
    print_f64(r6_getf64(lo, u64(i)))
    i = i + 1i64
  }
  r6_free(lx)
  r6_free(lo)

  // 1i. q8_dot (int8 symmetric quantization with negative & positive values)
  let qa: Handle = r6_alloc(8u64)
  let qb: Handle = r6_alloc(8u64)
  // qa = [-128, -50, -1, 0, 1, 42, 100, 127]
  r6_set8(qa, 0u64, 128i64)
  r6_set8(qa, 1u64, 206i64)
  r6_set8(qa, 2u64, 255i64)
  r6_set8(qa, 3u64, 0i64)
  r6_set8(qa, 4u64, 1i64)
  r6_set8(qa, 5u64, 42i64)
  r6_set8(qa, 6u64, 100i64)
  r6_set8(qa, 7u64, 127i64)
  // qb = [10, -20, 127, 55, -128, 3, -5, 2]
  r6_set8(qb, 0u64, 10i64)
  r6_set8(qb, 1u64, 236i64)
  r6_set8(qb, 2u64, 127i64)
  r6_set8(qb, 3u64, 55i64)
  r6_set8(qb, 4u64, 128i64)
  r6_set8(qb, 5u64, 3i64)
  r6_set8(qb, 6u64, 251i64)
  r6_set8(qb, 7u64, 2i64)
  print_f64(q8_dot(qa, 0.025, qb, 0.0125, 8i64))
  r6_free(qa)
  r6_free(qb)

  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'test_tensor', app, [modObjs.tensor], [modRmis.tensor]);
      assert.equal(res.status, 0, `test_tensor failed (${res.status}): ${res.stderr}`);
      const lines = res.stdout.trim().split('\n');
      let idx = 0;
      const nextF64 = () => bitsToF64(lines[idx++]);

      // 1a. sqrt & exp
      assertClose(nextF64(), Math.sqrt(2.0), 1e-14, 'sqrt(2)');
      assertClose(nextF64(), 12.0, 1e-14, 'sqrt(144)');
      assertClose(nextF64(), 1e-5, 1e-17, 'sqrt(1e-10)');
      assertClose(nextF64(), 1e6, 1e-8, 'sqrt(1e12)');
      assertClose(nextF64(), 1.0, 1e-15, 'exp(0)');
      assertClose(nextF64(), Math.E, 1e-14, 'exp(1)');
      assertClose(nextF64(), Math.exp(-2.5), 1e-14, 'exp(-2.5)');
      assertClose(nextF64(), Math.exp(10.0), 1e-9, 'exp(10)');
      assert.equal(nextF64(), 0.0, 'exp(-800) must underflow cleanly to 0');

      // 1b. dot_f32
      let refDot32 = 0;
      for (let i = 0; i < 11; i++) refDot32 += (i + 1) * 0.5 * ((11 - i) * 0.25);
      assertClose(nextF64(), refDot32, 1e-4, 'dot_f32');

      // 1c. dot_f64
      let refDot64 = 0;
      for (let i = 0; i < 11; i++) refDot64 += (i + 1) * 1.25 * ((i - 5) * 0.5);
      assertClose(nextF64(), refDot64, 1e-12, 'dot_f64');

      // 1d. gemm_f32 (3x5 * 5x4)
      const A32 = Array.from({ length: 15 }, (_, k) => (k + 1) * 0.5);
      const B32 = Array.from({ length: 20 }, (_, k) => (k % 7) - 3);
      for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 4; c++) {
          let s = 0;
          for (let p = 0; p < 5; p++) s += A32[r * 5 + p] * B32[p * 4 + c];
          assertClose(nextF64(), s, 1e-4, `gemm_f32[${r},${c}]`);
        }
      }

      // 1e. gemm_f64 (3x5 * 5x3)
      const A64 = Array.from({ length: 15 }, (_, k) => (k + 1) * 0.25);
      const B64 = Array.from({ length: 15 }, (_, k) => (15 - k) * 0.5);
      for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 3; c++) {
          let s = 0;
          for (let p = 0; p < 5; p++) s += A64[r * 5 + p] * B64[p * 3 + c];
          assertClose(nextF64(), s, 1e-12, `gemm_f64[${r},${c}]`);
        }
      }

      // 1f. rmsnorm_f64
      const rx = [1.0, -2.0, 3.0, -4.0, 2.0];
      const rw = [1.0, 0.5, 2.0, 1.5, 0.25];
      const meanSq = rx.reduce((acc, v) => acc + v * v, 0) / rx.length;
      const invRms = 1.0 / Math.sqrt(meanSq + 1e-6);
      for (let i = 0; i < 5; i++) {
        assertClose(nextF64(), rx[i] * invRms * rw[i], 1e-12, `rmsnorm[${i}]`);
      }

      // 1g. softmax_f64
      const logits = [1000.0, 1001.0, 1002.0, 999.0, 1000.5];
      const maxL = Math.max(...logits);
      const exps = logits.map((v) => Math.exp(v - maxL));
      const sumE = exps.reduce((a, b) => a + b, 0);
      const probs = [];
      for (let i = 0; i < 5; i++) {
        const p = nextF64();
        probs.push(p);
        assertClose(p, exps[i] / sumE, 1e-12, `softmax[${i}]`);
      }
      assertClose(probs.reduce((a, b) => a + b, 0), 1.0, 1e-6, 'softmax sum');

      // 1h. silu_f64
      const siluIn = [-100.0, -2.0, 0.0, 1.5, 5.0];
      for (let i = 0; i < 5; i++) {
        const x = siluIn[i];
        const expected = x / (1.0 + Math.exp(-x));
        assertClose(nextF64(), expected, 1e-12, `silu[${i}]`);
      }

      // 1i. q8_dot
      const qaRef = [-128, -50, -1, 0, 1, 42, 100, 127];
      const qbRef = [10, -20, 127, 55, -128, 3, -5, 2];
      let qAcc = 0;
      for (let i = 0; i < 8; i++) qAcc += qaRef[i] * qbRef[i];
      assertClose(nextF64(), qAcc * 0.025 * 0.0125, 1e-12, 'q8_dot');

      // Live handles == 0
      assert.equal(lines[idx++], '0', 's6_tensor leaked vheap handles');
      assert.equal(idx, lines.length);
    });

    await t.test('2. s6_math3d: Vec3/Vec4/Quat sret transforms, Mat4 & ray-sphere / ray-AABB hits', () => {
      const app = `program
import s6_math3d

extern fn r6_f64_to_bits(v: f64) -> u64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

const PI_HALF: f64 = 1.5707963267948966

fn pf(v: f64) -> i64 {
  return r6_print_u64(r6_f64_to_bits(v))
}

fn main() -> i64 {
  // Vec3 ops
  let a: Vec3 = vec3_new(1.0, 2.0, 3.0)
  let b: Vec3 = vec3_new(4.0, -5.0, 6.0)
  let add: Vec3 = vec3_add(a, b)
  let sub: Vec3 = vec3_sub(b, a)
  let scl: Vec3 = vec3_scale(a, 2.5)
  pf(add.x) pf(add.y) pf(add.z)
  pf(sub.x) pf(sub.y) pf(sub.z)
  pf(scl.x) pf(scl.y) pf(scl.z)
  pf(vec3_dot(a, b))

  let cx: Vec3 = vec3_cross(vec3_new(1.0, 0.0, 0.0), vec3_new(0.0, 1.0, 0.0))
  pf(cx.x) pf(cx.y) pf(cx.z)

  let v3412: Vec3 = vec3_new(3.0, 4.0, 12.0)
  pf(vec3_len(v3412))
  let vn: Vec3 = vec3_normalize(v3412)
  pf(vec3_len(vn))

  // Quat: 90 deg Z rotation composed twice = 180 deg Z rotation
  let q90: Quat = quat_from_axis_angle(vec3_new(0.0, 0.0, 1.0), PI_HALF)
  let q180: Quat = quat_normalize(quat_mul(q90, q90))
  let r90: Vec3 = quat_rotate_vec3(q90, vec3_new(1.0, 0.0, 0.0))
  let r180: Vec3 = quat_rotate_vec3(q180, vec3_new(1.0, 0.0, 0.0))
  pf(r90.x) pf(r90.y) pf(r90.z)
  pf(r180.x) pf(r180.y) pf(r180.z)

  // Mat4: T(10, -5, 2) * S(2, 3, 4) * (1, 2, 3, 1) = (12, 1, 14, 1)
  let mi: Handle = mat4_identity()
  let mt: Handle = mat4_translate(10.0, -5.0, 2.0)
  let ms: Handle = mat4_scale(2.0, 3.0, 4.0)
  let mts: Handle = mat4_mul(mt, ms)
  let mfull: Handle = mat4_mul(mi, mts)
  let p_out: Vec4 = mat4_transform_vec4(mfull, vec4_new(1.0, 2.0, 3.0, 1.0))
  pf(p_out.x) pf(p_out.y) pf(p_out.z) pf(p_out.w)
  mat4_free(mi)
  mat4_free(mt)
  mat4_free(ms)
  mat4_free(mts)
  mat4_free(mfull)

  // Mat4 perspective (fov = 90 deg, aspect = 2.0, near = 0.1, far = 100.0)
  let mp: Handle = mat4_perspective(PI_HALF, 2.0, 0.1, 100.0)
  let p_near: Vec4 = mat4_transform_vec4(mp, vec4_new(0.0, 0.0, -0.1, 1.0))
  let p_far: Vec4 = mat4_transform_vec4(mp, vec4_new(0.0, 0.0, -100.0, 1.0))
  let p_mid: Vec4 = mat4_transform_vec4(mp, vec4_new(2.0, 1.0, -2.0, 1.0))
  pf(p_near.z / p_near.w)
  pf(p_far.z / p_far.w)
  pf(p_mid.x / p_mid.w)
  pf(p_mid.y / p_mid.w)
  mat4_free(mp)

  // Ray-Sphere hits
  let sp_c: Vec3 = vec3_new(0.0, 0.0, 0.0)
  pf(ray_sphere_hit(vec3_new(0.0, 0.0, -5.0), vec3_new(0.0, 0.0, 1.0), sp_c, 1.0))
  pf(ray_sphere_hit(vec3_new(0.0, 2.0, -5.0), vec3_new(0.0, 0.0, 1.0), sp_c, 1.0))
  pf(ray_sphere_hit(vec3_new(0.0, 0.0, 5.0), vec3_new(0.0, 0.0, 1.0), sp_c, 1.0))
  pf(ray_sphere_hit(vec3_new(0.0, 0.0, 0.0), vec3_new(0.0, 0.0, 1.0), sp_c, 2.0))

  // Ray-AABB hits (incl. zero-axis direction & diagonal)
  let bmin: Vec3 = vec3_new(0.0, 0.0, 0.0)
  let bmax: Vec3 = vec3_new(2.0, 2.0, 2.0)
  pf(ray_aabb_hit(vec3_new(-3.0, 0.5, 0.5), vec3_new(1.0, 0.0, 0.0), bmin, bmax))
  pf(ray_aabb_hit(vec3_new(-1.0, -1.0, -1.0), vec3_new(1.0, 1.0, 1.0), vec3_new(1.0, 1.0, 1.0), vec3_new(3.0, 3.0, 3.0)))
  pf(ray_aabb_hit(vec3_new(-3.0, 5.0, 0.5), vec3_new(1.0, 0.0, 0.0), bmin, bmax))
  pf(ray_aabb_hit(vec3_new(5.0, 0.5, 0.5), vec3_new(1.0, 0.0, 0.0), bmin, bmax))

  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'test_math3d', app, [modObjs.math3d], [modRmis.math3d]);
      assert.equal(res.status, 0, `test_math3d failed (${res.status}): ${res.stderr}`);
      const lines = res.stdout.trim().split('\n');
      let idx = 0;
      const nf = () => bitsToF64(lines[idx++]);

      // Vec3
      assertClose(nf(), 5.0, 1e-12, 'add.x');
      assertClose(nf(), -3.0, 1e-12, 'add.y');
      assertClose(nf(), 9.0, 1e-12, 'add.z');
      assertClose(nf(), 3.0, 1e-12, 'sub.x');
      assertClose(nf(), -7.0, 1e-12, 'sub.y');
      assertClose(nf(), 3.0, 1e-12, 'sub.z');
      assertClose(nf(), 2.5, 1e-12, 'scl.x');
      assertClose(nf(), 5.0, 1e-12, 'scl.y');
      assertClose(nf(), 7.5, 1e-12, 'scl.z');
      assertClose(nf(), 12.0, 1e-12, 'dot');
      assertClose(nf(), 0.0, 1e-12, 'cross.x');
      assertClose(nf(), 0.0, 1e-12, 'cross.y');
      assertClose(nf(), 1.0, 1e-12, 'cross.z');
      assertClose(nf(), 13.0, 1e-12, 'vec3_len');
      assertClose(nf(), 1.0, 1e-12, 'vec3_normalize len');

      // Quat
      assertClose(nf(), 0.0, 1e-12, 'r90.x');
      assertClose(nf(), 1.0, 1e-12, 'r90.y');
      assertClose(nf(), 0.0, 1e-12, 'r90.z');
      assertClose(nf(), -1.0, 1e-12, 'r180.x');
      assertClose(nf(), 0.0, 1e-12, 'r180.y');
      assertClose(nf(), 0.0, 1e-12, 'r180.z');

      // Mat4 TRS
      assertClose(nf(), 12.0, 1e-12, 'p_out.x');
      assertClose(nf(), 1.0, 1e-12, 'p_out.y');
      assertClose(nf(), 14.0, 1e-12, 'p_out.z');
      assertClose(nf(), 1.0, 1e-12, 'p_out.w');

      // Perspective NDC (fov=90deg -> f=1.0, aspect=2.0 -> f/aspect=0.5)
      assertClose(nf(), -1.0, 1e-12, 'near NDC z');
      assertClose(nf(), 1.0, 1e-12, 'far NDC z');
      assertClose(nf(), 0.5, 1e-12, 'mid NDC x');
      assertClose(nf(), 0.5, 1e-12, 'mid NDC y');

      // Ray-sphere
      assertClose(nf(), 4.0, 1e-12, 'sphere hit');
      assertClose(nf(), -1.0, 1e-12, 'sphere miss');
      assertClose(nf(), -1.0, 1e-12, 'sphere behind');
      assertClose(nf(), 2.0, 1e-12, 'sphere inside');

      // Ray-AABB
      assertClose(nf(), 3.0, 1e-12, 'aabb axis hit');
      assertClose(nf(), 2.0, 1e-12, 'aabb diagonal hit');
      assertClose(nf(), -1.0, 1e-12, 'aabb miss');
      assertClose(nf(), -1.0, 1e-12, 'aabb behind');

      assert.equal(lines[idx++], '0', 's6_math3d leaked vheap handles');
      assert.equal(idx, lines.length);
    });

    await t.test('3. s6_canvas2d: RGBA8 drawing, alpha blending, PPM P6 & RFC 2083 PNG (CRCs + zlib inflate)', () => {
      const ppmPath = path.join(tmp, 'out.ppm');
      const pngPath = path.join(tmp, 'out.png');
      const bigPngPath = path.join(tmp, 'big.png');

      const app = `program
import s6_canvas2d

extern fn r6_free(h: Handle) -> i64
extern fn r6_file_write(path_h: Handle, data_h: Handle) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn main() -> i64 {
  let c: Handle = canvas_new(32i64, 24i64)
  let bg: u64 = canvas_rgba(16i64, 24i64, 32i64, 255i64)
  let red: u64 = canvas_rgba(255i64, 0i64, 0i64, 255i64)
  let green: u64 = canvas_rgba(0i64, 255i64, 0i64, 255i64)
  let blue: u64 = canvas_rgba(0i64, 0i64, 255i64, 255i64)
  let half_white: u64 = canvas_rgba(255i64, 255i64, 255i64, 128i64)

  canvas_clear(c, bg)
  canvas_fill_rect(c, 2i64, 2i64, 10i64, 8i64, red)
  canvas_draw_line(c, 0i64, 0i64, 31i64, 23i64, green)
  canvas_fill_circle(c, 22i64, 14i64, 5i64, blue)
  canvas_put_pixel(c, 30i64, 1i64, canvas_rgba(11i64, 22i64, 33i64, 200i64))
  // Out-of-bounds put/get must clip safely without trapping
  canvas_put_pixel(c, -1i64, 0i64, red)
  canvas_put_pixel(c, 99i64, 99i64, red)
  canvas_alpha_blend_pixel(c, 4i64, 8i64, half_white)

  r6_print_i64(canvas_width(c))
  r6_print_i64(canvas_height(c))
  r6_print_u64(canvas_get_pixel(c, 0i64, 23i64))  // bg
  r6_print_u64(canvas_get_pixel(c, 3i64, 8i64))   // red rect
  r6_print_u64(canvas_get_pixel(c, 0i64, 0i64))   // green line start
  r6_print_u64(canvas_get_pixel(c, 31i64, 23i64)) // green line end
  r6_print_u64(canvas_get_pixel(c, 22i64, 14i64)) // blue circle center
  r6_print_u64(canvas_get_pixel(c, 4i64, 8i64))   // alpha-blended red + 50% white
  r6_print_u64(canvas_get_pixel(c, 30i64, 1i64))  // custom pixel
  r6_print_u64(canvas_get_pixel(c, -5i64, 0i64))  // OOB -> 0

  let ppm: Handle = canvas_encode_ppm(c)
  let p_ppm: str = "${ppmPath}"
  r6_file_write(p_ppm, ppm)
  r6_free(p_ppm)
  r6_free(ppm)

  let png: Handle = canvas_encode_png(c)
  let p_png: str = "${pngPath}"
  r6_file_write(p_png, png)
  r6_free(p_png)
  r6_free(png)
  canvas_free(c)

  // Multi-block DEFLATE PNG (>65535 raw scanline bytes: 150 * (1 + 150*4) = 90150 bytes)
  let big: Handle = canvas_new(150i64, 150i64)
  canvas_clear(big, canvas_rgba(40i64, 80i64, 120i64, 255i64))
  canvas_fill_rect(big, 10i64, 10i64, 50i64, 50i64, canvas_rgba(250i64, 180i64, 60i64, 255i64))
  let big_png: Handle = canvas_encode_png(big)
  let p_big: str = "${bigPngPath}"
  r6_file_write(p_big, big_png)
  r6_free(p_big)
  r6_free(big_png)
  canvas_free(big)

  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'test_canvas2d', app, [modObjs.canvas2d], [modRmis.canvas2d]);
      assert.equal(res.status, 0, `test_canvas2d failed (${res.status}): ${res.stderr}`);
      const lines = res.stdout.trim().split('\n');
      const pack = (r, g, b, a) => (((BigInt(r) << 24n) | (BigInt(g) << 16n) | (BigInt(b) << 8n) | BigInt(a))).toString();

      assert.deepEqual(lines, [
        '32',
        '24',
        pack(16, 24, 32, 255),
        pack(255, 0, 0, 255),
        pack(0, 255, 0, 255),
        pack(0, 255, 0, 255),
        pack(0, 0, 255, 255),
        pack(255, 128, 128, 255), // (255*128 + 0*127 + 127)/255 = 128
        pack(11, 22, 33, 200),
        '0',
        '0', // zero leaked handles
      ]);

      // Verify P6 binary PPM
      const ppm = fs.readFileSync(ppmPath);
      const ppmHdr = Buffer.from('P6\n32 24\n255\n', 'ascii');
      assert.equal(Buffer.compare(ppm.subarray(0, ppmHdr.length), ppmHdr), 0, 'invalid PPM P6 header');
      assert.equal(ppm.length, ppmHdr.length + 32 * 24 * 3, 'invalid PPM length');
      const ppmPx = (x, y) => {
        const off = ppmHdr.length + (y * 32 + x) * 3;
        return [ppm[off], ppm[off + 1], ppm[off + 2]];
      };
      assert.deepEqual(ppmPx(0, 23), [16, 24, 32]);
      assert.deepEqual(ppmPx(3, 8), [255, 0, 0]);
      assert.deepEqual(ppmPx(4, 8), [255, 128, 128]);
      assert.deepEqual(ppmPx(22, 14), [0, 0, 255]);
      assert.deepEqual(ppmPx(31, 23), [0, 255, 0]);

      // Helper to fully parse & verify PNG (magic, IHDR, IDAT, IEND, CRCs, zlib inflateSync)
      function parseAndVerifyPng(buf, expectedW, expectedH) {
        const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        assert.equal(Buffer.compare(buf.subarray(0, 8), sig), 0, 'invalid PNG signature');
        let off = 8;
        const chunks = [];
        while (off < buf.length) {
          const len = buf.readUInt32BE(off);
          const type = buf.subarray(off + 4, off + 8).toString('ascii');
          const data = buf.subarray(off + 8, off + 8 + len);
          const storedCrc = buf.readUInt32BE(off + 8 + len);
          const calcCrc = crc32Buf(buf.subarray(off + 4, off + 8 + len));
          assert.equal(storedCrc, calcCrc, `CRC32 mismatch on chunk ${type}`);
          chunks.push({ type, len, data });
          off += 12 + len;
        }
        assert.equal(off, buf.length, 'trailing bytes after PNG chunks');
        assert.deepEqual(chunks.map((c) => c.type), ['IHDR', 'IDAT', 'IEND']);

        const ihdr = chunks[0].data;
        assert.equal(ihdr.length, 13);
        assert.equal(ihdr.readUInt32BE(0), expectedW);
        assert.equal(ihdr.readUInt32BE(4), expectedH);
        assert.equal(ihdr[8], 8, 'bit depth must be 8');
        assert.equal(ihdr[9], 6, 'color type must be 6 (RGBA)');
        assert.equal(ihdr[10], 0);
        assert.equal(ihdr[11], 0);
        assert.equal(ihdr[12], 0);
        assert.equal(chunks[2].len, 0, 'IEND must be 0 bytes');

        // Inflate IDAT via Node's real zlib decoder (verifies zlib header, DEFLATE blocks & Adler32!)
        const raw = zlib.inflateSync(chunks[1].data);
        const rowStride = 1 + expectedW * 4;
        assert.equal(raw.length, expectedH * rowStride, 'unexpected inflated scanline length');
        for (let y = 0; y < expectedH; y++) {
          assert.equal(raw[y * rowStride], 0, `row ${y} filter byte must be 0`);
        }
        return (x, y) => {
          const p = y * rowStride + 1 + x * 4;
          return [raw[p], raw[p + 1], raw[p + 2], raw[p + 3]];
        };
      }

      const px = parseAndVerifyPng(fs.readFileSync(pngPath), 32, 24);
      assert.deepEqual(px(0, 23), [16, 24, 32, 255]);
      assert.deepEqual(px(3, 8), [255, 0, 0, 255]);
      assert.deepEqual(px(4, 8), [255, 128, 128, 255]);
      assert.deepEqual(px(22, 14), [0, 0, 255, 255]);
      assert.deepEqual(px(30, 1), [11, 22, 33, 200]);
      assert.deepEqual(px(31, 23), [0, 255, 0, 255]);

      // Verify multi-block (>64 KiB) PNG decodes cleanly via zlib.inflateSync
      const bigPx = parseAndVerifyPng(fs.readFileSync(bigPngPath), 150, 150);
      assert.deepEqual(bigPx(0, 0), [40, 80, 120, 255]);
      assert.deepEqual(bigPx(25, 25), [250, 180, 60, 255]);
      assert.deepEqual(bigPx(149, 149), [40, 80, 120, 255]);
    });

    await t.test('4. s6_audio_dsp: sin/cos, sine RMS (~amp/sqrt(2)), biquad lowpass attenuation, stereo pan & RIFF/WAVE PCM16', () => {
      const wavPath = path.join(tmp, 'tone440.wav');
      const app = `program
import s6_audio_dsp

extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_getf64(h: Handle, idx: u64) -> f64
extern fn r6_file_write(path_h: Handle, data_h: Handle) -> i64
extern fn r6_f64_to_bits(v: f64) -> u64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn pf(v: f64) -> i64 {
  return r6_print_u64(r6_f64_to_bits(v))
}

fn main() -> i64 {
  // 4a. sin_f64 & cos_f64 across quadrants & large/negative angles
  pf(sin_f64(0.0))
  pf(sin_f64(0.5235987755982989))
  pf(sin_f64(1.5707963267948966))
  pf(sin_f64(-100.0))
  pf(cos_f64(0.0))
  pf(cos_f64(3.1415926535897932))
  pf(cos_f64(100.0))

  // 4b. Sine oscillator (4800 samples @ 48kHz, 440Hz = exact 44 cycles, amp = 0.8)
  let n: i64 = 4800i64
  let s440: Handle = r6_alloc(u64(n) * 8u64)
  dsp_gen_sine(s440, n, 440.0, 48000.0, 0.8)
  pf(dsp_rms_f64(s440, n))

  // 4c. Biquad lowpass @ 1000Hz (Q = 1/sqrt(2)): pass 200Hz, attenuate 8000Hz
  let coeffs: Handle = r6_alloc(40u64)
  dsp_biquad_lowpass_coeffs(coeffs, 1000.0, 48000.0, 0.7071067811865476)
  let b0: f64 = r6_getf64(coeffs, 0u64)
  let b1: f64 = r6_getf64(coeffs, 1u64)
  let b2: f64 = r6_getf64(coeffs, 2u64)
  let a1: f64 = r6_getf64(coeffs, 3u64)
  let a2: f64 = r6_getf64(coeffs, 4u64)
  r6_free(coeffs)

  let lo_in: Handle = r6_alloc(u64(n) * 8u64)
  let lo_out: Handle = r6_alloc(u64(n) * 8u64)
  dsp_gen_sine(lo_in, n, 200.0, 48000.0, 0.8)
  dsp_biquad_process(lo_in, lo_out, n, b0, b1, b2, a1, a2)
  pf(dsp_rms_f64(lo_in, n))
  pf(dsp_rms_f64(lo_out, n))
  r6_free(lo_in)
  r6_free(lo_out)

  let hi_in: Handle = r6_alloc(u64(n) * 8u64)
  let hi_out: Handle = r6_alloc(u64(n) * 8u64)
  dsp_gen_sine(hi_in, n, 8000.0, 48000.0, 0.8)
  dsp_biquad_process(hi_in, hi_out, n, b0, b1, b2, a1, a2)
  pf(dsp_rms_f64(hi_in, n))
  pf(dsp_rms_f64(hi_out, n))
  r6_free(hi_in)
  r6_free(hi_out)

  // 4d. Constant-power stereo mixer (center pan = 0.0 and hard-left pan = -1.0)
  let out_l: Handle = r6_alloc(u64(n) * 8u64)
  let out_r: Handle = r6_alloc(u64(n) * 8u64)
  dsp_mix_stereo(s440, out_l, out_r, n, 1.0, 0.0)
  pf(dsp_rms_f64(out_l, n))
  pf(dsp_rms_f64(out_r, n))
  r6_free(out_l)
  r6_free(out_r)

  let hl_l: Handle = r6_alloc(u64(n) * 8u64)
  let hl_r: Handle = r6_alloc(u64(n) * 8u64)
  dsp_mix_stereo(s440, hl_l, hl_r, n, 0.5, -1.0)
  pf(dsp_rms_f64(hl_l, n))
  pf(dsp_rms_f64(hl_r, n))
  r6_free(hl_l)
  r6_free(hl_r)

  // 4e. Encode RIFF/WAVE PCM16
  let wav: Handle = dsp_encode_wav_pcm16(s440, n, 48000i64)
  let p_wav: str = "${wavPath}"
  r6_file_write(p_wav, wav)
  r6_free(p_wav)
  r6_free(wav)
  r6_free(s440)

  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'test_audio_dsp', app, [modObjs.audio_dsp], [modRmis.audio_dsp]);
      assert.equal(res.status, 0, `test_audio_dsp failed (${res.status}): ${res.stderr}`);
      const lines = res.stdout.trim().split('\n');
      let idx = 0;
      const nf = () => bitsToF64(lines[idx++]);

      // 4a. trig
      assertClose(nf(), 0.0, 1e-14, 'sin(0)');
      assertClose(nf(), 0.5, 1e-14, 'sin(pi/6)');
      assertClose(nf(), 1.0, 1e-14, 'sin(pi/2)');
      assertClose(nf(), Math.sin(-100.0), 1e-12, 'sin(-100)');
      assertClose(nf(), 1.0, 1e-14, 'cos(0)');
      assertClose(nf(), -1.0, 1e-14, 'cos(pi)');
      assertClose(nf(), Math.cos(100.0), 1e-12, 'cos(100)');

      // 4b. sine RMS == amp / sqrt(2)
      const expectedRms = 0.8 / Math.sqrt(2.0);
      const rms440 = nf();
      assertClose(rms440, expectedRms, 1e-6, '440Hz sine RMS');

      // 4c. biquad lowpass passband vs stopband
      const loInRms = nf();
      const loOutRms = nf();
      const hiInRms = nf();
      const hiOutRms = nf();
      assertClose(loInRms, expectedRms, 1e-5, '200Hz input RMS');
      assert.ok(loOutRms / loInRms > 0.95, `200Hz passband gain too low: ${(loOutRms / loInRms).toFixed(4)}`);
      assertClose(hiInRms, expectedRms, 1e-5, '8000Hz input RMS');
      assert.ok(hiOutRms / hiInRms < 0.03, `8000Hz stopband attenuation insufficient: ${(hiOutRms / hiInRms).toFixed(4)}`);

      // 4d. stereo constant-power mixer
      const centerL = nf();
      const centerR = nf();
      assertClose(centerL, expectedRms / Math.sqrt(2.0), 1e-6, 'center pan L');
      assertClose(centerR, expectedRms / Math.sqrt(2.0), 1e-6, 'center pan R');
      assertClose(centerL * centerL + centerR * centerR, expectedRms * expectedRms, 1e-6, 'constant power law');
      const hardL = nf();
      const hardR = nf();
      assertClose(hardL, 0.5 * expectedRms, 1e-6, 'hard-left L');
      assertClose(hardR, 0.0, 1e-12, 'hard-left R');

      assert.equal(lines[idx++], '0', 's6_audio_dsp leaked vheap handles');
      assert.equal(idx, lines.length);

      // 4e. Verify RIFF/WAVE header + PCM16 sample count & decoded RMS
      const wav = fs.readFileSync(wavPath);
      const nSamples = 4800;
      const expectedDataBytes = nSamples * 2;
      assert.equal(wav.length, 44 + expectedDataBytes, 'WAV file size mismatch');
      assert.equal(wav.subarray(0, 4).toString('ascii'), 'RIFF');
      assert.equal(wav.readUInt32LE(4), 36 + expectedDataBytes);
      assert.equal(wav.subarray(8, 12).toString('ascii'), 'WAVE');
      assert.equal(wav.subarray(12, 16).toString('ascii'), 'fmt ');
      assert.equal(wav.readUInt32LE(16), 16, 'PCM fmt chunk size');
      assert.equal(wav.readUInt16LE(20), 1, 'AudioFormat PCM=1');
      assert.equal(wav.readUInt16LE(22), 1, 'NumChannels=1');
      assert.equal(wav.readUInt32LE(24), 48000, 'SampleRate=48000');
      assert.equal(wav.readUInt32LE(28), 96000, 'ByteRate=96000');
      assert.equal(wav.readUInt16LE(32), 2, 'BlockAlign=2');
      assert.equal(wav.readUInt16LE(34), 16, 'BitsPerSample=16');
      assert.equal(wav.subarray(36, 40).toString('ascii'), 'data');
      assert.equal(wav.readUInt32LE(40), expectedDataBytes, 'Subchunk2Size');

      assert.equal(wav.readInt16LE(44), 0, 'sample 0 must be 0');
      let sumSq = 0;
      let peak = 0;
      for (let i = 0; i < nSamples; i++) {
        const s = wav.readInt16LE(44 + i * 2);
        const norm = s / 32767.0;
        sumSq += norm * norm;
        if (Math.abs(s) > peak) peak = Math.abs(s);
      }
      assertClose(Math.sqrt(sumSq / nSamples), expectedRms, 1e-4, 'decoded WAV PCM16 RMS');
      assert.ok(Math.abs(peak - Math.round(0.8 * 32767)) <= 2, `unexpected WAV PCM16 peak: ${peak}`);
    });

    await t.test('5. Multi-module combined link (all 4 modules together) + ELF hygiene', () => {
      const app = `program
import s6_tensor
import s6_math3d
import s6_canvas2d
import s6_audio_dsp

extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_len(h: Handle) -> u64
extern fn r6_setf64(h: Handle, idx: u64, v: f64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn main() -> i64 {
  let v: Handle = r6_alloc(32u64)
  r6_setf64(v, 0u64, 1.0)
  r6_setf64(v, 1u64, 2.0)
  r6_setf64(v, 2u64, 3.0)
  r6_setf64(v, 3u64, 4.0)
  let d: f64 = dot_f64(v, v, 4i64)
  r6_free(v)

  let t_hit: f64 = ray_sphere_hit(vec3_new(0.0, 0.0, -5.0), vec3_new(0.0, 0.0, 1.0), vec3_new(0.0, 0.0, 0.0), 1.0)
  let c: Handle = canvas_new(4i64, 4i64)
  canvas_clear(c, canvas_rgba(10i64, 20i64, 30i64, 255i64))
  let png: Handle = canvas_encode_png(c)
  let png_len: u64 = r6_len(png)
  r6_free(png)
  canvas_free(c)

  let audio: Handle = r6_alloc(128u64)
  dsp_gen_sine(audio, 16i64, 1000.0, 16000.0, 0.5)
  let wav: Handle = dsp_encode_wav_pcm16(audio, 16i64, 16000i64)
  let wav_len: u64 = r6_len(wav)
  r6_free(wav)
  r6_free(audio)

  r6_print_u64(u64(i64_from_f64(d + t_hit)))
  r6_print_u64(png_len)
  r6_print_u64(wav_len)
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const allObjs = mods.map((m) => modObjs[m]);
      const allRmis = mods.map((m) => modRmis[m]);
      const { res, exePath } = compileAndRun(rc6, rt6Obj, tmp, 'test_combined', app, allObjs, allRmis);
      assert.equal(res.status, 0, `test_combined failed (${res.status}): ${res.stderr}`);
      assertCleanElfExe(exePath);
      assert.deepEqual(res.stdout.trim().split('\n'), [
        '34',  // dot([1,2,3,4]) = 30 + ray_sphere_hit = 4 => 34
        '136', // 57 + (2 + 5 + 4*(1+16) + 4) = 57 + 79 = 136
        '76',  // 44 + 16*2 = 76
        '0',   // zero leaked handles
      ]);
    });

    await t.test('6. Cross-OS targets (win64-coff, arm64-elf, arm64-macho bit-identical .text) & edge cases', () => {
      function extractArm64Text(target, buf) {
        if (target === 'arm64-elf') {
          const shoff = Number(buf.readBigUInt64LE(40));
          const off = Number(buf.readBigUInt64LE(shoff + 64 + 24));
          const sz = Number(buf.readBigUInt64LE(shoff + 64 + 32));
          return buf.subarray(off, off + sz);
        }
        const sz = Number(buf.readBigUInt64LE(32 + 72 + 40));
        const off = buf.readUInt32LE(32 + 72 + 48);
        return buf.subarray(off, off + sz);
      }

      for (const m of mods) {
        const src = path.join(STDLIB6_DIR, `${m}.runelle`);
        const coffPath = path.join(tmp, `${m}.obj`);
        const a64ElfPath = path.join(tmp, `${m}.arm64.o`);
        const a64MachoPath = path.join(tmp, `${m}.macho.o`);
        mustRunRc6(rc6, [src, '--lib', '--target', 'win64-coff', '-o', coffPath]);
        mustRunRc6(rc6, [src, '--lib', '--target', 'arm64-elf', '-o', a64ElfPath]);
        mustRunRc6(rc6, [src, '--lib', '--target', 'arm64-macho', '-o', a64MachoPath]);

        const coff = fs.readFileSync(coffPath);
        assert.equal(coff.readUInt16LE(0), 0x8664, `${m}.obj must be AMD64 COFF`);
        const eText = extractArm64Text('arm64-elf', fs.readFileSync(a64ElfPath));
        const mText = extractArm64Text('arm64-macho', fs.readFileSync(a64MachoPath));
        assert.ok(eText.length > 0 && eText.equals(mText), `${m}: arm64-elf and arm64-macho .text must match`);
      }

      // Edge cases: empty/1-elem dots, inside-AABB ray hit, reversed/vertical lines, WAV clipping
      const edgeWav = path.join(tmp, 'clip.wav');
      const edgeApp = `program
import s6_tensor
import s6_math3d
import s6_canvas2d
import s6_audio_dsp

extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_setf32(h: Handle, idx: u64, v: f32) -> i64
extern fn r6_setf64(h: Handle, idx: u64, v: f64) -> i64
extern fn r6_file_write(path_h: Handle, data_h: Handle) -> i64
extern fn r6_f64_to_bits(v: f64) -> u64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn pf(v: f64) -> i64 {
  return r6_print_u64(r6_f64_to_bits(v))
}

fn main() -> i64 {
  // Empty and single-element dot products
  let s1: Handle = r6_alloc(8u64)
  r6_setf32(s1, 0u64, 3.5f32)
  pf(f64_from_f32(dot_f32(s1, s1, 0i64)))
  pf(f64_from_f32(dot_f32(s1, s1, 1i64)))
  r6_setf64(s1, 0u64, -2.5)
  pf(dot_f64(s1, s1, 0i64))
  pf(dot_f64(s1, s1, 1i64))
  r6_free(s1)

  // Ray starting inside AABB returns 0.0
  pf(ray_aabb_hit(vec3_new(1.0, 1.0, 1.0), vec3_new(0.0, 1.0, 0.0), vec3_new(0.0, 0.0, 0.0), vec3_new(2.0, 2.0, 2.0)))

  // Reversed diagonal + vertical line + out-of-bounds circle clipping
  let c: Handle = canvas_new(10i64, 10i64)
  let white: u64 = canvas_rgba(255i64, 255i64, 255i64, 255i64)
  canvas_draw_line(c, 9i64, 9i64, 0i64, 0i64, white)
  canvas_draw_line(c, 5i64, 8i64, 5i64, 1i64, white)
  canvas_fill_circle(c, 0i64, 0i64, 3i64, white)
  r6_print_u64(canvas_get_pixel(c, 5i64, 5i64))
  r6_print_u64(canvas_get_pixel(c, 5i64, 2i64))
  canvas_free(c)

  // WAV clamping for samples outside [-1.0, 1.0]
  let wbuf: Handle = r6_alloc(32u64)
  r6_setf64(wbuf, 0u64, 2.5)
  r6_setf64(wbuf, 1u64, -2.5)
  r6_setf64(wbuf, 2u64, 0.5)
  r6_setf64(wbuf, 3u64, -0.5)
  let wav: Handle = dsp_encode_wav_pcm16(wbuf, 4i64, 8000i64)
  let wp: str = "${edgeWav}"
  r6_file_write(wp, wav)
  r6_free(wp)
  r6_free(wav)
  r6_free(wbuf)

  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const allObjs = mods.map((m) => modObjs[m]);
      const allRmis = mods.map((m) => modRmis[m]);
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'test_edges', edgeApp, allObjs, allRmis);
      assert.equal(res.status, 0, `test_edges failed (${res.status}): ${res.stderr}`);
      const lines = res.stdout.trim().split('\n');
      assertClose(bitsToF64(lines[0]), 0.0, 1e-12, 'dot_f32(n=0)');
      assertClose(bitsToF64(lines[1]), 12.25, 1e-5, 'dot_f32(n=1)');
      assertClose(bitsToF64(lines[2]), 0.0, 1e-12, 'dot_f64(n=0)');
      assertClose(bitsToF64(lines[3]), 6.25, 1e-12, 'dot_f64(n=1)');
      assertClose(bitsToF64(lines[4]), 0.0, 1e-12, 'ray_aabb inside');
      assert.equal(lines[5], '4294967295', 'reversed diagonal midpoint');
      assert.equal(lines[6], '4294967295', 'vertical line pixel');
      assert.equal(lines[7], '0', 'edge tests zero leaked handles');

      const wav = fs.readFileSync(edgeWav);
      assert.equal(wav.length, 44 + 8);
      assert.equal(wav.readInt16LE(44), 32767, 'positive clip');
      assert.equal(wav.readInt16LE(46), -32767, 'negative clip');
      assert.ok(Math.abs(wav.readInt16LE(48) - 16384) <= 1);
      assert.ok(Math.abs(wav.readInt16LE(50) + 16384) <= 1);
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
