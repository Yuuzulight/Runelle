'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const STDLIB6_DIR = path.join(REPO_ROOT, 'stdlib', 'stage6');
const STAGE4_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage4');
const STAGE6_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage6');

const SKIP = process.platform !== 'linux' || process.arch !== 'x64';
const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };

const SHARED_RC6 = '/tmp/rc6_shared/rc6_3';
const SHARED_RT6_OBJ = '/tmp/rc6_shared/runtime-stage6-vheap.o';

function mustRunRc6(compiler, args) {
  const res = spawnSync(compiler, args, { env: CLEAN_ENV, maxBuffer: 64 << 20, timeout: 60000 });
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
    assert.equal(r.status, 0);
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

test('Stage-6 Numerical stdlib: s6_linalg (LU/Inv/Det/Chol/QR), s6_stats (Welford/Quantiles/Pearson/OLS/KMeans), s6_fft (FFT/IFFT/Power/Hann)', { skip: SKIP, timeout: 240000 }, async (t) => {
  const tmpBase = '/tmp/test_s6_wave7g';
  fs.mkdirSync(tmpBase, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(tmpBase, 'run-'));

  try {
    const { rc6, rt6Obj } = acquireCompiler(tmp);
    const mods = ['linalg', 'stats', 'fft'];
    const modObjs = {};
    const modRmis = {};

    await t.test('0. Compile all 3 modules across 4 targets, verify SIMD opcodes, bit-identical ARM64 .text & zero r4_*', () => {
      for (const m of mods) {
        const src = path.join(STDLIB6_DIR, `${m}.runelle`);
        const obj = path.join(tmp, `${m}.o`);
        const rmi = path.join(tmp, `${m}.rmi`);
        mustRunRc6(rc6, [src, '--lib', '--emit-rmi', rmi, '-o', obj]);
        modObjs[m] = obj;
        modRmis[m] = rmi;

        const rmiText = fs.readFileSync(rmi, 'utf8');
        assert.match(rmiText, new RegExp(`^MODULE s6_${m}$`, 'm'));
        const nm = execFileSync('nm', [obj], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
        assert.doesNotMatch(nm, /\br4_/, `${m}.o must not reference any Stage-4 r4_* symbol`);

        // Confirm genuine SSE2 v2f64 SIMD codegen
        const dis = execFileSync('objdump', ['-d', obj], { encoding: 'utf8', env: CLEAN_ENV });
        for (const op of ['mulpd', 'addpd', 'subpd']) {
          assert.match(dis, new RegExp(`\\b${op}\\b`), `${m}.o missing native SIMD instruction ${op}`);
        }

        // Cross-OS 4-target build + bit-identical ARM64 .text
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
        assert.ok(eText.length > 0 && eText.equals(mText), `${m}: arm64-elf and arm64-macho .text must be bit-identical`);
      }
    });

    await t.test('1. s6_linalg: transpose, LU solve (with partial pivoting), det, inv, Cholesky & MGS QR', () => {
      const app = `program
import s6_linalg

extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_setf64(h: Handle, idx: u64, v: f64) -> i64
extern fn r6_getf64(h: Handle, idx: u64) -> f64
extern fn r6_f64_to_bits(v: f64) -> u64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn pf(v: f64) -> i64 {
  return r6_print_u64(r6_f64_to_bits(v))
}

fn main() -> i64 {
  // 1a. Transpose 2 x 3 -> 3 x 2
  let t_in: Handle = r6_alloc(48u64)
  let t_out: Handle = r6_alloc(48u64)
  let mut i: i64 = 0i64
  while i < 6i64 {
    r6_setf64(t_in, u64(i), f64(i + 1i64))
    i = i + 1i64
  }
  r6_print_i64(linalg_transpose(t_in, t_out, 2i64, 3i64))
  i = 0i64
  while i < 6i64 {
    pf(r6_getf64(t_out, u64(i)))
    i = i + 1i64
  }
  r6_free(t_in)
  r6_free(t_out)

  // 1b. LU solve + det + inv on 4x4 matrix requiring row pivoting (A[0,0] == 0!)
  // A = [[0, 2, 1, -1], [3, -1, 2, 1], [1, 1, -1, 2], [2, 3, -2, 1]]
  let a: Handle = r6_alloc(128u64)
  r6_setf64(a, 0u64, 0.0)  r6_setf64(a, 1u64, 2.0)  r6_setf64(a, 2u64, 1.0)  r6_setf64(a, 3u64, -1.0)
  r6_setf64(a, 4u64, 3.0)  r6_setf64(a, 5u64, -1.0) r6_setf64(a, 6u64, 2.0)  r6_setf64(a, 7u64, 1.0)
  r6_setf64(a, 8u64, 1.0)  r6_setf64(a, 9u64, 1.0)  r6_setf64(a, 10u64, -1.0) r6_setf64(a, 11u64, 2.0)
  r6_setf64(a, 12u64, 2.0) r6_setf64(a, 13u64, 3.0) r6_setf64(a, 14u64, -2.0) r6_setf64(a, 15u64, 1.0)

  let x_true: Handle = r6_alloc(32u64)
  r6_setf64(x_true, 0u64, 1.5)
  r6_setf64(x_true, 1u64, -2.0)
  r6_setf64(x_true, 2u64, 3.25)
  r6_setf64(x_true, 3u64, 0.5)
  let b: Handle = r6_alloc(32u64)
  linalg_matvec(a, x_true, b, 4i64, 4i64)

  let x_sol: Handle = r6_alloc(32u64)
  r6_print_i64(linalg_lu_solve(a, b, x_sol, 4i64))
  i = 0i64
  while i < 4i64 {
    pf(r6_getf64(x_sol, u64(i)))
    i = i + 1i64
  }

  // Determinant of A
  pf(linalg_det(a, 4i64))

  // Inverse of A and verify A * A_inv == I_4
  let a_inv: Handle = r6_alloc(128u64)
  let prod: Handle = r6_alloc(128u64)
  r6_print_i64(linalg_inv(a, a_inv, 4i64))
  linalg_matmul(a, a_inv, prod, 4i64, 4i64, 4i64)
  i = 0i64
  while i < 16i64 {
    pf(r6_getf64(prod, u64(i)))
    i = i + 1i64
  }

  // Singular 2x2 matrix must return -1 for lu_solve & inv, and 0.0 for det
  let sing: Handle = r6_alloc(32u64)
  let sb: Handle = r6_alloc(16u64)
  let sx: Handle = r6_alloc(16u64)
  let sinv: Handle = r6_alloc(32u64)
  r6_setf64(sing, 0u64, 1.0) r6_setf64(sing, 1u64, 2.0)
  r6_setf64(sing, 2u64, 2.0) r6_setf64(sing, 3u64, 4.0)
  r6_setf64(sb, 0u64, 3.0)   r6_setf64(sb, 1u64, 6.0)
  r6_print_i64(linalg_lu_solve(sing, sb, sx, 2i64))
  r6_print_i64(linalg_inv(sing, sinv, 2i64))
  pf(linalg_det(sing, 2i64))

  r6_free(a) r6_free(x_true) r6_free(b) r6_free(x_sol)
  r6_free(a_inv) r6_free(prod)
  r6_free(sing) r6_free(sb) r6_free(sx) r6_free(sinv)

  // 1c. Cholesky on 4x4 SPD matrix S = M * M^T
  let m_true: Handle = r6_alloc(128u64)
  let m_t: Handle = r6_alloc(128u64)
  let spd: Handle = r6_alloc(128u64)
  let l_out: Handle = r6_alloc(128u64)
  r6_setf64(m_true, 0u64, 2.0)
  r6_setf64(m_true, 4u64, 1.0)  r6_setf64(m_true, 5u64, 3.0)
  r6_setf64(m_true, 8u64, -1.0) r6_setf64(m_true, 9u64, 2.0)   r6_setf64(m_true, 10u64, 4.0)
  r6_setf64(m_true, 12u64, 0.5) r6_setf64(m_true, 13u64, -1.0) r6_setf64(m_true, 14u64, 1.5) r6_setf64(m_true, 15u64, 2.5)
  linalg_transpose(m_true, m_t, 4i64, 4i64)
  linalg_matmul(m_true, m_t, spd, 4i64, 4i64, 4i64)
  r6_print_i64(linalg_cholesky(spd, l_out, 4i64))
  i = 0i64
  while i < 16i64 {
    pf(r6_getf64(l_out, u64(i)))
    i = i + 1i64
  }
  // Non-SPD check
  r6_setf64(spd, 0u64, -1.0)
  r6_print_i64(linalg_cholesky(spd, l_out, 4i64))
  r6_free(m_true) r6_free(m_t) r6_free(spd) r6_free(l_out)

  // 1d. Modified Gram-Schmidt QR on tall 5x3 matrix A
  let qa: Handle = r6_alloc(120u64)
  let q_mat: Handle = r6_alloc(120u64)
  let r_mat: Handle = r6_alloc(72u64)
  let qt_mat: Handle = r6_alloc(120u64)
  let qtq: Handle = r6_alloc(72u64)
  let qr_rec: Handle = r6_alloc(120u64)
  r6_setf64(qa, 0u64, 1.0)  r6_setf64(qa, 1u64, 2.0)  r6_setf64(qa, 2u64, -1.0)
  r6_setf64(qa, 3u64, 2.0)  r6_setf64(qa, 4u64, -1.0) r6_setf64(qa, 5u64, 3.0)
  r6_setf64(qa, 6u64, -1.0) r6_setf64(qa, 7u64, 4.0)  r6_setf64(qa, 8u64, 2.0)
  r6_setf64(qa, 9u64, 3.0)  r6_setf64(qa, 10u64, 1.0) r6_setf64(qa, 11u64, -2.0)
  r6_setf64(qa, 12u64, 0.5) r6_setf64(qa, 13u64, 2.5) r6_setf64(qa, 14u64, 1.5)

  r6_print_i64(linalg_qr(qa, q_mat, r_mat, 5i64, 3i64))
  // Print R (3x3), Q^T * Q (3x3), and Q * R (5x3)
  i = 0i64
  while i < 9i64 {
    pf(r6_getf64(r_mat, u64(i)))
    i = i + 1i64
  }
  linalg_transpose(q_mat, qt_mat, 5i64, 3i64)
  linalg_matmul(qt_mat, q_mat, qtq, 3i64, 3i64, 5i64)
  i = 0i64
  while i < 9i64 {
    pf(r6_getf64(qtq, u64(i)))
    i = i + 1i64
  }
  linalg_matmul(q_mat, r_mat, qr_rec, 5i64, 3i64, 3i64)
  i = 0i64
  while i < 15i64 {
    pf(r6_getf64(qr_rec, u64(i)))
    i = i + 1i64
  }
  r6_free(qa) r6_free(q_mat) r6_free(r_mat) r6_free(qt_mat) r6_free(qtq) r6_free(qr_rec)

  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'test_linalg', app, [modObjs.linalg], [modRmis.linalg]);
      assert.equal(res.status, 0, `test_linalg failed (${res.status}): ${res.stderr}`);
      const lines = res.stdout.trim().split('\n');
      let idx = 0;
      const ni = () => Number(lines[idx++]);
      const nf = () => bitsToF64(lines[idx++]);

      // 1a. Transpose
      assert.equal(ni(), 0);
      for (const exp of [1, 4, 2, 5, 3, 6]) {
        assertClose(nf(), exp, 1e-12, 'transpose');
      }

      // 1b. LU solve
      assert.equal(ni(), 0);
      for (const exp of [1.5, -2.0, 3.25, 0.5]) {
        assertClose(nf(), exp, 1e-11, 'lu_solve');
      }

      // Exact det of [[0,2,1,-1],[3,-1,2,1],[1,1,-1,2],[2,3,-2,1]] via cofactor expansion == -42
      const detRef = (m) => {
        if (m.length === 1) return m[0][0];
        let s = 0;
        for (let c = 0; c < m.length; c++) {
          const sub = m.slice(1).map((r) => r.filter((_, j) => j !== c));
          s += (c % 2 === 0 ? 1 : -1) * m[0][c] * detRef(sub);
        }
        return s;
      };
      const expectedDet = detRef([
        [0, 2, 1, -1],
        [3, -1, 2, 1],
        [1, 1, -1, 2],
        [2, 3, -2, 1],
      ]);
      assert.equal(expectedDet, -42);
      assertClose(nf(), expectedDet, 1e-10, 'det(A)');

      // Inv: A * A_inv == I_4
      assert.equal(ni(), 0);
      for (let r = 0; r < 4; r++) {
        for (let c = 0; c < 4; c++) {
          assertClose(nf(), r === c ? 1.0 : 0.0, 1e-11, `A*Ainv[${r},${c}]`);
        }
      }

      // Singular matrix checks
      assert.equal(ni(), -1, 'singular lu_solve must return -1');
      assert.equal(ni(), -1, 'singular inv must return -1');
      assertClose(nf(), 0.0, 1e-14, 'singular det');

      // 1c. Cholesky
      assert.equal(ni(), 0);
      const expectedL = [
        2.0, 0.0, 0.0, 0.0,
        1.0, 3.0, 0.0, 0.0,
        -1.0, 2.0, 4.0, 0.0,
        0.5, -1.0, 1.5, 2.5,
      ];
      for (let k = 0; k < 16; k++) {
        assertClose(nf(), expectedL[k], 1e-11, `chol L[${k}]`);
      }
      assert.equal(ni(), -1, 'non-SPD cholesky must return -1');

      // 1d. QR
      assert.equal(ni(), 0);
      const R = Array.from({ length: 9 }, () => nf());
      assert.ok(R[0] > 0 && R[4] > 0 && R[8] > 0, 'R diagonal must be positive');
      assertClose(R[3], 0.0, 1e-12, 'R[1,0] == 0');
      assertClose(R[6], 0.0, 1e-12, 'R[2,0] == 0');
      assertClose(R[7], 0.0, 1e-12, 'R[2,1] == 0');
      for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 3; c++) {
          assertClose(nf(), r === c ? 1.0 : 0.0, 1e-11, `Q^T*Q[${r},${c}]`);
        }
      }
      const refA = [1, 2, -1, 2, -1, 3, -1, 4, 2, 3, 1, -2, 0.5, 2.5, 1.5];
      for (let k = 0; k < 15; k++) {
        assertClose(nf(), refA[k], 1e-11, `Q*R[${k}]`);
      }

      assert.equal(lines[idx++], '0', 's6_linalg leaked vheap handles');
      assert.equal(idx, lines.length);
    });

    await t.test('2. s6_stats: Welford stability, heapsort median/quantiles, SIMD Pearson & OLS, 1D k-means', () => {
      const app = `program
import s6_stats

extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_setf64(h: Handle, idx: u64, v: f64) -> i64
extern fn r6_getf64(h: Handle, idx: u64) -> f64
extern fn r6_get64(h: Handle, idx: u64) -> i64
extern fn r6_f64_to_bits(v: f64) -> u64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn pf(v: f64) -> i64 {
  return r6_print_u64(r6_f64_to_bits(v))
}

fn main() -> i64 {
  // 2a. Welford on huge-offset data [1e9+1 .. 1e9+5]
  let big: Handle = r6_alloc(40u64)
  let base: f64 = 1.0e9
  let mut i: i64 = 0i64
  while i < 5i64 {
    r6_setf64(big, u64(i), base + f64(i + 1i64))
    i = i + 1i64
  }
  let ws: WelfordSummary = stats_welford(big, 5i64)
  r6_print_i64(ws.count)
  pf(ws.mean)
  pf(ws.var_pop)
  pf(ws.var_sample)
  pf(ws.stddev)
  pf(stats_stddev_pop(big, 5i64))
  r6_free(big)

  // 2b. Median & Quantiles (non-mutating heapsort)
  let qd: Handle = r6_alloc(64u64)
  r6_setf64(qd, 0u64, 40.0) r6_setf64(qd, 1u64, 10.0)
  r6_setf64(qd, 2u64, 50.0) r6_setf64(qd, 3u64, 20.0)
  r6_setf64(qd, 4u64, 30.0) r6_setf64(qd, 5u64, 60.0)
  r6_setf64(qd, 6u64, 15.0) r6_setf64(qd, 7u64, 35.0)
  pf(stats_quantile(qd, 8i64, 0.0))
  pf(stats_quantile(qd, 8i64, 0.25))
  pf(stats_median(qd, 8i64))
  pf(stats_quantile(qd, 8i64, 0.75))
  pf(stats_quantile(qd, 8i64, 1.0))
  // Confirm input buffer was NOT mutated
  pf(r6_getf64(qd, 0u64))
  r6_free(qd)

  // 2c. Pearson correlation & OLS linear regression (noisy 11-point dataset -> SIMD + tail)
  let xs: Handle = r6_alloc(88u64)
  let ys: Handle = r6_alloc(88u64)
  r6_setf64(xs, 0u64, 1.0)  r6_setf64(ys, 0u64, 2.1)
  r6_setf64(xs, 1u64, 2.0)  r6_setf64(ys, 1u64, 3.9)
  r6_setf64(xs, 2u64, 3.0)  r6_setf64(ys, 2u64, 6.2)
  r6_setf64(xs, 3u64, 4.0)  r6_setf64(ys, 3u64, 7.8)
  r6_setf64(xs, 4u64, 5.0)  r6_setf64(ys, 4u64, 10.3)
  r6_setf64(xs, 5u64, 6.0)  r6_setf64(ys, 5u64, 11.7)
  r6_setf64(xs, 6u64, 7.0)  r6_setf64(ys, 6u64, 14.1)
  r6_setf64(xs, 7u64, 8.0)  r6_setf64(ys, 7u64, 16.0)
  r6_setf64(xs, 8u64, 9.0)  r6_setf64(ys, 8u64, 18.4)
  r6_setf64(xs, 9u64, 10.0) r6_setf64(ys, 9u64, 19.6)
  r6_setf64(xs, 10u64, 11.0) r6_setf64(ys, 10u64, 22.2)
  pf(stats_pearson(xs, ys, 11i64))
  let fit: OlsFit = stats_ols(xs, ys, 11i64)
  pf(fit.slope)
  pf(fit.intercept)
  pf(fit.r2)
  r6_free(xs)
  r6_free(ys)

  // 2d. 1D k-means (k = 3 on shuffled 12-point dataset)
  let km: Handle = r6_alloc(96u64)
  r6_setf64(km, 0u64, 102.0) r6_setf64(km, 1u64, 1.5)   r6_setf64(km, 2u64, 22.0)
  r6_setf64(km, 3u64, 100.0) r6_setf64(km, 4u64, 20.0)  r6_setf64(km, 5u64, 2.5)
  r6_setf64(km, 6u64, 106.0) r6_setf64(km, 7u64, 1.0)   r6_setf64(km, 8u64, 23.0)
  r6_setf64(km, 9u64, 2.0)   r6_setf64(km, 10u64, 21.0) r6_setf64(km, 11u64, 104.0)
  let centroids: Handle = r6_alloc(24u64)
  let labels: Handle = r6_alloc(96u64)
  r6_print_i64(stats_kmeans_1d(km, 12i64, 3i64, centroids, labels, 50i64))
  i = 0i64
  while i < 3i64 {
    pf(r6_getf64(centroids, u64(i)))
    i = i + 1i64
  }
  i = 0i64
  while i < 12i64 {
    r6_print_i64(r6_get64(labels, u64(i)))
    i = i + 1i64
  }
  r6_free(km)
  r6_free(centroids)
  r6_free(labels)

  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'test_stats', app, [modObjs.stats], [modRmis.stats]);
      assert.equal(res.status, 0, `test_stats failed (${res.status}): ${res.stderr}`);
      const lines = res.stdout.trim().split('\n');
      let idx = 0;
      const ni = () => Number(lines[idx++]);
      const nf = () => bitsToF64(lines[idx++]);

      // 2a. Welford
      assert.equal(ni(), 5);
      assertClose(nf(), 1e9 + 3.0, 1e-6, 'welford mean');
      assertClose(nf(), 2.0, 1e-10, 'welford var_pop');
      assertClose(nf(), 2.5, 1e-10, 'welford var_sample');
      assertClose(nf(), Math.sqrt(2.5), 1e-10, 'welford stddev');
      assertClose(nf(), Math.sqrt(2.0), 1e-10, 'welford stddev_pop');

      // 2b. Quantiles of sorted [10, 15, 20, 30, 35, 40, 50, 60] (n=8)
      // pos = q * 7: q=0->10, q=0.25->pos=1.75->15*0.25+20*0.75=18.75, q=0.5->pos=3.5->32.5, q=0.75->pos=5.25->42.5, q=1->60
      assertClose(nf(), 10.0, 1e-12, 'q0');
      assertClose(nf(), 18.75, 1e-12, 'q25');
      assertClose(nf(), 32.5, 1e-12, 'median');
      assertClose(nf(), 42.5, 1e-12, 'q75');
      assertClose(nf(), 60.0, 1e-12, 'q100');
      assertClose(nf(), 40.0, 1e-12, 'input unmutated');

      // 2c. Pearson & OLS reference
      const xr = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
      const yr = [2.1, 3.9, 6.2, 7.8, 10.3, 11.7, 14.1, 16.0, 18.4, 19.6, 22.2];
      const mx = xr.reduce((a, b) => a + b, 0) / xr.length;
      const my = yr.reduce((a, b) => a + b, 0) / yr.length;
      let sxx = 0, syy = 0, sxy = 0;
      for (let k = 0; k < xr.length; k++) {
        const dx = xr[k] - mx;
        const dy = yr[k] - my;
        sxx += dx * dx;
        syy += dy * dy;
        sxy += dx * dy;
      }
      const refR = sxy / Math.sqrt(sxx * syy);
      const refSlope = sxy / sxx;
      const refInt = my - refSlope * mx;
      const refR2 = refR * refR;
      assertClose(nf(), refR, 1e-12, 'pearson r');
      assertClose(nf(), refSlope, 1e-12, 'ols slope');
      assertClose(nf(), refInt, 1e-12, 'ols intercept');
      assertClose(nf(), refR2, 1e-12, 'ols r2');

      // 2d. 1D k-means
      const iters = ni();
      assert.ok(iters >= 1 && iters <= 50, `unexpected kmeans iters=${iters}`);
      assertClose(nf(), 1.75, 1e-12, 'centroid 0');
      assertClose(nf(), 21.5, 1e-12, 'centroid 1');
      assertClose(nf(), 103.0, 1e-12, 'centroid 2');
      const expectedLabels = [2, 0, 1, 2, 1, 0, 2, 0, 1, 0, 1, 2];
      for (let k = 0; k < 12; k++) {
        assert.equal(ni(), expectedLabels[k], `kmeans label[${k}]`);
      }

      assert.equal(lines[idx++], '0', 's6_stats leaked vheap handles');
      assert.equal(idx, lines.length);
    });

    await t.test('3. s6_fft: radix-2 FFT/IFFT round-trip, multi-tone peaks, Parseval energy & Hann window', () => {
      const app = `program
import s6_fft

extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_setf64(h: Handle, idx: u64, v: f64) -> i64
extern fn r6_getf64(h: Handle, idx: u64) -> f64
extern fn r6_f64_to_bits(v: f64) -> u64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn pf(v: f64) -> i64 {
  return r6_print_u64(r6_f64_to_bits(v))
}

fn main() -> i64 {
  // 3a. Non-power-of-two rejection
  let bad: Handle = r6_alloc(96u64)
  r6_print_i64(fft_forward(bad, 6i64))
  r6_print_i64(fft_inverse(bad, 0i64))
  r6_free(bad)

  // 3b. Complex FFT -> IFFT exact round-trip (n = 32)
  let n32: i64 = 32i64
  let c32: Handle = r6_alloc(u64(n32) * 16u64)
  let mut i: i64 = 0i64
  while i < n32 {
    let fi: f64 = f64(i)
    r6_setf64(c32, u64(i * 2i64), fi * 0.25 - 3.5)
    r6_setf64(c32, u64(i * 2i64 + 1i64), -fi * 0.125 + 1.25)
    i = i + 1i64
  }
  r6_print_i64(fft_forward(c32, n32))
  r6_print_i64(fft_inverse(c32, n32))
  // Print max abs round-trip error across all 64 real/imag entries
  let mut max_err: f64 = 0.0
  i = 0i64
  while i < n32 {
    let fi: f64 = f64(i)
    let er: f64 = r6_getf64(c32, u64(i * 2i64)) - (fi * 0.25 - 3.5)
    let ei: f64 = r6_getf64(c32, u64(i * 2i64 + 1i64)) - (-fi * 0.125 + 1.25)
    let aer: f64 = if er < 0.0 { -er } else { er }
    let aei: f64 = if ei < 0.0 { -ei } else { ei }
    if aer > max_err { max_err = aer }
    if aei > max_err { max_err = aei }
    i = i + 1i64
  }
  pf(max_err)
  r6_free(c32)

  // 3c. Multi-tone spectrum (n = 64): x[m] = 2.0 + 3.0*cos(2*pi*5*m/64) + 1.5*sin(2*pi*17*m/64)
  // Construct exact bins via IFFT of known spectrum OR directly via real cosines:
  // Wait: verify spectrum directly by placing known tones in frequency domain, IFFT -> time, then FFT -> freq!
  // AND ALSO test a pure time-domain square/impulse + cosine built from IFFT!
  let n64: i64 = 64i64
  let spec: Handle = r6_alloc(u64(n64) * 16u64)
  // Frequency bins for x[m] = 2.0 + 3.0*cos(2*pi*5*m/64) + 1.5*sin(2*pi*17*m/64):
  // X[0] = (128, 0), X[5] = X[59] = (96, 0), X[17] = (0, -48), X[47] = (0, +48)
  r6_setf64(spec, 0u64, 128.0)
  r6_setf64(spec, 10u64, 96.0)
  r6_setf64(spec, 118u64, 96.0)
  r6_setf64(spec, 35u64, -48.0)
  r6_setf64(spec, 95u64, 48.0)
  fft_inverse(spec, n64)

  // Extract real time-domain signal, verify zero imaginary residual, compute time energy
  let real64: Handle = r6_alloc(u64(n64) * 8u64)
  let mut time_energy: f64 = 0.0
  let mut max_im_res: f64 = 0.0
  i = 0i64
  while i < n64 {
    let re: f64 = r6_getf64(spec, u64(i * 2i64))
    let im: f64 = r6_getf64(spec, u64(i * 2i64 + 1i64))
    let aim: f64 = if im < 0.0 { -im } else { im }
    if aim > max_im_res { max_im_res = aim }
    r6_setf64(real64, u64(i), re)
    time_energy = time_energy + re * re
    i = i + 1i64
  }
  pf(max_im_res)
  pf(r6_getf64(real64, 0u64)) // m=0: 2.0 + 3.0*1 + 1.5*0 = 5.0

  // Pack real -> forward FFT -> power & magnitude spectra
  let c64: Handle = r6_alloc(u64(n64) * 16u64)
  let pow64: Handle = r6_alloc(u64(n64) * 8u64)
  let mag64: Handle = r6_alloc(u64(n64) * 8u64)
  fft_pack_real(real64, c64, n64)
  fft_forward(c64, n64)
  fft_power_spectrum(c64, pow64, n64)
  fft_magnitude_spectrum(c64, mag64, n64)

  // Parseval check: sum(power)/n == time_energy
  let mut freq_energy: f64 = 0.0
  i = 0i64
  while i < n64 {
    freq_energy = freq_energy + r6_getf64(pow64, u64(i))
    i = i + 1i64
  }
  pf(time_energy)
  pf(freq_energy / f64(n64))
  // Key spectral peak magnitudes + noise floor bin
  pf(r6_getf64(mag64, 0u64))
  pf(r6_getf64(mag64, 5u64))
  pf(r6_getf64(mag64, 17u64))
  pf(r6_getf64(mag64, 10u64))

  r6_free(spec) r6_free(real64) r6_free(c64) r6_free(pow64) r6_free(mag64)

  // 3d. Hann window (real & complex) on unit signal (n = 16)
  let hw: Handle = r6_alloc(128u64)
  let hwc: Handle = r6_alloc(256u64)
  i = 0i64
  while i < 16i64 {
    r6_setf64(hw, u64(i), 1.0)
    r6_setf64(hwc, u64(i * 2i64), 2.0)
    r6_setf64(hwc, u64(i * 2i64 + 1i64), -3.0)
    i = i + 1i64
  }
  fft_hann_window(hw, 16i64)
  fft_apply_hann_complex(hwc, 16i64)
  pf(r6_getf64(hw, 0u64))
  pf(r6_getf64(hw, 5u64))
  pf(r6_getf64(hw, 10u64))
  pf(r6_getf64(hw, 15u64))
  pf(r6_getf64(hwc, 10u64))
  pf(r6_getf64(hwc, 11u64))
  r6_free(hw)
  r6_free(hwc)

  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'test_fft', app, [modObjs.fft], [modRmis.fft]);
      assert.equal(res.status, 0, `test_fft failed (${res.status}): ${res.stderr}`);
      const lines = res.stdout.trim().split('\n');
      let idx = 0;
      const ni = () => Number(lines[idx++]);
      const nf = () => bitsToF64(lines[idx++]);

      // 3a. Non-power-of-two rejection
      assert.equal(ni(), -1, 'fft_forward(n=6) must return -1');
      assert.equal(ni(), -1, 'fft_inverse(n=0) must return -1');

      // 3b. Complex round-trip
      assert.equal(ni(), 0);
      assert.equal(ni(), 0);
      assert.ok(nf() < 1e-11, 'FFT/IFFT round-trip error too large');

      // 3c. Multi-tone + Parseval
      assert.ok(nf() < 1e-11, 'Hermitian IFFT must produce real signal');
      assertClose(nf(), 5.0, 1e-11, 'x[0] == 2 + 3');
      const timeE = nf();
      const freqE = nf();
      // Expected energy: 64*(2^2 + 3^2/2 + 1.5^2/2) = 64*(4 + 4.5 + 1.125) = 616.0
      assertClose(timeE, 616.0, 1e-9, 'time-domain energy');
      assertClose(freqE, timeE, 1e-9, 'Parseval theorem');
      assertClose(nf(), 128.0, 1e-10, 'mag[0] DC');
      assertClose(nf(), 96.0, 1e-10, 'mag[5] 3*cos');
      assertClose(nf(), 48.0, 1e-10, 'mag[17] 1.5*sin');
      assertClose(nf(), 0.0, 1e-10, 'mag[10] noise floor');

      // 3d. Hann window (n = 16)
      const h5 = 0.5 * (1.0 - Math.cos((2.0 * Math.PI * 5) / 15));
      assertClose(nf(), 0.0, 1e-14, 'hann[0]');
      assertClose(nf(), h5, 1e-12, 'hann[5]');
      assertClose(nf(), h5, 1e-12, 'hann[10] symmetry');
      assertClose(nf(), 0.0, 1e-14, 'hann[15]');
      assertClose(nf(), 2.0 * h5, 1e-12, 'hann_cplx re[5]');
      assertClose(nf(), -3.0 * h5, 1e-12, 'hann_cplx im[5]');

      assert.equal(lines[idx++], '0', 's6_fft leaked vheap handles');
      assert.equal(idx, lines.length);
    });

    await t.test('4. Multi-module combined link (s6_linalg + s6_stats + s6_fft) + ELF hygiene', () => {
      const app = `program
import s6_linalg
import s6_stats
import s6_fft

extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_setf64(h: Handle, idx: u64, v: f64) -> i64
extern fn r6_getf64(h: Handle, idx: u64) -> f64
extern fn r6_f64_to_bits(v: f64) -> u64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn main() -> i64 {
  // 2x2 det = 1*4 - 2*3 = -2
  let m: Handle = r6_alloc(32u64)
  r6_setf64(m, 0u64, 1.0) r6_setf64(m, 1u64, 2.0)
  r6_setf64(m, 2u64, 3.0) r6_setf64(m, 3u64, 4.0)
  let d: f64 = linalg_det(m, 2i64)
  let med: f64 = stats_median(m, 4i64)
  r6_free(m)

  // 4-point FFT of [1, 1, 1, 1] -> X[0] = 4, power[0] = 16
  let c: Handle = r6_alloc(64u64)
  let p: Handle = r6_alloc(32u64)
  r6_setf64(c, 0u64, 1.0) r6_setf64(c, 2u64, 1.0)
  r6_setf64(c, 4u64, 1.0) r6_setf64(c, 6u64, 1.0)
  fft_forward(c, 4i64)
  fft_power_spectrum(c, p, 4i64)
  let p0: f64 = r6_getf64(p, 0u64)
  r6_free(c)
  r6_free(p)

  r6_print_u64(r6_f64_to_bits(d + med + p0))
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const allObjs = mods.map((m) => modObjs[m]);
      const allRmis = mods.map((m) => modRmis[m]);
      const { res, exePath } = compileAndRun(rc6, rt6Obj, tmp, 'test_wave7g_combined', app, allObjs, allRmis);
      assert.equal(res.status, 0, `test_wave7g_combined failed (${res.status}): ${res.stderr}`);
      assertCleanElfExe(exePath);
      const lines = res.stdout.trim().split('\n');
      // -2.0 + 2.5 + 16.0 = 16.5
      assertClose(bitsToF64(lines[0]), 16.5, 1e-12, 'combined sum');
      assert.equal(lines[1], '0', 'combined leaked vheap handles');
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
