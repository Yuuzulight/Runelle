'use strict';

// End-to-end verification suite for Wave 15 Track 4:
//   - bootstrap/linux/x64/stage4/runtime-stage4-cuda.c (dlopen dynamic CUDA Driver API, zero -lcuda)
//   - stdlib/stage4/gpu.runelle (all 31 r4_cuda_* wrappers + device query & CPU fallback helpers)
//   - apps/stage4/rllm.runelle (pure Stage-4 GGUF v3 Q8_0 Llama Transformer inference engine)
//   - compiler/cuda-kit/home-rtx5080-all.sh (--verify-rllm) & runelle-colab-gpu.ipynb (nbformat 4.5)

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const BOOT_DIR = path.join(REPO_ROOT, 'bootstrap');
const X64_DIR = path.join(BOOT_DIR, 'linux', 'x64');
const STAGE4_DIR = path.join(X64_DIR, 'stage4');
const STDLIB_S4_DIR = path.join(REPO_ROOT, 'stdlib', 'stage4');
const APPS_S4_DIR = path.join(REPO_ROOT, 'apps', 'stage4');

const RC4_SRC = path.join(STAGE4_DIR, 'runellec4.runelle');
const RC4OPT_SRC = path.join(STAGE4_DIR, 'runellec4-opt.runelle');
const PTX_SRC = path.join(STAGE4_DIR, 'runellec-ptx.runelle');
const RT4_SRC = path.join(STAGE4_DIR, 'runtime-stage4.c');
const RT4CU_SRC = path.join(STAGE4_DIR, 'runtime-stage4-cuda.c');
const RLLM_SRC = path.join(APPS_S4_DIR, 'rllm.runelle');
const GPU_MOD_SRC = path.join(STDLIB_S4_DIR, 'gpu.runelle');
const DRIVER_SH = path.join(STAGE4_DIR, 'stage4-build.sh');
const RTX_SCRIPT = path.join(REPO_ROOT, 'compiler', 'cuda-kit', 'home-rtx5080-all.sh');
const COLAB_NB = path.join(REPO_ROOT, 'compiler', 'cuda-kit', 'runelle-colab-gpu.ipynb');

const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };
const SKIP = process.platform !== 'linux' || process.arch !== 'x64';

const EXPECTED_CUDA_EXPORTS = [
  'r4_cuda_alloc',
  'r4_cuda_available',
  'r4_cuda_compute_cap',
  'r4_cuda_d2d_async',
  'r4_cuda_dev_ptr_hi',
  'r4_cuda_dev_ptr_lo',
  'r4_cuda_device_name',
  'r4_cuda_dtoh',
  'r4_cuda_dtoh_async',
  'r4_cuda_free',
  'r4_cuda_graph_begin_capture',
  'r4_cuda_graph_end_launch',
  'r4_cuda_graph_free',
  'r4_cuda_host_alloc_pinned',
  'r4_cuda_host_free_pinned',
  'r4_cuda_htod',
  'r4_cuda_htod_async',
  'r4_cuda_init',
  'r4_cuda_ipc_close',
  'r4_cuda_ipc_export',
  'r4_cuda_ipc_import',
  'r4_cuda_launch_q8_matvec',
  'r4_cuda_launch_rmsnorm',
  'r4_cuda_launch_softmax',
  'r4_cuda_load_ptx',
  'r4_cuda_shutdown',
  'r4_cuda_stream_create',
  'r4_cuda_stream_destroy',
  'r4_cuda_stream_sync',
  'r4_cuda_sync',
  'r4_cuda_unload_mod',
];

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

function makePoisonEnv(tmpRoot) {
  const pdir = path.join(tmpRoot, 'poison-bin');
  fs.mkdirSync(pdir, { recursive: true });
  for (const tool of ['node', 'rustc', 'as']) {
    const p = path.join(pdir, tool);
    fs.writeFileSync(p, '#!/bin/sh\necho "POISONED ' + tool + '" >&2\nexit 99\n');
    fs.chmodSync(p, 0o755);
  }
  return { PATH: `${pdir}:/usr/bin:/bin`, LC_ALL: 'C' };
}

function assertCleanElfExe(exePath, env) {
  const ph = execFileSync('readelf', ['-lW', exePath], { encoding: 'utf8', env, timeout: 15000 });
  assert.match(ph, /GNU_STACK.* RW /, `${exePath} must have non-executable GNU_STACK RW`);
  const dyn = execFileSync('readelf', ['-d', exePath], { encoding: 'utf8', env, timeout: 15000 });
  const needed = dyn.split('\n').filter(l => l.includes('(NEEDED)'));
  assert.equal(needed.length, 1, `expected only libc.so.6 NEEDED in ${exePath}, got:\n${needed.join('\n')}`);
  assert.match(needed[0], /\[libc\.so\.6\]/);
}

function bootstrapStage4(rootDir) {
  const dir = path.join(rootDir, 'rc3-seed');
  fs.mkdirSync(dir);
  const entrySrc = fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'entry.S'), 'utf8')
    .replace(/^\.endmacro$/gm, '.endm');
  fs.writeFileSync(path.join(dir, 'entry.S'), entrySrc);
  fs.copyFileSync(path.join(BOOT_DIR, 'darwin', 'runtime.c'), path.join(dir, 'runtime.c'));

  const entryObj = path.join(dir, 'entry.o');
  const runtimeObj = path.join(dir, 'runtime.o');
  const rt4Obj = path.join(rootDir, 'runtime-stage4.o');
  const rt4cuObj = path.join(rootDir, 'runtime-stage4-cuda.o');

  execFileSync('cc', [
    '-c', 'entry.S', '-D__exit=_exit',
    ...['start', 'read', 'write', 'get', 'put', 'abort'].map(s => `-D_runelle_${s}=runelle_${s}`),
    '-o', entryObj,
  ], { cwd: dir, env: CLEAN_ENV, timeout: 15000 });
  execFileSync('cc', ['-O2', '-c', 'runtime.c', '-o', runtimeObj], { cwd: dir, env: CLEAN_ENV, timeout: 15000 });
  execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT4_SRC, '-o', rt4Obj], {
    env: CLEAN_ENV, timeout: 15000,
  });
  execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic', '-c', RT4CU_SRC, '-o', rt4cuObj], {
    env: CLEAN_ENV, timeout: 15000,
  });

  const snapSrc = fs.readFileSync(path.join(BOOT_DIR, 'compiler.runelle'));
  const histSrc = fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'compiler-f8228236.runelle'));
  const rc3Src = fs.readFileSync(path.join(X64_DIR, 'runellec.runelle'));
  fs.writeFileSync(path.join(dir, 'hist.runelle'), histSrc);
  execFileSync(process.execPath, [path.join(BOOT_DIR, 'seed.js'), 'hist.runelle', 'seed.bin'], {
    cwd: dir, timeout: 15000,
  });

  const wrapLink = (name, raw) => {
    fs.writeFileSync(path.join(dir, `${name}.raw`), raw);
    execFileSync('as', ['--64', '-o', `${name}.o`], {
      cwd: dir, env: CLEAN_ENV,
      input: `.section .runelle,"ax",@progbits\n.globl _blobcode\n_blobcode:\n.incbin "${name}.raw"\n`,
      timeout: 15000,
    });
    execFileSync('cc', [runtimeObj, entryObj, `${name}.o`, '-Wl,-z,noexecstack', '-o', name], {
      cwd: dir, env: CLEAN_ENV, timeout: 15000,
    });
    return path.join(dir, name);
  };

  const s0 = wrapLink('s0', fs.readFileSync(path.join(dir, 'seed.bin')));
  const hist = wrapLink('hist', mustBounded(s0, histSrc, dir, CLEAN_ENV));
  const s1 = wrapLink('s1', mustBounded(hist, snapSrc, dir, CLEAN_ENV));
  const s3 = wrapLink('s3', mustBounded(s1, snapSrc, dir, CLEAN_ENV));
  const rc1 = wrapLink('rc1', mustBounded(s3, rc3Src, dir, CLEAN_ENV));
  const rc2Obj = path.join(dir, 'rc2.o');
  fs.writeFileSync(rc2Obj, mustBounded(rc1, rc3Src, dir, CLEAN_ENV));
  execFileSync('cc', [runtimeObj, entryObj, rc2Obj, '-Wl,-z,noexecstack', '-o', 'rc2'], {
    cwd: dir, env: CLEAN_ENV, timeout: 15000,
  });
  const rc3Obj = path.join(dir, 'rc3.o');
  fs.writeFileSync(rc3Obj, mustBounded(path.join(dir, 'rc2'), rc3Src, dir, CLEAN_ENV));
  execFileSync('cc', [runtimeObj, entryObj, rc3Obj, '-Wl,-z,noexecstack', '-o', 'rc3'], {
    cwd: dir, env: CLEAN_ENV, timeout: 15000,
  });

  const poisonEnv = makePoisonEnv(rootDir);
  const outDir = path.join(rootDir, 's4');
  execFileSync('/bin/sh', [
    DRIVER_SH, 'bootstrap',
    '--runellec3', path.join(dir, 'rc3'),
    '--entry-obj', entryObj,
    '--runtime-obj', rt4Obj,
    '--out-dir', outDir,
  ], { env: poisonEnv, timeout: 60000 });

  const rc4Bin = path.join(outDir, 'rc4_3');
  const rc4optSrc = fs.readFileSync(RC4OPT_SRC);
  const rc4optObj = path.join(outDir, 'rc4opt.o');
  fs.writeFileSync(rc4optObj, mustBounded(rc4Bin, rc4optSrc, outDir, poisonEnv));
  const rc4optBin = path.join(outDir, 'rc4opt_3');
  execFileSync('cc', [rt4Obj, rc4optObj, '-Wl,-z,noexecstack', '-o', rc4optBin], {
    env: poisonEnv, timeout: 15000,
  });
  const rc4optObj2 = path.join(outDir, 'rc4opt_2.o');
  fs.writeFileSync(rc4optObj2, mustBounded(rc4optBin, rc4optSrc, outDir, poisonEnv));
  execFileSync('cc', [rt4Obj, rc4optObj2, '-Wl,-z,noexecstack', '-o', rc4optBin], {
    env: poisonEnv, timeout: 15000,
  });

  const ptxBin = path.join(outDir, 'runellec-ptx');
  execFileSync('/bin/sh', [
    DRIVER_SH, 'build',
    '--rc4', rc4Bin, '--runtime-obj', rt4Obj,
    PTX_SRC, '-o', ptxBin,
  ], { env: poisonEnv, timeout: 30000 });

  return { poisonEnv, rt4Obj, rt4cuObj, rc4Bin, rc4optBin, ptxBin };
}

// ============================================================================
// GGUF v3 Q8_0 Tiny Llama Model Generator
// ============================================================================

const f32Arr = new Float32Array(1);
const u32View = new Uint32Array(f32Arr.buffer);
const f2bits = x => { f32Arr[0] = Math.fround(x); return u32View[0] >>> 0; };
const bits2f = b => { u32View[0] = b >>> 0; return f32Arr[0]; };
const bitsHex = b => (b >>> 0).toString(16).padStart(8, '0');
const canon = b => { const u = b >>> 0; return u === 0x80000000 ? 0 : u; };

function f32ToF16(v) {
  const x = f2bits(v);
  const s = (x >>> 16) & 0x8000;
  const e = ((x >>> 23) & 0xff) - 127 + 15;
  const m = x & 0x007fffff;
  if (e <= 0) return s;
  if (e >= 31) return s | 0x7c00;
  return s | (e << 10) | ((m + 0x1000) >>> 13);
}

function f16ToF32Bits(h) {
  const s = ((h & 0x8000) << 16) >>> 0;
  const e = (h >>> 10) & 31;
  let m = h & 1023;
  if (e === 0) {
    if (m === 0) return 0;
    let ne = 113;
    while ((m & 1024) === 0) { m <<= 1; ne--; }
    return (s | (ne << 23) | ((m & 1023) << 13)) >>> 0;
  }
  return (s | ((e + 112) << 23) | (m << 13)) >>> 0;
}

function buildTinyGguf(opts = {}) {
  const {
    nLayers = 2,
    dim = 32,
    ffDim = 64,
    nHeads = 4,
    nKvHeads = 2,
    vocab = 64,
    eps = 1e-5,
    ropeBase = 10000.0,
    seed0 = 0x13579bdf,
    tieOutput = false,
  } = opts;
  const kvDim = (dim / nHeads) * nKvHeads;
  let seed = seed0 >>> 0;
  const rng = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return ((seed >>> 8) / 16777216) - 0.5;
  };

  const makeQ8 = (cols, rows, scale) => {
    const nblk = cols / 32;
    const buf = Buffer.alloc(rows * nblk * 34);
    const blocks = [];
    for (let r = 0; r < rows; r++) {
      for (let bk = 0; bk < nblk; bk++) {
        const d16 = f32ToF16(scale * (0.7 + 0.6 * ((r + bk) % 5) / 4));
        const off = (r * nblk + bk) * 34;
        buf.writeUInt16LE(d16, off);
        const qs = new Int8Array(32);
        for (let j = 0; j < 32; j++) {
          const q = Math.max(-127, Math.min(127, Math.round(rng() * 140)));
          qs[j] = q;
          buf.writeInt8(q, off + 2 + j);
        }
        blocks.push({ d16, qs });
      }
    }
    return { type: 8, cols, rows, data: buf, blocks };
  };

  const makeF32Vec = (len, base, spread) => {
    const data = Buffer.alloc(len * 4);
    const bits = new Uint32Array(len);
    for (let i = 0; i < len; i++) {
      const v = base + rng() * spread;
      const b = canon(f2bits(v));
      bits[i] = b;
      data.writeUInt32LE(b, i * 4);
    }
    return { type: 0, cols: len, rows: 1, data, bits };
  };

  const tensors = {};
  const tList = [];
  const add = (name, dims, t) => {
    tensors[name] = t;
    tList.push({ name, dims, ...t });
  };

  add('token_embd.weight', [dim, vocab], makeQ8(dim, vocab, 0.03));
  add('output_norm.weight', [dim], makeF32Vec(dim, 1.0, 0.4));
  if (!tieOutput) {
    add('output.weight', [dim, vocab], makeQ8(dim, vocab, 0.03));
  }
  for (let l = 0; l < nLayers; l++) {
    add(`blk.${l}.attn_norm.weight`, [dim], makeF32Vec(dim, 1.0, 0.4));
    add(`blk.${l}.attn_q.weight`, [dim, dim], makeQ8(dim, dim, 0.02));
    add(`blk.${l}.attn_k.weight`, [dim, kvDim], makeQ8(dim, kvDim, 0.02));
    add(`blk.${l}.attn_v.weight`, [dim, kvDim], makeQ8(dim, kvDim, 0.02));
    add(`blk.${l}.attn_output.weight`, [dim, dim], makeQ8(dim, dim, 0.02));
    add(`blk.${l}.ffn_norm.weight`, [dim], makeF32Vec(dim, 1.0, 0.4));
    add(`blk.${l}.ffn_gate.weight`, [dim, ffDim], makeQ8(dim, ffDim, 0.015));
    add(`blk.${l}.ffn_up.weight`, [dim, ffDim], makeQ8(dim, ffDim, 0.015));
    add(`blk.${l}.ffn_down.weight`, [ffDim, dim], makeQ8(ffDim, dim, 0.015));
  }

  const vocabToks = Array.from({ length: vocab }, (_, i) => (i === 1 ? '<bos>' : `t${i}`));
  const u32 = v => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0, 0); return b; };
  const u64 = v => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v), 0); return b; };
  const f32b = v => u32(f2bits(v));
  const str = s => { const sb = Buffer.from(s, 'utf8'); return Buffer.concat([u64(sb.length), sb]); };
  const kv = (k, t, vb) => Buffer.concat([str(k), u32(t), vb]);
  const tokArr = Buffer.concat([u32(8), u64(vocabToks.length), ...vocabToks.map(str)]);
  const scoreArr = Buffer.concat([u32(6), u64(vocabToks.length), ...vocabToks.map((_, i) => f32b(i * 0.1))]);

  const kvs = [
    kv('general.architecture', 8, str('llama')),
    kv('general.alignment', 4, u32(32)),
    kv('general.quantization_version', 4, u32(2)),
    kv('custom.flag', 7, Buffer.from([1])),
    kv('custom.u64', 10, u64(123456789)),
    kv('llama.block_count', 4, u32(nLayers)),
    kv('llama.embedding_length', 4, u32(dim)),
    kv('llama.feed_forward_length', 4, u32(ffDim)),
    kv('llama.attention.head_count', 4, u32(nHeads)),
    kv('llama.attention.head_count_kv', 4, u32(nKvHeads)),
    kv('llama.attention.layer_norm_rms_epsilon', 6, f32b(eps)),
    kv('llama.rope.freq_base', 6, f32b(ropeBase)),
    kv('tokenizer.ggml.tokens', 9, tokArr),
    kv('tokenizer.ggml.scores', 9, scoreArr),
  ];

  const chunks = [];
  let pos = 0;
  const push = b => { chunks.push(b); pos += b.length; };
  push(Buffer.from('GGUF'));
  push(u32(3));
  push(u64(tList.length));
  push(u64(kvs.length));
  for (const k of kvs) push(k);
  let rel = 0;
  for (const t of tList) {
    push(str(t.name));
    push(u32(t.dims.length));
    for (const d of t.dims) push(u64(d));
    push(u32(t.type));
    push(u64(rel));
    rel += t.data.length;
  }
  const pad = (32 - (pos % 32)) % 32;
  if (pad) push(Buffer.alloc(pad));
  for (const t of tList) push(t.data);

  return {
    buffer: Buffer.concat(chunks),
    meta: { nLayers, dim, ffDim, nHeads, nKvHeads, vocab, epsBits: f2bits(eps), ropeBaseBits: f2bits(ropeBase), kvDim, headDim: dim / nHeads, tieOutput },
    tensors,
    vocabToks,
  };
}

// ============================================================================
// Independent JS Float32 Transformer Oracles:
//   1) strictRN = true : exact non-fused FP32 RN matching rllm + PTX kernels
//   2) strictRN = false: textbook Math.exp / Math.sin / Math.cos / Math.pow
// ============================================================================

function runJsLlamaOracle(model, promptTokens, maxTokens, opts = {}) {
  const { strictRN = true, temp = 0, topK = 0, seed = 42 } = opts;
  const { nLayers, dim, ffDim, nHeads, nKvHeads, vocab, epsBits, ropeBaseBits, kvDim, headDim, tieOutput } = model.meta;
  const kvGroup = nHeads / nKvHeads;
  const T = model.tensors;

  const fAdd = (a, b) => Math.fround(a + b);
  const fSub = (a, b) => Math.fround(a - b);
  const fMul = (a, b) => Math.fround(a * b);
  const fDiv = (a, b) => Math.fround(a / b);
  const fSqrt = a => Math.fround(Math.sqrt(a));

  const expMinimaxRN = zIn => {
    const z = Math.fround(zIn);
    if (z === 0) return 1.0;
    if (z < bits2f(0xc2ae0000)) return 0.0;
    let k = Math.round(fMul(z, bits2f(0x3fb8aa3b)));
    if (k > 0) k = 0;
    if (k < -126) return 0.0;
    const fk = Math.fround(k);
    let r = fSub(z, fMul(fk, bits2f(0x3f317200)));
    r = fSub(r, fMul(fk, bits2f(0x35bfbe8e)));
    let p = bits2f(0x39500d01);
    p = fAdd(fMul(p, r), bits2f(0x3ab60b61));
    p = fAdd(fMul(p, r), bits2f(0x3c088889));
    p = fAdd(fMul(p, r), bits2f(0x3d2aaaab));
    p = fAdd(fMul(p, r), bits2f(0x3e2aaaab));
    p = fAdd(fMul(p, r), bits2f(0x3f000000));
    p = fAdd(fMul(p, r), 1.0);
    p = fAdd(fMul(p, r), 1.0);
    return fMul(p, bits2f(((k + 127) << 23) >>> 0));
  };

  const fExpNeg = z => (strictRN ? expMinimaxRN(z) : Math.fround(Math.exp(z)));

  const lnRN = xIn => {
    const x = Math.fround(xIn);
    if (x === 1.0) return 0.0;
    const xb = f2bits(x);
    let k = ((xb >>> 23) & 0xff) - 127;
    let mf = bits2f((127 << 23) | (xb & 0x007fffff));
    if (mf > bits2f(0x3fb504f3)) {
      mf = fMul(mf, 0.5);
      k++;
    }
    const t = fDiv(fSub(mf, 1.0), fAdd(mf, 1.0));
    const t2 = fMul(t, t);
    let p = bits2f(0x3d9d89d9);
    p = fAdd(fMul(p, t2), bits2f(0x3dba2e8c));
    p = fAdd(fMul(p, t2), bits2f(0x3de38e39));
    p = fAdd(fMul(p, t2), bits2f(0x3e124925));
    p = fAdd(fMul(p, t2), bits2f(0x3e4ccccd));
    p = fAdd(fMul(p, t2), bits2f(0x3eaaaaab));
    p = fAdd(fMul(p, t2), 1.0);
    return fAdd(fMul(Math.fround(k), bits2f(0x3f317218)), fMul(fMul(2.0, t), p));
  };

  const sincosRN = angle => {
    const q = Math.round(fMul(angle, bits2f(0x3f22f983)));
    const fq = Math.fround(q);
    let r = fSub(angle, fMul(fq, bits2f(0x3fc90f00)));
    r = fSub(r, fMul(fq, bits2f(0x37daa200)));
    r = fSub(r, fMul(fq, bits2f(0x2e85a300)));
    const r2 = fMul(r, r);
    let cp = bits2f(0x37d00d01);
    cp = fAdd(fMul(cp, r2), bits2f(0xbab60b61));
    cp = fAdd(fMul(cp, r2), bits2f(0x3d2aaaab));
    cp = fAdd(fMul(cp, r2), bits2f(0xbf000000));
    const c = fAdd(fMul(cp, r2), 1.0);
    let sp = bits2f(0x3638ef1d);
    sp = fAdd(fMul(sp, r2), bits2f(0xb9500d01));
    sp = fAdd(fMul(sp, r2), bits2f(0x3c088889));
    sp = fAdd(fMul(sp, r2), bits2f(0xbe2aaaab));
    const s = fAdd(fMul(fMul(sp, r2), r), r);
    const quad = q & 3;
    if (quad === 0) return [c, s];
    if (quad === 1) return [Math.fround(-s), c];
    if (quad === 2) return [Math.fround(-c), Math.fround(-s)];
    return [s, Math.fround(-c)];
  };

  const fSilu = z => {
    if (z === 0) return 0;
    if (z > 0) return fDiv(z, fAdd(1.0, fExpNeg(Math.fround(-z))));
    const e = fExpNeg(z);
    return fDiv(fMul(z, e), fAdd(1.0, e));
  };

  const readRow = (t, row) => {
    const out = new Float32Array(t.cols);
    if (t.type === 0) {
      for (let j = 0; j < t.cols; j++) out[j] = bits2f(t.bits[j]);
      return out;
    }
    const nblk = t.cols / 32;
    for (let bk = 0; bk < nblk; bk++) {
      const b = t.blocks[row * nblk + bk];
      const d = bits2f(f16ToF32Bits(b.d16));
      for (let j = 0; j < 32; j++) out[bk * 32 + j] = fMul(Math.fround(b.qs[j]), d);
    }
    return out;
  };

  const rmsnorm = (x, w, eps) => {
    let ss = 0;
    for (let j = 0; j < x.length; j++) ss = fAdd(ss, fMul(x[j], x[j]));
    const denom = fSqrt(fAdd(fDiv(ss, Math.fround(x.length)), eps));
    const out = new Float32Array(x.length);
    for (let j = 0; j < x.length; j++) out[j] = fMul(fDiv(x[j], denom), w[j]);
    return out;
  };

  const softmax = x => {
    let mx = x[0];
    for (let j = 1; j < x.length; j++) if (x[j] > mx) mx = x[j];
    let s = 0;
    const ex = new Float32Array(x.length);
    for (let j = 0; j < x.length; j++) {
      ex[j] = fExpNeg(fSub(x[j], mx));
      s = fAdd(s, ex[j]);
    }
    const out = new Float32Array(x.length);
    for (let j = 0; j < x.length; j++) out[j] = fDiv(ex[j], s);
    return out;
  };

  const matvec = (t, x) => {
    const out = new Float32Array(t.rows);
    const nblk = t.cols / 32;
    for (let r = 0; r < t.rows; r++) {
      let rowAcc = 0;
      for (let bk = 0; bk < nblk; bk++) {
        const b = t.blocks[r * nblk + bk];
        const d = bits2f(f16ToF32Bits(b.d16));
        let bAcc = 0;
        for (let j = 0; j < 32; j++) {
          bAcc = fAdd(bAcc, fMul(Math.fround(b.qs[j]), x[bk * 32 + j]));
        }
        rowAcc = fAdd(rowAcc, fMul(bAcc, d));
      }
      out[r] = rowAcc;
    }
    return out;
  };

  const maxSeq = Math.max(16, promptTokens.length + maxTokens);
  const kCache = Array.from({ length: nLayers }, () => new Float32Array(maxSeq * kvDim));
  const vCache = Array.from({ length: nLayers }, () => new Float32Array(maxSeq * kvDim));
  const half = headDim / 2;
  const ropeBase = bits2f(ropeBaseBits);
  const eps = bits2f(epsBits);
  const freqs = new Float32Array(half);
  const lnBase = lnRN(ropeBase);
  for (let i = 0; i < half; i++) {
    freqs[i] = strictRN
      ? expMinimaxRN(Math.fround(-fMul(fDiv(Math.fround(i * 2), Math.fround(headDim)), lnBase)))
      : Math.fround(Math.pow(ropeBase, -(i * 2) / headDim));
  }
  const applyRope = (vec, nh, pos) => {
    for (let h = 0; h < nh; h++) {
      const base = h * headDim;
      for (let i = 0; i < half; i++) {
        const ang = fMul(Math.fround(pos), freqs[i]);
        const [c, s] = strictRN ? sincosRN(ang) : [Math.fround(Math.cos(ang)), Math.fround(Math.sin(ang))];
        const x0 = vec[base + i * 2];
        const x1 = vec[base + i * 2 + 1];
        vec[base + i * 2] = fSub(fMul(x0, c), fMul(x1, s));
        vec[base + i * 2 + 1] = fAdd(fMul(x0, s), fMul(x1, c));
      }
    }
  };

  const invSqrtHd = fDiv(1.0, fSqrt(Math.fround(headDim)));
  let rngSt = seed | 0;
  const xorshift32 = () => {
    let x = rngSt;
    if (x === 0) x = 0x6d2b79f5;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    rngSt = x | 0;
    return x >>> 0;
  };

  const outTokens = [];
  const stepLogitsHex = [];
  const stepLogitsF32 = [];
  let curTok = promptTokens[0];
  const totalSteps = promptTokens.length + maxTokens - 1;

  for (let pos = 0; pos < totalSteps; pos++) {
    let x = readRow(T['token_embd.weight'], curTok);
    for (let l = 0; l < nLayers; l++) {
      const xb = rmsnorm(x, readRow(T[`blk.${l}.attn_norm.weight`], 0), eps);
      const q = matvec(T[`blk.${l}.attn_q.weight`], xb);
      const k = matvec(T[`blk.${l}.attn_k.weight`], xb);
      const v = matvec(T[`blk.${l}.attn_v.weight`], xb);
      applyRope(q, nHeads, pos);
      applyRope(k, nKvHeads, pos);
      kCache[l].set(k, pos * kvDim);
      vCache[l].set(v, pos * kvDim);
      const xb2 = new Float32Array(dim);
      for (let h = 0; h < nHeads; h++) {
        const kvh = Math.floor(h / kvGroup);
        const scores = new Float32Array(pos + 1);
        for (let t = 0; t <= pos; t++) {
          let dot = 0;
          for (let d = 0; d < headDim; d++) {
            dot = fAdd(dot, fMul(q[h * headDim + d], kCache[l][t * kvDim + kvh * headDim + d]));
          }
          scores[t] = fMul(dot, invSqrtHd);
        }
        const attn = softmax(scores);
        for (let d = 0; d < headDim; d++) {
          let acc = 0;
          for (let t = 0; t <= pos; t++) {
            acc = fAdd(acc, fMul(attn[t], vCache[l][t * kvDim + kvh * headDim + d]));
          }
          xb2[h * headDim + d] = acc;
        }
      }
      const o = matvec(T[`blk.${l}.attn_output.weight`], xb2);
      for (let i = 0; i < dim; i++) x[i] = fAdd(x[i], o[i]);

      const xbf = rmsnorm(x, readRow(T[`blk.${l}.ffn_norm.weight`], 0), eps);
      const gate = matvec(T[`blk.${l}.ffn_gate.weight`], xbf);
      const up = matvec(T[`blk.${l}.ffn_up.weight`], xbf);
      const hid = new Float32Array(ffDim);
      for (let i = 0; i < ffDim; i++) hid[i] = fMul(fSilu(gate[i]), up[i]);
      const down = matvec(T[`blk.${l}.ffn_down.weight`], hid);
      for (let i = 0; i < dim; i++) x[i] = fAdd(x[i], down[i]);
    }
    if (pos + 1 < promptTokens.length) {
      curTok = promptTokens[pos + 1];
    } else {
      const xf = rmsnorm(x, readRow(T['output_norm.weight'], 0), eps);
      const logits = matvec(tieOutput ? T['token_embd.weight'] : T['output.weight'], xf);
      stepLogitsF32.push(Array.from(logits));
      stepLogitsHex.push(Array.from(logits, v => bitsHex(canon(f2bits(v)))));
      let nextTok = 0;
      if (temp === 0) {
        for (let i = 1; i < vocab; i++) if (logits[i] > logits[nextTok]) nextTok = i;
      } else {
        const k = topK <= 0 || topK > vocab ? vocab : topK;
        const used = new Uint8Array(vocab);
        const ids = [];
        const vals = new Float32Array(k);
        const tF = Math.fround(temp);
        for (let j = 0; j < k; j++) {
          let bi = -1;
          for (let i = 0; i < vocab; i++) {
            if (!used[i] && (bi < 0 || logits[i] > logits[bi])) bi = i;
          }
          used[bi] = 1;
          ids.push(bi);
          vals[j] = fDiv(logits[bi], tF);
        }
        const probs = softmax(vals);
        const u = fDiv(Math.fround(xorshift32() >>> 8), Math.fround(16777216));
        let cdf = 0;
        nextTok = ids[k - 1];
        for (let j = 0; j < k; j++) {
          cdf = fAdd(cdf, probs[j]);
          if (u < cdf) { nextTok = ids[j]; break; }
        }
      }
      outTokens.push(nextTok);
      curTok = nextTok;
    }
  }
  return { outTokens, stepLogitsHex, stepLogitsF32 };
}

test('runtime-stage4-cuda.c compiles cleanly with gcc/clang -Werror -Wpedantic and exports exact 31 r4_cuda_* symbols', { skip: SKIP }, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-rt4cu-'));
  try {
    const gccObj = path.join(tmp, 'rt4cu-gcc.o');
    const clangObj = path.join(tmp, 'rt4cu-clang.o');
    execFileSync('gcc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic', '-c', RT4CU_SRC, '-o', gccObj], { env: CLEAN_ENV });
    execFileSync('clang', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic', '-c', RT4CU_SRC, '-o', clangObj], { env: CLEAN_ENV });
    const nm = execFileSync('nm', ['-g', '--defined-only', gccObj], { encoding: 'utf8', env: CLEAN_ENV });
    const syms = nm.trim().split('\n').map(l => l.trim().split(/\s+/).pop()).sort();
    assert.deepEqual(syms, EXPECTED_CUDA_EXPORTS);
    const gpuSrc = fs.readFileSync(GPU_MOD_SRC, 'utf8');
    for (const sym of EXPECTED_CUDA_EXPORTS) {
      assert.match(gpuSrc, new RegExp(`extern fn ${sym}\\(`), `gpu.runelle missing extern ${sym}`);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('rllm end-to-end: GGUF v3 Q8_0 16-token parity, --emit-ptx, CPU fallback, and mock CUDA Driver API traps', { skip: SKIP }, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-rllm-test-'));
  try {
    const { poisonEnv, rt4Obj, rt4cuObj, rc4Bin, rc4optBin, ptxBin } = bootstrapStage4(tmp);

    // 1. Compile rllm with rc4opt_3 (and verify rc4_3 also compiles cleanly)
    const comb = path.join(tmp, 'rllm-combined.runelle');
    fs.writeFileSync(comb, [
      fs.readFileSync(path.join(STDLIB_S4_DIR, 'mem.runelle'), 'utf8'),
      fs.readFileSync(path.join(STDLIB_S4_DIR, 'buf.runelle'), 'utf8'),
      fs.readFileSync(path.join(STDLIB_S4_DIR, 'io.runelle'), 'utf8'),
      fs.readFileSync(GPU_MOD_SRC, 'utf8'),
      fs.readFileSync(RLLM_SRC, 'utf8'),
    ].join('\n'));
    const rllmOptObj = path.join(tmp, 'rllm-opt.o');
    const rllmBin = path.join(tmp, 'rllm');
    fs.writeFileSync(rllmOptObj, mustBounded(rc4optBin, fs.readFileSync(comb), tmp, poisonEnv));
    execFileSync('cc', [rt4Obj, rt4cuObj, rllmOptObj, '-Wl,-z,noexecstack', '-o', rllmBin], { env: poisonEnv, timeout: 15000 });
    assertCleanElfExe(rllmBin, poisonEnv);
    const binSize = fs.statSync(rllmBin).size;
    assert(binSize < 150 * 1024, `expected rllm binary < 150 KiB, got ${binSize} bytes`);

    const rllmBaseObj = path.join(tmp, 'rllm-base.o');
    fs.writeFileSync(rllmBaseObj, mustBounded(rc4Bin, fs.readFileSync(comb), tmp, poisonEnv));
    assert(fs.statSync(rllmBaseObj).size > 0);

    // 2. --emit-ptx compiles cleanly through runellec-ptx across sm_75/sm_80/sm_89/sm_120
    const declRes = runBounded(rllmBin, ['--emit-ptx'], { env: poisonEnv });
    assert.equal(declRes.status, 0, declRes.stderr.toString());
    const declPath = path.join(tmp, 'rllm_decls.runelle');
    fs.writeFileSync(declPath, declRes.stdout);
    let ptx120 = '';
    for (const arch of ['sm_75', 'sm_80', 'sm_89', 'sm_120']) {
      const ptxRes = runBounded(ptxBin, ['--arch', arch, declPath], { env: poisonEnv });
      assert.equal(ptxRes.status, 0, `runellec-ptx ${arch} failed: ${ptxRes.stderr.toString()}`);
      const ptx = ptxRes.stdout.toString('utf8');
      assert.match(ptx, /\.version 8\.0/);
      assert.match(ptx, new RegExp(`\\.target ${arch}`));
      assert.match(ptx, /\.visible \.entry runelle_rmsnorm_f32/);
      assert.match(ptx, /\.visible \.entry runelle_softmax_f32/);
      assert.match(ptx, /\.visible \.entry runelle_q8_matvec_f32/);
      assert.match(ptx, /\.visible \.entry runelle_rllm_q8_scale_idx/);
      if (arch === 'sm_120') ptx120 = ptx;
    }
    const ptxPath = path.join(tmp, 'rllm_kernels.ptx');
    fs.writeFileSync(ptxPath, ptx120);

    // 3. Tiny GGUF v3 Q8_0 Llama model (2 layers, 4 heads, 2 kv-heads, dim=32, ff=64, vocab=64)
    const model = buildTinyGguf();
    const ggufPath = path.join(tmp, 'tiny-llama-q8.gguf');
    fs.writeFileSync(ggufPath, model.buffer);

    const promptTokens = [1, 7, 3];
    const maxTokens = 16;
    const cpuRes = runBounded(rllmBin, [
      '--model', ggufPath,
      '--backend', 'cpu',
      '--prompt-tokens', promptTokens.join(','),
      '--max-tokens', String(maxTokens),
      '--dump-logits',
    ], { env: poisonEnv });
    assert.equal(cpuRes.status, 0, cpuRes.stderr.toString());
    const cpuJson = JSON.parse(cpuRes.stdout.toString('utf8'));
    assert.equal(cpuJson.backend_requested, 'cpu');
    assert.equal(cpuJson.backend_active, 'cpu');
    assert.equal(cpuJson.layers, 2);
    assert.equal(cpuJson.heads, 4);
    assert.equal(cpuJson.kv_heads, 2);
    assert.equal(cpuJson.dim, 32);
    assert.equal(cpuJson.ff_dim, 64);
    assert.equal(cpuJson.vocab, 64);
    assert.equal(cpuJson.generated_tokens.length, 16);

    // 3a. Bit-exact RN parity across all 16 tokens & all 16*64=1024 logits
    const oracleRN = runJsLlamaOracle(model, promptTokens, maxTokens, { strictRN: true });
    assert.deepEqual(cpuJson.generated_tokens, oracleRN.outTokens, 'greedy tokens mismatch strict-RN oracle');
    assert.deepEqual(cpuJson.step_logits_hex, oracleRN.stepLogitsHex, 'logit bits mismatch strict-RN oracle');

    // 3b. Independent textbook Math.* Float32 oracle parity
    const oracleStd = runJsLlamaOracle(model, promptTokens, maxTokens, { strictRN: false });
    assert.deepEqual(cpuJson.generated_tokens, oracleStd.outTokens, 'greedy tokens mismatch textbook JS oracle');
    let maxAbsErr = 0;
    for (let s = 0; s < maxTokens; s++) {
      for (let v = 0; v < 64; v++) {
        const got = bits2f(parseInt(cpuJson.step_logits_hex[s][v], 16));
        const exp = oracleStd.stepLogitsF32[s][v];
        const err = Math.abs(got - exp);
        if (err > maxAbsErr) maxAbsErr = err;
      }
    }
    assert(maxAbsErr < 1e-4, `max abs logit error vs textbook oracle too high: ${maxAbsErr}`);

    // 3c. Deterministic top-k + temperature sampling parity
    const oracleSamp = runJsLlamaOracle(model, promptTokens, maxTokens, {
      strictRN: true, temp: 0.8, topK: 8, seed: 12345,
    });
    const sampRes = runBounded(rllmBin, [
      '--model', ggufPath, '--backend', 'cpu',
      '--prompt-tokens', promptTokens.join(','), '--max-tokens', String(maxTokens),
      '--temp', '0.8', '--top-k', '8', '--seed', '12345',
    ], { env: poisonEnv });
    assert.equal(sampRes.status, 0, sampRes.stderr.toString());
    const sampJson = JSON.parse(sampRes.stdout.toString('utf8'));
    assert.deepEqual(sampJson.generated_tokens, oracleSamp.outTokens);

    // 3d. Weight-tied output.weight omission
    const tiedModel = buildTinyGguf({ tieOutput: true, seed0: 0x2468ace1 });
    const tiedPath = path.join(tmp, 'tiny-tied.gguf');
    fs.writeFileSync(tiedPath, tiedModel.buffer);
    const tiedOracle = runJsLlamaOracle(tiedModel, [1, 2], 4, { strictRN: true });
    const tiedRes = runBounded(rllmBin, ['--model', tiedPath, '--prompt-tokens', '1,2', '--max-tokens', '4', '--dump-logits'], { env: poisonEnv });
    assert.equal(tiedRes.status, 0, tiedRes.stderr.toString());
    const tiedJson = JSON.parse(tiedRes.stdout.toString('utf8'));
    assert.deepEqual(tiedJson.generated_tokens, tiedOracle.outTokens);
    assert.deepEqual(tiedJson.step_logits_hex, tiedOracle.stepLogitsHex);

    // 3e. Reject malformed GGUF files cleanly (exit 2)
    const badMagic = Buffer.from(model.buffer);
    badMagic.write('XXXX', 0);
    const badMagicPath = path.join(tmp, 'bad-magic.gguf');
    fs.writeFileSync(badMagicPath, badMagic);
    assert.equal(runBounded(rllmBin, ['--model', badMagicPath], { env: poisonEnv }).status, 2);

    const badVer = Buffer.from(model.buffer);
    badVer.writeUInt32LE(2, 4);
    const badVerPath = path.join(tmp, 'bad-ver.gguf');
    fs.writeFileSync(badVerPath, badVer);
    assert.equal(runBounded(rllmBin, ['--model', badVerPath], { env: poisonEnv }).status, 2);

    const truncPath = path.join(tmp, 'trunc.gguf');
    fs.writeFileSync(truncPath, model.buffer.subarray(0, 128));
    assert.equal(runBounded(rllmBin, ['--model', truncPath], { env: poisonEnv }).status, 2);

    // 4. Graceful CPU fallback on real CPU-only environment (no CUDA driver)
    const fbRes = runBounded(rllmBin, [
      '--model', ggufPath, '--backend', 'gpu',
      '--prompt-tokens', promptTokens.join(','), '--max-tokens', String(maxTokens), '--dump-logits',
    ], { env: poisonEnv });
    assert.equal(fbRes.status, 0, fbRes.stderr.toString());
    const fbJson = JSON.parse(fbRes.stdout.toString('utf8'));
    assert.equal(fbJson.backend_requested, 'gpu');
    assert.equal(fbJson.backend_active, 'cpu_fallback');
    assert.equal(fbJson.gpu_available, false);
    assert.equal(fbJson.gpu_arch, 'cpu');
    assert.deepEqual(fbJson.generated_tokens, cpuJson.generated_tokens);
    assert.deepEqual(fbJson.step_logits_hex, cpuJson.step_logits_hex);

    // 5. Direct C harness testing runtime-stage4-cuda.c (CPU-only + mock libcuda.so.1)
    const harnessSrc = path.join(tmp, 'cuda_harness.c');
    fs.writeFileSync(harnessSrc, `
#include <assert.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

extern int32_t r4_argc(void);
extern int32_t r4_argv(int32_t i);
extern int32_t r4_alloc(int32_t bytes);
extern int32_t r4_free(int32_t h);
extern int32_t r4_len(int32_t h);
extern int32_t r4_get8(int32_t h, int32_t idx);
extern int32_t r4_set8(int32_t h, int32_t idx, int32_t v);
extern int32_t r4_get32(int32_t h, int32_t idx);
extern int32_t r4_set32(int32_t h, int32_t idx, int32_t v);

extern int32_t r4_cuda_available(void);
extern int32_t r4_cuda_device_name(int32_t out_h);
extern int32_t r4_cuda_compute_cap(int32_t device_idx);
extern int32_t r4_cuda_init(int32_t device_idx);
extern int32_t r4_cuda_shutdown(void);
extern int32_t r4_cuda_alloc(int32_t bytes);
extern int32_t r4_cuda_free(int32_t buf_h);
extern int32_t r4_cuda_htod(int32_t buf_h, int32_t src_h, int32_t dst_off, int32_t len);
extern int32_t r4_cuda_dtoh(int32_t buf_h, int32_t dst_h, int32_t src_off, int32_t len);
extern int32_t r4_cuda_load_ptx(int32_t ptx_src_h);
extern int32_t r4_cuda_unload_mod(int32_t mod_h);
extern int32_t r4_cuda_launch_q8_matvec(int32_t mod_h, int32_t rows, int32_t cols, int32_t w, int32_t s, int32_t x, int32_t out);
extern int32_t r4_cuda_launch_rmsnorm(int32_t mod_h, int32_t rows, int32_t cols, int32_t x, int32_t w, int32_t eps, int32_t out);
extern int32_t r4_cuda_launch_softmax(int32_t mod_h, int32_t rows, int32_t cols, int32_t x, int32_t out);
extern int32_t r4_cuda_sync(void);

int32_t runelle_stage4_entry(void) {
    char mode[64];
    memset(mode, 0, sizeof(mode));
    if (r4_argc() > 1) {
        int32_t mh = r4_argv(1);
        int32_t ml = r4_len(mh);
        if (ml > 63) ml = 63;
        for (int32_t i = 0; i < ml; i++) mode[i] = (char)r4_get8(mh, i);
    } else {
        strcpy(mode, "nocuda");
    }
    int32_t host = r4_alloc(64);
    if (strcmp(mode, "nocuda") == 0) {
        assert(r4_cuda_available() == 0);
        assert(r4_cuda_device_name(host) == -1);
        assert(r4_cuda_compute_cap(0) == -1);
        assert(r4_cuda_init(0) == -1);
        assert(r4_cuda_alloc(64) == -1);
        assert(r4_cuda_load_ptx(host) == -1);
        assert(r4_cuda_sync() == -1);
        assert(r4_cuda_shutdown() == 0);
        return 0;
    }
    if (strcmp(mode, "trap_free_zero") == 0) { return r4_cuda_free(0); }
    if (strcmp(mode, "trap_free_bogus") == 0) { return r4_cuda_free(131073); }
    if (strcmp(mode, "trap_alloc_neg") == 0) { return r4_cuda_alloc(-1); }
    if (strcmp(mode, "trap_cap_neg") == 0) { return r4_cuda_compute_cap(-1); }
    if (strcmp(mode, "trap_init_neg") == 0) { return r4_cuda_init(-1); }
    if (strcmp(mode, "trap_unload_bogus") == 0) { return r4_cuda_unload_mod(131073); }
    if (strcmp(mode, "trap_htod_bogus") == 0) { return r4_cuda_htod(131073, host, 0, 4); }
    if (strcmp(mode, "trap_dtoh_bogus") == 0) { return r4_cuda_dtoh(131073, host, 0, 4); }

    assert(r4_cuda_available() == 1);
    assert(r4_cuda_compute_cap(0) == 120);
    int32_t nlen = r4_cuda_device_name(host);
    assert(nlen > 0);
    assert(r4_cuda_init(0) == 0);
    int32_t ptx = r4_alloc(3);
    r4_set8(ptx, 0, 'p'); r4_set8(ptx, 1, 't'); r4_set8(ptx, 2, 'x');
    int32_t mod = r4_cuda_load_ptx(ptx);
    assert(mod > 0);
    int32_t b1 = r4_cuda_alloc(16);
    assert(b1 > 0);

    if (strcmp(mode, "mock_ok") == 0) {
        r4_set32(host, 0, 0x12345678);
        assert(r4_cuda_htod(b1, host, 0, 16) == 0);
        int32_t dst = r4_alloc(16);
        assert(r4_cuda_dtoh(b1, dst, 0, 16) == 0);
        assert(r4_get32(dst, 0) == 0x12345678);
        assert(r4_cuda_sync() == 0);
        assert(r4_cuda_free(b1) == 0);
        int32_t b2 = r4_cuda_alloc(16);
        assert(b2 > 0 && b2 != b1);
        assert(r4_cuda_free(b2) == 0);
        assert(r4_cuda_unload_mod(mod) == 0);
        assert(r4_cuda_shutdown() == 0);
        return 0;
    }
    if (strcmp(mode, "trap_uaf_htod") == 0) {
        assert(r4_cuda_free(b1) == 0);
        return r4_cuda_htod(b1, host, 0, 4);
    }
    if (strcmp(mode, "trap_double_free") == 0) {
        assert(r4_cuda_free(b1) == 0);
        return r4_cuda_free(b1);
    }
    if (strcmp(mode, "trap_stale_gen") == 0) {
        assert(r4_cuda_free(b1) == 0);
        int32_t b2 = r4_cuda_alloc(16);
        assert(b2 != b1);
        return r4_cuda_free(b1);
    }
    if (strcmp(mode, "trap_wrong_kind_free") == 0) {
        return r4_cuda_free(mod);
    }
    if (strcmp(mode, "trap_wrong_kind_unload") == 0) {
        return r4_cuda_unload_mod(b1);
    }
    if (strcmp(mode, "trap_double_unload") == 0) {
        assert(r4_cuda_unload_mod(mod) == 0);
        return r4_cuda_unload_mod(mod);
    }
    if (strcmp(mode, "trap_htod_oob") == 0) {
        return r4_cuda_htod(b1, host, 12, 8);
    }
    if (strcmp(mode, "trap_dtoh_oob") == 0) {
        return r4_cuda_dtoh(b1, host, 0, 20);
    }
    if (strcmp(mode, "trap_launch_oob") == 0) {
        return r4_cuda_launch_softmax(mod, 1, 8, b1, b1);
    }
    if (strcmp(mode, "trap_after_shutdown") == 0) {
        assert(r4_cuda_shutdown() == 0);
        return r4_cuda_free(b1);
    }
    return 9;
}
`);
    const harnessBin = path.join(tmp, 'cuda_harness');
    execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', harnessSrc, rt4Obj, rt4cuObj, '-Wl,-z,noexecstack', '-o', harnessBin], {
      env: CLEAN_ENV,
    });
    assertCleanElfExe(harnessBin, poisonEnv);

    assert.equal(runBounded(harnessBin, ['nocuda'], { env: poisonEnv }).status, 0);
    for (const trap of [
      'trap_free_zero', 'trap_free_bogus', 'trap_alloc_neg', 'trap_cap_neg',
      'trap_init_neg', 'trap_unload_bogus', 'trap_htod_bogus', 'trap_dtoh_bogus',
    ]) {
      assert.equal(runBounded(harnessBin, [trap], { env: poisonEnv }).status, 2, `${trap} must exit 2`);
    }

    // 6. Build mock libcuda.so.1 implementing CUDA 12/13 Driver API + strict RN kernels
    const mockDir = path.join(tmp, 'mock-cuda');
    fs.mkdirSync(mockDir);
    const mockSrc = path.join(mockDir, 'mock_cuda.c');
    fs.writeFileSync(mockSrc, `
#include <math.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

typedef struct { uint32_t bits; int32_t status; int32_t fault_index; int32_t pad; } LaneF32;
static int g_ctx_dummy = 1;
static int g_mod_dummy = 2;
static int g_fn_q8 = 3, g_fn_rms = 4, g_fn_sm = 5;

static float b2f(uint32_t b) { float v; memcpy(&v, &b, 4); return v; }
static uint32_t f2b(float v) { uint32_t b; memcpy(&b, &v, 4); return b == 0x80000000u ? 0u : b; }
static float fadd(float a, float b) { volatile float r = a + b; return r; }
static float fsub(float a, float b) { volatile float r = a - b; return r; }
static float fmul(float a, float b) { volatile float r = a * b; return r; }
static float fdiv(float a, float b) { volatile float r = a / b; return r; }
static float fsqrt(float a) { volatile float r = sqrtf(a); return r; }

static uint32_t exp_minimax_rn(uint32_t zb) {
    if (zb == 0u) return 0x3f800000u;
    float z = b2f(zb);
    if (z < b2f(0xc2ae0000u)) return 0u;
    int32_t k = (int32_t)rintf(fmul(z, b2f(0x3fb8aa3bu)));
    if (k > 0) k = 0;
    if (k < -126) return 0u;
    float fk = (float)k;
    float r = fsub(z, fmul(fk, b2f(0x3f317200u)));
    r = fsub(r, fmul(fk, b2f(0x35bfbe8eu)));
    float p = b2f(0x39500d01u);
    p = fadd(fmul(p, r), b2f(0x3ab60b61u));
    p = fadd(fmul(p, r), b2f(0x3c088889u));
    p = fadd(fmul(p, r), b2f(0x3d2aaaabu));
    p = fadd(fmul(p, r), b2f(0x3e2aaaabu));
    p = fadd(fmul(p, r), b2f(0x3f000000u));
    p = fadd(fmul(p, r), 1.0f);
    p = fadd(fmul(p, r), 1.0f);
    return f2b(fmul(p, b2f((uint32_t)(k + 127) << 23)));
}

int32_t cuInit(uint32_t flags) { (void)flags; return 0; }
int32_t cuDeviceGetCount(int32_t *c) { *c = 1; return 0; }
int32_t cuDeviceGet(int32_t *d, int32_t ord) { if (ord != 0) return 101; *d = 0; return 0; }
int32_t cuDeviceGetName(char *n, int32_t len, int32_t dev) {
    (void)dev;
    const char *s = "Mock RTX 5080";
    strncpy(n, s, (size_t)len);
    return 0;
}
int32_t cuDeviceGetAttribute(int32_t *pi, int32_t attr, int32_t dev) {
    (void)dev;
    if (attr == 75) { *pi = 12; return 0; }
    if (attr == 76) { *pi = 0; return 0; }
    return 1;
}
int32_t cuDevicePrimaryCtxRetain(void **ctx, int32_t dev) { (void)dev; *ctx = &g_ctx_dummy; return 0; }
int32_t cuDevicePrimaryCtxRelease(int32_t dev) { (void)dev; return 0; }
int32_t cuCtxSetCurrent(void *ctx) { (void)ctx; return 0; }
int32_t cuCtxSynchronize(void) { return 0; }
int32_t cuMemAlloc_v2(uint64_t *dptr, size_t sz) {
    void *p = calloc(1, sz ? sz : 1);
    if (!p) return 2;
    *dptr = (uint64_t)(uintptr_t)p;
    return 0;
}
int32_t cuMemFree_v2(uint64_t dptr) { free((void *)(uintptr_t)dptr); return 0; }
int32_t cuMemcpyHtoD_v2(uint64_t dst, const void *src, size_t n) { memcpy((void *)(uintptr_t)dst, src, n); return 0; }
int32_t cuMemcpyDtoH_v2(void *dst, uint64_t src, size_t n) { memcpy(dst, (const void *)(uintptr_t)src, n); return 0; }
int32_t cuModuleLoadData(void **mod, const void *img) { (void)img; *mod = &g_mod_dummy; return 0; }
int32_t cuModuleUnload(void *mod) { (void)mod; return 0; }
int32_t cuModuleGetFunction(void **fn, void *mod, const char *name) {
    (void)mod;
    if (strcmp(name, "runelle_q8_matvec_f32") == 0) { *fn = &g_fn_q8; return 0; }
    if (strcmp(name, "runelle_rmsnorm_f32") == 0) { *fn = &g_fn_rms; return 0; }
    if (strcmp(name, "runelle_softmax_f32") == 0) { *fn = &g_fn_sm; return 0; }
    return 500;
}
int32_t cuLaunchKernel(
    void *fn, uint32_t gx, uint32_t gy, uint32_t gz,
    uint32_t bx, uint32_t by, uint32_t bz,
    uint32_t smem, void *stream, void **args, void **extra
) {
    (void)gx; (void)gy; (void)gz; (void)bx; (void)by; (void)bz; (void)smem; (void)stream; (void)extra;
    if (fn == &g_fn_q8) {
        uint32_t rows = *(uint32_t *)args[0];
        uint32_t cols = *(uint32_t *)args[1];
        const int8_t *w = (const int8_t *)(uintptr_t)(*(uint64_t *)args[2]);
        const uint32_t *sc = (const uint32_t *)(uintptr_t)(*(uint64_t *)args[3]);
        const uint32_t *x = (const uint32_t *)(uintptr_t)(*(uint64_t *)args[4]);
        LaneF32 *out = (LaneF32 *)(uintptr_t)(*(uint64_t *)args[5]);
        for (uint32_t r = 0; r < rows; r++) {
            float acc = 0.0f;
            for (uint32_t j = 0; j < cols; j++) {
                acc = fadd(acc, fmul((float)w[r * cols + j], b2f(x[j])));
            }
            out[r] = (LaneF32){ f2b(fmul(acc, b2f(sc[r]))), 1, -1, 0 };
        }
        return 0;
    }
    if (fn == &g_fn_rms) {
        uint32_t rows = *(uint32_t *)args[0];
        uint32_t cols = *(uint32_t *)args[1];
        const uint32_t *x = (const uint32_t *)(uintptr_t)(*(uint64_t *)args[2]);
        const uint32_t *w = (const uint32_t *)(uintptr_t)(*(uint64_t *)args[3]);
        uint32_t eps = *(uint32_t *)args[4];
        LaneF32 *out = (LaneF32 *)(uintptr_t)(*(uint64_t *)args[5]);
        for (uint32_t r = 0; r < rows; r++) {
            float ss = 0.0f;
            for (uint32_t j = 0; j < cols; j++) { float xv = b2f(x[r * cols + j]); ss = fadd(ss, fmul(xv, xv)); }
            float denom = fsqrt(fadd(fdiv(ss, (float)cols), b2f(eps)));
            for (uint32_t j = 0; j < cols; j++) {
                out[r * cols + j] = (LaneF32){ f2b(fmul(fdiv(b2f(x[r * cols + j]), denom), b2f(w[j]))), 1, -1, 0 };
            }
        }
        return 0;
    }
    if (fn == &g_fn_sm) {
        uint32_t rows = *(uint32_t *)args[0];
        uint32_t cols = *(uint32_t *)args[1];
        const uint32_t *x = (const uint32_t *)(uintptr_t)(*(uint64_t *)args[2]);
        LaneF32 *out = (LaneF32 *)(uintptr_t)(*(uint64_t *)args[3]);
        for (uint32_t r = 0; r < rows; r++) {
            float mx = b2f(x[r * cols]);
            for (uint32_t j = 1; j < cols; j++) if (b2f(x[r * cols + j]) > mx) mx = b2f(x[r * cols + j]);
            float s = 0.0f;
            for (uint32_t j = 0; j < cols; j++) s = fadd(s, b2f(exp_minimax_rn(f2b(fsub(b2f(x[r * cols + j]), mx)))));
            for (uint32_t j = 0; j < cols; j++) {
                float e = b2f(exp_minimax_rn(f2b(fsub(b2f(x[r * cols + j]), mx))));
                out[r * cols + j] = (LaneF32){ f2b(fdiv(e, s)), 1, -1, 0 };
            }
        }
        return 0;
    }
    return 500;
}
`);
    const mockSo = path.join(mockDir, 'libcuda.so.1');
    execFileSync('cc', ['-std=c11', '-O2', '-shared', '-fPIC', '-ffp-contract=off', '-Wall', '-Wextra', '-Werror', mockSrc, '-lm', '-o', mockSo], {
      env: CLEAN_ENV,
    });
    const mockEnv = { ...poisonEnv, LD_LIBRARY_PATH: mockDir };

    const mockOk = runBounded(harnessBin, ['mock_ok'], { env: mockEnv });
    assert.equal(mockOk.status, 0, `mock_ok status=${mockOk.status} signal=${mockOk.signal} stderr=${mockOk.stderr.toString()}`);
    for (const trap of [
      'trap_uaf_htod', 'trap_double_free', 'trap_stale_gen',
      'trap_wrong_kind_free', 'trap_wrong_kind_unload', 'trap_double_unload',
      'trap_htod_oob', 'trap_dtoh_oob', 'trap_launch_oob', 'trap_after_shutdown',
    ]) {
      assert.equal(runBounded(harnessBin, [trap], { env: mockEnv }).status, 2, `${trap} must exit 2`);
    }

    // 7. Run rllm --backend gpu --ptx rllm_kernels.ptx against mock libcuda.so.1 -> bit-exact parity!
    const gpuRes = runBounded(rllmBin, [
      '--model', ggufPath, '--backend', 'gpu', '--ptx', ptxPath,
      '--prompt-tokens', promptTokens.join(','), '--max-tokens', String(maxTokens), '--dump-logits',
    ], { env: mockEnv });
    assert.equal(gpuRes.status, 0, gpuRes.stderr.toString());
    const gpuJson = JSON.parse(gpuRes.stdout.toString('utf8'));
    assert.equal(gpuJson.backend_requested, 'gpu');
    assert.equal(gpuJson.backend_active, 'gpu');
    assert.equal(gpuJson.gpu_available, true);
    assert.equal(gpuJson.gpu_arch, 'sm_120');
    assert.deepEqual(gpuJson.generated_tokens, cpuJson.generated_tokens);
    assert.deepEqual(gpuJson.step_logits_hex, cpuJson.step_logits_hex);

    console.log(JSON.stringify({
      rllmBinBytes: binSize,
      tokens: cpuJson.generated_tokens,
      maxAbsErrVsTextbookJs: maxAbsErr,
      bitExactStrictRn: true,
      mockGpuVerified: true,
      realHardwareGpuVerified: false,
    }));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('home-rtx5080-all.sh syntax + --verify-rllm guard and runelle-colab-gpu.ipynb nbformat 4.5', () => {
  if (process.platform !== 'win32') {
    execFileSync('bash', ['-n', RTX_SCRIPT], { env: CLEAN_ENV });
  }
  const rtxText = fs.readFileSync(RTX_SCRIPT, 'utf8');
  assert.match(rtxText, /--verify-rllm/);
  assert.match(rtxText, /runtime-stage4-cuda\.c/);
  const nb = JSON.parse(fs.readFileSync(COLAB_NB, 'utf8'));
  assert.equal(nb.nbformat, 4);
  assert.equal(nb.nbformat_minor, 5);
  const c3 = nb.cells[3].source.join('');
  assert.match(c3, /VERIFY_RLLM/);
  assert.match(c3, /--verify-rllm/);
});
