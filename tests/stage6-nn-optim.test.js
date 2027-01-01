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

test('Stage-6 ML Autograd & Transformer stdlib: s6_nn (LayerNorm/RoPE/SDPA/TopK/Tokenizer) & s6_optim (SGD/AdamW/Losses/CosineLR)', { skip: SKIP, timeout: 240000 }, async (t) => {
  const tmpBase = '/tmp/test_s6_wave8a';
  fs.mkdirSync(tmpBase, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(tmpBase, 'run-'));

  try {
    const { rc6, rt6Obj } = acquireCompiler(tmp);
    const mods = ['nn', 'optim'];
    const modObjs = {};
    const modRmis = {};

    await t.test('0. Compile s6_nn & s6_optim across all 4 targets, verify SIMD opcodes, ARM64 .text identity & zero r4_*', () => {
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

        const dis = execFileSync('objdump', ['-d', obj], { encoding: 'utf8', env: CLEAN_ENV });
        for (const op of ['mulpd', 'addpd', 'subpd']) {
          assert.match(dis, new RegExp(`\\b${op}\\b`), `${m}.o missing native SIMD ${op}`);
        }
        if (m === 'optim') {
          assert.match(dis, /\bsqrtpd\b/, 'optim.o missing native SIMD sqrtpd');
          assert.match(dis, /\bdivpd\b/, 'optim.o missing native SIMD divpd');
        }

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
    });

    await t.test('1. s6_nn: LayerNorm, RoPE (norm preservation & relative-pos invariance), causal/full SDPA, GELU, Top-K & Byte Tokenizer', () => {
      const app = `program
import s6_nn

extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_len(h: Handle) -> u64
extern fn r6_get8(h: Handle, idx: u64) -> i64
extern fn r6_set8(h: Handle, idx: u64, v: i64) -> i64
extern fn r6_get64(h: Handle, idx: u64) -> i64
extern fn r6_setf64(h: Handle, idx: u64, v: f64) -> i64
extern fn r6_getf64(h: Handle, idx: u64) -> f64
extern fn r6_f64_to_bits(v: f64) -> u64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn pf(v: f64) -> i64 {
  return r6_print_u64(r6_f64_to_bits(v))
}

fn dot_raw(a: Handle, b: Handle, n: i64) -> f64 {
  let mut s: f64 = 0.0
  let mut i: i64 = 0i64
  while i < n {
    s = s + r6_getf64(a, u64(i)) * r6_getf64(b, u64(i))
    i = i + 1i64
  }
  return s
}

fn main() -> i64 {
  // 1a. LayerNorm (n = 5: SIMD + tail)
  let lx: Handle = r6_alloc(40u64)
  let lg: Handle = r6_alloc(40u64)
  let lb: Handle = r6_alloc(40u64)
  let lo: Handle = r6_alloc(40u64)
  r6_setf64(lx, 0u64, 1.0) r6_setf64(lx, 1u64, 2.0) r6_setf64(lx, 2u64, 4.0) r6_setf64(lx, 3u64, 5.0) r6_setf64(lx, 4u64, 8.0)
  r6_setf64(lg, 0u64, 1.5) r6_setf64(lg, 1u64, 1.0) r6_setf64(lg, 2u64, 0.5) r6_setf64(lg, 3u64, 2.0) r6_setf64(lg, 4u64, 1.0)
  r6_setf64(lb, 0u64, 0.1) r6_setf64(lb, 1u64, -0.2) r6_setf64(lb, 2u64, 0.3) r6_setf64(lb, 3u64, 0.0) r6_setf64(lb, 4u64, 0.5)
  nn_layernorm_f64(lx, lg, lb, lo, 5i64, 1.0e-5)
  let mut i: i64 = 0i64
  while i < 5i64 {
    pf(r6_getf64(lo, u64(i)))
    i = i + 1i64
  }
  r6_free(lx) r6_free(lg) r6_free(lb) r6_free(lo)

  // 1b. RoPE: norm preservation + relative position invariance <RoPE(q,3), RoPE(k,7)> == <RoPE(q,10), RoPE(k,14)>
  let q1: Handle = r6_alloc(48u64)
  let k1: Handle = r6_alloc(48u64)
  let q2: Handle = r6_alloc(48u64)
  let k2: Handle = r6_alloc(48u64)
  r6_setf64(q1, 0u64, 1.0)  r6_setf64(q1, 1u64, -0.5) r6_setf64(q1, 2u64, 2.0)
  r6_setf64(q1, 3u64, 0.75) r6_setf64(q1, 4u64, -1.5) r6_setf64(q1, 5u64, 0.25)
  r6_setf64(k1, 0u64, -0.5) r6_setf64(k1, 1u64, 1.25) r6_setf64(k1, 2u64, -1.0)
  r6_setf64(k1, 3u64, 2.0)  r6_setf64(k1, 4u64, 0.5)  r6_setf64(k1, 5u64, -0.75)
  i = 0i64
  while i < 6i64 {
    r6_setf64(q2, u64(i), r6_getf64(q1, u64(i)))
    r6_setf64(k2, u64(i), r6_getf64(k1, u64(i)))
    i = i + 1i64
  }
  let norm_before: f64 = dot_raw(q1, q1, 6i64)
  nn_rope_apply_f64(q1, 6i64, 3i64, 10000.0)
  nn_rope_apply_f64(k1, 6i64, 7i64, 10000.0)
  let norm_after: f64 = dot_raw(q1, q1, 6i64)
  nn_rope_apply_f64(q2, 6i64, 10i64, 10000.0)
  nn_rope_apply_f64(k2, 6i64, 14i64, 10000.0)
  pf(norm_before)
  pf(norm_after)
  pf(dot_raw(q1, k1, 6i64))
  pf(dot_raw(q2, k2, 6i64))
  r6_free(q1) r6_free(k1) r6_free(q2) r6_free(k2)

  // 1c. Causal & Bidirectional SDPA (seq_len = 4, head_dim = 4)
  let sq: Handle = r6_alloc(128u64)
  let sk: Handle = r6_alloc(128u64)
  let sv: Handle = r6_alloc(128u64)
  let out_c1: Handle = r6_alloc(128u64)
  let out_c2: Handle = r6_alloc(128u64)
  let out_full: Handle = r6_alloc(128u64)
  i = 0i64
  while i < 16i64 {
    r6_setf64(sq, u64(i), f64((i % 5i64) - 2i64) * 0.5)
    r6_setf64(sk, u64(i), f64(((i * 3i64) % 7i64) - 3i64) * 0.4)
    r6_setf64(sv, u64(i), f64(i + 1i64) * 0.25)
    i = i + 1i64
  }
  sdpa_f64(sq, sk, sv, out_c1, 4i64, 4i64, 1i64)
  sdpa_f64(sq, sk, sv, out_full, 4i64, 4i64, 0i64)
  // Mutate future token 3 in K & V -> causal rows 0..2 MUST be bit-identical!
  r6_setf64(sk, 12u64, 99.0) r6_setf64(sk, 13u64, 50.0)
  r6_setf64(sv, 12u64, 777.0) r6_setf64(sv, 15u64, -888.0)
  sdpa_f64(sq, sk, sv, out_c2, 4i64, 4i64, 1i64)

  // Print causal out_c1 (16 vals), max diff on rows 0..2 vs out_c2, diff on row 3, and full out (first 4 vals)
  i = 0i64
  while i < 16i64 {
    pf(r6_getf64(out_c1, u64(i)))
    i = i + 1i64
  }
  let mut leak_diff: f64 = 0.0
  i = 0i64
  while i < 12i64 {
    let d: f64 = r6_getf64(out_c1, u64(i)) - r6_getf64(out_c2, u64(i))
    let ad: f64 = if d < 0.0 { -d } else { d }
    if ad > leak_diff { leak_diff = ad }
    i = i + 1i64
  }
  pf(leak_diff)
  pf(r6_getf64(out_c2, 12u64) - r6_getf64(out_c1, 12u64))
  i = 0i64
  while i < 4i64 {
    pf(r6_getf64(out_full, u64(i)))
    i = i + 1i64
  }
  r6_free(sq) r6_free(sk) r6_free(sv) r6_free(out_c1) r6_free(out_c2) r6_free(out_full)

  // 1d. GELU check
  let gx: Handle = r6_alloc(24u64)
  let go: Handle = r6_alloc(24u64)
  r6_setf64(gx, 0u64, -1.0) r6_setf64(gx, 1u64, 0.0) r6_setf64(gx, 2u64, 2.0)
  nn_gelu_f64(gx, go, 3i64)
  pf(r6_getf64(go, 0u64)) pf(r6_getf64(go, 1u64)) pf(r6_getf64(go, 2u64))
  r6_free(gx) r6_free(go)

  // 1e. Argmax & Top-K temperature sampler (top-2 are indices 3 and 5)
  let sl: Handle = r6_alloc(48u64)
  r6_setf64(sl, 0u64, -2.0) r6_setf64(sl, 1u64, 0.5) r6_setf64(sl, 2u64, 1.0)
  r6_setf64(sl, 3u64, 4.0)  r6_setf64(sl, 4u64, -5.0) r6_setf64(sl, 5u64, 3.8)
  r6_print_i64(nn_argmax_f64(sl, 6i64))
  r6_print_i64(nn_sample_topk_f64(sl, 6i64, 2i64, 0.0, 1u64))
  let mut bad_draws: i64 = 0i64
  let mut hit3: i64 = 0i64
  let mut hit5: i64 = 0i64
  let mut s: u64 = 1u64
  while s <= 40u64 {
    let tok: i64 = nn_sample_topk_f64(sl, 6i64, 2i64, 1.0, s * 1337u64)
    if tok == 3i64 { hit3 = hit3 + 1i64 }
    else if tok == 5i64 { hit5 = hit5 + 1i64 }
    else { bad_draws = bad_draws + 1i64 }
    s = s + 1u64
  }
  r6_print_i64(bad_draws)
  r6_print_i64(hit3)
  r6_print_i64(hit5)
  r6_free(sl)

  // 1f. Byte tokenizer round-trip (incl. 0x00, 'A', 0x80, 0xFF with BOS/EOS)
  r6_print_i64(nn_byte_vocab_size())
  let raw_b: Handle = r6_alloc(4u64)
  r6_set8(raw_b, 0u64, 0i64)
  r6_set8(raw_b, 1u64, 65i64)
  r6_set8(raw_b, 2u64, 128i64)
  r6_set8(raw_b, 3u64, 255i64)
  let toks: Handle = nn_byte_encode(raw_b, 1i64, 1i64)
  r6_print_u64(r6_len(toks) / 8u64)
  r6_print_i64(r6_get64(toks, 0u64)) // BOS = 256
  r6_print_i64(r6_get64(toks, 5u64)) // EOS = 257
  let dec: Handle = nn_byte_decode(toks, 6i64)
  r6_print_u64(r6_len(dec))
  r6_print_i64(r6_get8(dec, 0u64))
  r6_print_i64(r6_get8(dec, 1u64))
  r6_print_i64(r6_get8(dec, 2u64))
  r6_print_i64(r6_get8(dec, 3u64))
  r6_free(raw_b) r6_free(toks) r6_free(dec)

  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'test_nn', app, [modObjs.nn], [modRmis.nn]);
      assert.equal(res.status, 0, `test_nn failed (${res.status}): ${res.stderr}`);
      const lines = res.stdout.trim().split('\n');
      let idx = 0;
      const ni = () => Number(lines[idx++]);
      const nf = () => bitsToF64(lines[idx++]);

      // 1a. LayerNorm reference
      const lx = [1.0, 2.0, 4.0, 5.0, 8.0];
      const lg = [1.5, 1.0, 0.5, 2.0, 1.0];
      const lb = [0.1, -0.2, 0.3, 0.0, 0.5];
      const mean = lx.reduce((a, b) => a + b, 0) / lx.length;
      const variance = lx.reduce((a, b) => a + (b - mean) ** 2, 0) / lx.length;
      const invStd = 1.0 / Math.sqrt(variance + 1e-5);
      for (let i = 0; i < 5; i++) {
        assertClose(nf(), ((lx[i] - mean) * invStd) * lg[i] + lb[i], 1e-12, `layernorm[${i}]`);
      }

      // 1b. RoPE invariants
      const nb = nf();
      const na = nf();
      const dot1 = nf();
      const dot2 = nf();
      assertClose(na, nb, 1e-12, 'RoPE preserves L2 norm');
      assertClose(dot1, dot2, 1e-12, 'RoPE relative position invariance (7-3 == 14-10)');

      // 1c. SDPA reference
      const Q = Array.from({ length: 16 }, (_, i) => ((i % 5) - 2) * 0.5);
      const K = Array.from({ length: 16 }, (_, i) => (((i * 3) % 7) - 3) * 0.4);
      const V = Array.from({ length: 16 }, (_, i) => (i + 1) * 0.25);
      function refSdpa(causal) {
        const out = new Array(16).fill(0);
        for (let r = 0; r < 4; r++) {
          const end = causal ? r + 1 : 4;
          const sc = [];
          for (let c = 0; c < end; c++) {
            let dot = 0;
            for (let d = 0; d < 4; d++) dot += Q[r * 4 + d] * K[c * 4 + d];
            sc.push(dot / Math.sqrt(4));
          }
          const mx = Math.max(...sc);
          const ex = sc.map((v) => Math.exp(v - mx));
          const sm = ex.reduce((a, b) => a + b, 0);
          for (let c = 0; c < end; c++) {
            const w = ex[c] / sm;
            for (let d = 0; d < 4; d++) out[r * 4 + d] += w * V[c * 4 + d];
          }
        }
        return out;
      }
      const refCausal = refSdpa(true);
      const refFull = refSdpa(false);
      for (let i = 0; i < 16; i++) {
        assertClose(nf(), refCausal[i], 1e-12, `causal_sdpa[${i}]`);
      }
      assertClose(nf(), 0.0, 1e-15, 'strict causal mask: zero future leakage');
      assert.ok(Math.abs(nf()) > 10.0, 'row 3 must reflect mutated token 3');
      for (let i = 0; i < 4; i++) {
        assertClose(nf(), refFull[i], 1e-12, `full_sdpa[${i}]`);
      }

      // 1d. GELU
      for (const x of [-1.0, 0.0, 2.0]) {
        const refGelu = 0.5 * x * (1.0 + Math.tanh(Math.sqrt(2 / Math.PI) * (x + 0.044715 * x * x * x)));
        assertClose(nf(), refGelu, 1e-12, `gelu(${x})`);
      }

      // 1e. Argmax & Top-K
      assert.equal(ni(), 3, 'argmax');
      assert.equal(ni(), 3, 'temp=0 greedy argmax');
      assert.equal(ni(), 0, 'top_k=2 must NEVER draw outside top-2');
      const hit3 = ni();
      const hit5 = ni();
      assert.equal(hit3 + hit5, 40);
      assert.ok(hit3 > 0 && hit5 > 0, `expected both top-2 tokens sampled, got hit3=${hit3} hit5=${hit5}`);

      // 1f. Byte tokenizer
      assert.equal(ni(), 258, 'vocab size');
      assert.equal(ni(), 6, 'encoded token count');
      assert.equal(ni(), 256, 'BOS');
      assert.equal(ni(), 257, 'EOS');
      assert.equal(ni(), 4, 'decoded byte length');
      assert.deepEqual([ni(), ni(), ni(), ni()], [0, 65, 128, 255]);

      assert.equal(lines[idx++], '0', 's6_nn leaked vheap handles');
      assert.equal(idx, lines.length);
    });

    await t.test('2. s6_optim: MSE & Cross-Entropy finite-diff gradcheck, SGD+momentum, grad clip & Cosine LR', () => {
      const app = `program
import s6_optim

extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_setf64(h: Handle, idx: u64, v: f64) -> i64
extern fn r6_getf64(h: Handle, idx: u64) -> f64
extern fn r6_f64_to_bits(v: f64) -> u64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn pf(v: f64) -> i64 {
  return r6_print_u64(r6_f64_to_bits(v))
}

fn main() -> i64 {
  // 2a. MSE loss & gradient
  let pred: Handle = r6_alloc(40u64)
  let targ: Handle = r6_alloc(40u64)
  let mgrad: Handle = r6_alloc(40u64)
  r6_setf64(pred, 0u64, 1.5) r6_setf64(pred, 1u64, -2.0) r6_setf64(pred, 2u64, 3.0) r6_setf64(pred, 3u64, 0.5) r6_setf64(pred, 4u64, 4.0)
  r6_setf64(targ, 0u64, 1.0) r6_setf64(targ, 1u64, -1.0) r6_setf64(targ, 2u64, 2.0) r6_setf64(targ, 3u64, 1.5) r6_setf64(targ, 4u64, 2.0)
  pf(optim_mse_loss_grad(pred, targ, mgrad, 5i64))
  let mut i: i64 = 0i64
  while i < 5i64 {
    pf(r6_getf64(mgrad, u64(i)))
    i = i + 1i64
  }
  r6_free(pred) r6_free(targ) r6_free(mgrad)

  // 2b. Cross-Entropy loss + central finite-difference gradient check (n = 5, target = 2)
  let logits: Handle = r6_alloc(40u64)
  let cgrad: Handle = r6_alloc(40u64)
  let dummy: Handle = r6_alloc(40u64)
  r6_setf64(logits, 0u64, 1.2) r6_setf64(logits, 1u64, -0.5) r6_setf64(logits, 2u64, 2.1)
  r6_setf64(logits, 3u64, 0.3) r6_setf64(logits, 4u64, -1.4)
  let ce_loss: f64 = optim_cross_entropy_loss_grad(logits, 2i64, cgrad, 5i64)
  pf(ce_loss)
  let eps: f64 = 1.0e-6
  let mut max_gdiff: f64 = 0.0
  let mut gsum: f64 = 0.0
  i = 0i64
  while i < 5i64 {
    let orig: f64 = r6_getf64(logits, u64(i))
    r6_setf64(logits, u64(i), orig + eps)
    let lp: f64 = optim_cross_entropy_loss_grad(logits, 2i64, dummy, 5i64)
    r6_setf64(logits, u64(i), orig - eps)
    let lm: f64 = optim_cross_entropy_loss_grad(logits, 2i64, dummy, 5i64)
    r6_setf64(logits, u64(i), orig)
    let num_g: f64 = (lp - lm) / (2.0 * eps)
    let ana_g: f64 = r6_getf64(cgrad, u64(i))
    gsum = gsum + ana_g
    let d: f64 = ana_g - num_g
    let ad: f64 = if d < 0.0 { -d } else { d }
    if ad > max_gdiff { max_gdiff = ad }
    i = i + 1i64
  }
  pf(max_gdiff)
  pf(gsum)
  r6_free(logits) r6_free(cgrad) r6_free(dummy)

  // 2c. SGD + momentum minimizing MSE to target [3.0, -4.0, 2.5, -1.5, 5.0]
  let w: Handle = r6_alloc(40u64)
  let wt: Handle = r6_alloc(40u64)
  let wg: Handle = r6_alloc(40u64)
  let wv: Handle = r6_alloc(40u64)
  r6_setf64(wt, 0u64, 3.0) r6_setf64(wt, 1u64, -4.0) r6_setf64(wt, 2u64, 2.5) r6_setf64(wt, 3u64, -1.5) r6_setf64(wt, 4u64, 5.0)
  let mut step: i64 = 0i64
  let mut last_loss: f64 = 0.0
  while step < 160i64 {
    last_loss = optim_mse_loss_grad(w, wt, wg, 5i64)
    optim_sgd_step(w, wg, wv, 5i64, 0.2, 0.85, 0.0)
    step = step + 1i64
  }
  pf(last_loss)
  r6_free(w) r6_free(wt) r6_free(wg) r6_free(wv)

  // 2d. Gradient norm clipping: [3.0, 4.0] (norm=5.0) clipped to max_norm=2.0 -> [1.2, 1.6]
  let cg: Handle = r6_alloc(16u64)
  r6_setf64(cg, 0u64, 3.0) r6_setf64(cg, 1u64, 4.0)
  pf(optim_grad_clip_norm(cg, 2i64, 2.0))
  pf(r6_getf64(cg, 0u64))
  pf(r6_getf64(cg, 1u64))
  r6_free(cg)

  // 2e. Cosine LR schedule (warmup=10, total=110, max=0.1, min=0.01)
  pf(optim_cosine_lr(0i64, 10i64, 110i64, 0.1, 0.01))
  pf(optim_cosine_lr(5i64, 10i64, 110i64, 0.1, 0.01))
  pf(optim_cosine_lr(10i64, 10i64, 110i64, 0.1, 0.01))
  pf(optim_cosine_lr(60i64, 10i64, 110i64, 0.1, 0.01))
  pf(optim_cosine_lr(110i64, 10i64, 110i64, 0.1, 0.01))

  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'test_optim', app, [modObjs.optim], [modRmis.optim]);
      assert.equal(res.status, 0, `test_optim failed (${res.status}): ${res.stderr}`);
      const lines = res.stdout.trim().split('\n');
      let idx = 0;
      const nf = () => bitsToF64(lines[idx++]);

      // 2a. MSE: diffs = [0.5, -1, 1, -1, 2], sq = [0.25, 1, 1, 1, 4], sum=7.25, mean=1.45
      assertClose(nf(), 1.45, 1e-12, 'mse loss');
      for (const d of [0.5, -1.0, 1.0, -1.0, 2.0]) {
        assertClose(nf(), (2.0 / 5.0) * d, 1e-12, 'mse grad');
      }

      // 2b. Cross-Entropy + gradcheck
      const logits = [1.2, -0.5, 2.1, 0.3, -1.4];
      const lse = Math.log(logits.reduce((a, v) => a + Math.exp(v), 0));
      assertClose(nf(), lse - logits[2], 1e-12, 'cross-entropy loss');
      assert.ok(nf() < 1e-7, 'cross-entropy finite-diff gradcheck');
      assertClose(nf(), 0.0, 1e-12, 'cross-entropy grad sum == 0');

      // 2c. SGD+momentum convergence
      assert.ok(nf() < 1e-8, 'SGD+momentum failed to converge convex quadratic');

      // 2d. Grad clip
      assertClose(nf(), 5.0, 1e-12, 'pre-clip norm');
      assertClose(nf(), 1.2, 1e-12, 'clipped g[0]');
      assertClose(nf(), 1.6, 1e-12, 'clipped g[1]');

      // 2e. Cosine LR
      assertClose(nf(), 0.0, 1e-14, 'lr step 0');
      assertClose(nf(), 0.05, 1e-14, 'lr half warmup');
      assertClose(nf(), 0.1, 1e-14, 'lr peak');
      assertClose(nf(), 0.055, 1e-12, 'lr midpoint');
      assertClose(nf(), 0.01, 1e-14, 'lr end');

      assert.equal(lines[idx++], '0', 's6_optim leaked vheap handles');
      assert.equal(idx, lines.length);
    });

    await t.test('3. End-to-end 2-layer MLP XOR training convergence with AdamW + CosineLR + ELF hygiene', () => {
      const app = `program
import s6_nn
import s6_optim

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

// Deterministic symmetric weight init in [-0.75, 0.75]
fn init_weights(h: Handle, n: i64, seed: u64) -> i64 {
  let mut st: u64 = seed
  let mut i: i64 = 0i64
  while i < n {
    st = st + 0x9E3779B97F4A7C15u64
    let mut z: u64 = st
    z = (z ^ (z >> 30u64)) * 0xBF58476D1CE4E5B9u64
    z = (z ^ (z >> 27u64)) * 0x94D049BB133111EBu64
    z = z ^ (z >> 31u64)
    let u: f64 = f64(z >> 11u64) * (1.0 / 9007199254740992.0)
    r6_setf64(h, u64(i), (u * 2.0 - 1.0) * 0.75)
    i = i + 1i64
  }
  return 0i64
}

fn main() -> i64 {
  // 2-layer MLP: 2 -> 8 (ReLU) -> 2 (Cross-Entropy) solving non-linear XOR!
  let w1: Handle = r6_alloc(128u64)  // 8 x 2
  let b1: Handle = r6_alloc(64u64)   // 8
  let w2: Handle = r6_alloc(128u64)  // 2 x 8
  let b2: Handle = r6_alloc(16u64)   // 2
  init_weights(w1, 16i64, 42u64)
  init_weights(w2, 16i64, 99u64)
  // Small positive bias on hidden units avoids dead ReLUs at start
  let mut bi: i64 = 0i64
  while bi < 8i64 {
    r6_setf64(b1, u64(bi), 0.1)
    bi = bi + 1i64
  }

  // Gradients & AdamW moment buffers
  let dw1: Handle = r6_alloc(128u64) let m_w1: Handle = r6_alloc(128u64) let v_w1: Handle = r6_alloc(128u64)
  let db1: Handle = r6_alloc(64u64)  let m_b1: Handle = r6_alloc(64u64)  let v_b1: Handle = r6_alloc(64u64)
  let dw2: Handle = r6_alloc(128u64) let m_w2: Handle = r6_alloc(128u64) let v_w2: Handle = r6_alloc(128u64)
  let db2: Handle = r6_alloc(16u64)  let m_b2: Handle = r6_alloc(16u64)  let v_b2: Handle = r6_alloc(16u64)

  // Scratch activations & backprop buffers
  let xin: Handle = r6_alloc(16u64)
  let h_pre: Handle = r6_alloc(64u64)
  let h_act: Handle = r6_alloc(64u64)
  let logits: Handle = r6_alloc(16u64)
  let d_logits: Handle = r6_alloc(16u64)
  let d_hact: Handle = r6_alloc(64u64)
  let d_hpre: Handle = r6_alloc(64u64)
  let d_x: Handle = r6_alloc(16u64)

  let epochs: i64 = 400i64
  let mut init_loss: f64 = 0.0
  let mut final_loss: f64 = 0.0
  let mut ep: i64 = 1i64
  while ep <= epochs {
    optim_zero_grad(dw1, 16i64)
    optim_zero_grad(db1, 8i64)
    optim_zero_grad(dw2, 16i64)
    optim_zero_grad(db2, 2i64)

    let mut loss_sum: f64 = 0.0
    let mut s: i64 = 0i64
    while s < 4i64 {
      let x0: f64 = if (s & 1i64) != 0i64 { 1.0 } else { 0.0 }
      let x1: f64 = if (s & 2i64) != 0i64 { 1.0 } else { 0.0 }
      let target: i64 = ((s & 1i64) ^ ((s >> 1i64) & 1i64))
      r6_setf64(xin, 0u64, x0)
      r6_setf64(xin, 1u64, x1)

      nn_linear_fwd(xin, w1, b1, h_pre, 2i64, 8i64)
      nn_relu_f64(h_pre, h_act, 8i64)
      nn_linear_fwd(h_act, w2, b2, logits, 8i64, 2i64)
      loss_sum = loss_sum + optim_cross_entropy_loss_grad(logits, target, d_logits, 2i64)

      nn_linear_bwd(h_act, w2, d_logits, d_hact, dw2, db2, 8i64, 2i64)
      nn_relu_bwd_f64(h_pre, d_hact, d_hpre, 8i64)
      nn_linear_bwd(xin, w1, d_hpre, d_x, dw1, db1, 2i64, 8i64)
      s = s + 1i64
    }

    let avg_loss: f64 = loss_sum * 0.25
    if ep == 1i64 { init_loss = avg_loss }
    final_loss = avg_loss

    let lr: f64 = optim_cosine_lr(ep, 20i64, epochs, 0.05, 0.005)
    optim_grad_clip_norm(dw1, 16i64, 5.0)
    optim_grad_clip_norm(dw2, 16i64, 5.0)
    optim_adamw_step(w1, dw1, m_w1, v_w1, 16i64, ep, lr, 0.9, 0.999, 1.0e-8, 0.001)
    optim_adamw_step(b1, db1, m_b1, v_b1, 8i64, ep, lr, 0.9, 0.999, 1.0e-8, 0.0)
    optim_adamw_step(w2, dw2, m_w2, v_w2, 16i64, ep, lr, 0.9, 0.999, 1.0e-8, 0.001)
    optim_adamw_step(b2, db2, m_b2, v_b2, 2i64, ep, lr, 0.9, 0.999, 1.0e-8, 0.0)
    ep = ep + 1i64
  }

  pf(init_loss)
  pf(final_loss)

  // Evaluate predictions on all 4 XOR corners
  let mut correct: i64 = 0i64
  let mut s: i64 = 0i64
  while s < 4i64 {
    let x0: f64 = if (s & 1i64) != 0i64 { 1.0 } else { 0.0 }
    let x1: f64 = if (s & 2i64) != 0i64 { 1.0 } else { 0.0 }
    let target: i64 = ((s & 1i64) ^ ((s >> 1i64) & 1i64))
    r6_setf64(xin, 0u64, x0)
    r6_setf64(xin, 1u64, x1)
    nn_linear_fwd(xin, w1, b1, h_pre, 2i64, 8i64)
    nn_relu_f64(h_pre, h_act, 8i64)
    nn_linear_fwd(h_act, w2, b2, logits, 8i64, 2i64)
    let pred: i64 = nn_argmax_f64(logits, 2i64)
    if pred == target { correct = correct + 1i64 }
    r6_print_i64(pred)
    s = s + 1i64
  }
  r6_print_i64(correct)

  // Free all 24 handles
  r6_free(w1) r6_free(b1) r6_free(w2) r6_free(b2)
  r6_free(dw1) r6_free(m_w1) r6_free(v_w1)
  r6_free(db1) r6_free(m_b1) r6_free(v_b1)
  r6_free(dw2) r6_free(m_w2) r6_free(v_w2)
  r6_free(db2) r6_free(m_b2) r6_free(v_b2)
  r6_free(xin) r6_free(h_pre) r6_free(h_act) r6_free(logits)
  r6_free(d_logits) r6_free(d_hact) r6_free(d_hpre) r6_free(d_x)

  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const allObjs = [modObjs.nn, modObjs.optim];
      const allRmis = [modRmis.nn, modRmis.optim];
      const { res, exePath } = compileAndRun(rc6, rt6Obj, tmp, 'test_mlp_xor', app, allObjs, allRmis);
      assert.equal(res.status, 0, `test_mlp_xor failed (${res.status}): ${res.stderr}`);
      assertCleanElfExe(exePath);

      const lines = res.stdout.trim().split('\n');
      const initLoss = bitsToF64(lines[0]);
      const finalLoss = bitsToF64(lines[1]);
      const preds = [Number(lines[2]), Number(lines[3]), Number(lines[4]), Number(lines[5])];
      const correct = Number(lines[6]);
      const liveHandles = lines[7];

      t.diagnostic(`MLP XOR AdamW (400 epochs): init_loss=${initLoss.toFixed(4)} -> final_loss=${finalLoss.toFixed(6)}, acc=${correct}/4, preds=[${preds.join(',')}]`);
      assert.ok(initLoss > 0.5, `unexpectedly low init_loss=${initLoss}`);
      assert.ok(finalLoss < 0.02, `MLP did not converge: final_loss=${finalLoss}`);
      assert.deepEqual(preds, [0, 1, 1, 0], 'XOR predictions mismatch');
      assert.equal(correct, 4, 'expected 4/4 XOR accuracy');
      assert.equal(liveHandles, '0', 'MLP training leaked vheap handles');
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
