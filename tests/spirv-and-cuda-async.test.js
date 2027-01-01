'use strict';

// Verification suite for Wave 16 Track 3 (Aether cross-vendor GPU):
//   1. bootstrap/linux/x64/stage4/runellec-spirv.runelle
//      - Pure Stage-4 native Vulkan SPIR-V 1.0 (.spv) binary compute shader compiler
//      - rc4_3 === rc4opt_3 & Standard === Spell byte-identical .spv
//      - Strict SPIR-V 1.0 Section 2.4 structural validator (+ optional spirv-val)
//      - Real binary SPIR-V SSA instruction interpreter/simulator (7 library + 2 @gpu kernels)
//   2. bootstrap/linux/x64/stage4/runtime-stage4-cuda.c + stdlib/stage4/gpu.runelle
//      - 31 exported r4_cuda_* symbols (15 original + 10 async stream/pinned/graph + 6 IPC/D2D/dev_ptr)
//      - CPU-only fallback, legacy driver fallback, mock libcuda.so.1 async/graph lifecycle
//      - Deterministic exit-2 traps on 0/neg/bogus/UAF/double-free/cross-kind/OOB handles
//   3. bootstrap/linux/x64/stage4/runellec-ptx.runelle + compiler/cuda-kit/verify_ptx_driver.cu
//      - 14 PTX 8.0+ kernels (12 library incl. aq4_matvec_f32 & fwht256_f32 + 2 general @gpu)
//      - PTX semantic simulator covering aq4_matvec_f32 & fwht256_f32 + fault injection
//      - Host oracle C++17 -Wall -Wextra -Werror -ffp-contract=off self-test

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

const RT4_SRC = path.join(STAGE4_DIR, 'runtime-stage4.c');
const RT4CU_SRC = path.join(STAGE4_DIR, 'runtime-stage4-cuda.c');
const GPU_MOD_SRC = path.join(STDLIB_S4_DIR, 'gpu.runelle');
const RC4_SRC = path.join(STAGE4_DIR, 'runellec4.runelle');
const RC4OPT_SRC = path.join(STAGE4_DIR, 'runellec4-opt.runelle');
const SPIRV_SRC = path.join(STAGE4_DIR, 'runellec-spirv.runelle');
const PTX_SRC = path.join(STAGE4_DIR, 'runellec-ptx.runelle');
const SPIRV_MD = path.join(STAGE4_DIR, 'STAGE4_SPIRV.md');
const DRIVER_SH = path.join(STAGE4_DIR, 'stage4-build.sh');
const VERIFY_DRIVER_CU = path.join(REPO_ROOT, 'compiler', 'cuda-kit', 'verify_ptx_driver.cu');
const RUNELLEC3_SRC = path.join(X64_DIR, 'runellec.runelle');

const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };
const IS_LINUX_X64 = process.platform === 'linux' && process.arch === 'x64';
const HAS_SPIRV_VAL = spawnSync('spirv-val', ['--version'], { encoding: 'utf8' }).status === 0;
const HAS_SPIRV_DIS = spawnSync('spirv-dis', ['--version'], { encoding: 'utf8' }).status === 0;
const REQUIRE_EXT = process.env.RUNELLE_REQUIRE_EXTERNAL_VALIDATORS === '1';

const INT32_MIN = -2147483648;
const INT32_MAX = 2147483647;
const STATUS_UNWRITTEN = 0;
const STATUS_OK = 1;
const STATUS_OVERFLOW = 2;
const STATUS_FLOAT_NAN = 3;
const STATUS_FLOAT_INF = 4;
const STATUS_FUEL_EXHAUSTED = 9;
const STATUS_DIV_ZERO = 10;
const STATUS_BOUNDS = 11;
const STATUS_GEIS = 12;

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

const NEW_10_GPU_WRAPPERS = [
  'gpu_stream_create',
  'gpu_stream_sync',
  'gpu_stream_destroy',
  'gpu_host_alloc_pinned',
  'gpu_host_free_pinned',
  'gpu_htod_async',
  'gpu_dtoh_async',
  'gpu_graph_begin_capture',
  'gpu_graph_end_launch',
  'gpu_graph_free',
];

const STD_SPIRV_ALL = `program
kernel fn add_i32(count: u32, a: *const i32, b: *const i32, out: *mut LaneI32) -> i32 { return 0 }
kernel fn mul_i32(count: u32, a: *const i32, b: *const i32, out: *mut LaneI32) -> i32 { return 0 }
kernel fn row_sum_i32(rows: u32, cols: u32, data: *const i32, out: *mut LaneI32) -> i32 { return 0 }
kernel fn matmul_f32(batches: i32, m: i32, k: i32, n: i32, a: *const u32, b: *const u32, out: *mut LaneF32) -> i32 { return 0 }
kernel fn rmsnorm_f32(rows: u32, cols: u32, x: *const u32, weight: *const u32, eps_bits: u32, out: *mut LaneF32) -> i32 { return 0 }
kernel fn q8_matvec_f32(rows: u32, cols: u32, w_q8: *const i8, row_scales: *const u32, x_f32: *const u32, out: *mut LaneF32) -> i32 { return 0 }
kernel fn fwht256_f32(rows: u32, x: *const u32, out: *mut LaneF32) -> i32 { return 0 }
@gpu kernel fn user_affine_div(a: *const i32, n: Int, denom: Int, scale: Int) -> Int {
  let id = tid()
  geis scale > 0
  let x = load_i32(a, id, n)
  let scaled = x * scale
  if id >= 0 && (x & 1) == 0 {
    return (scaled / denom) + ((x << 1) ^ 3) - (scaled % denom)
  } else {
    return (scaled / denom) - (x >> 1)
  }
}
@gpu kernel fn user_loop_sum(data: *const i32, n: Int, limit: Int) -> Int {
  let id = tid()
  geis limit >= 0
  let mut acc = 0
  let mut i = 0
  while i < limit {
    if i >= n { break }
    let v = load_i32(data, i, n)
    if v == 0 {
      i = i + 1
      continue
    }
    acc = acc + v
    i = i + 1
  }
  return acc + id
}
`;

const SPELL_SPIRV_ALL = `system
incantation art add_i32(count: u32, a: *const i32, b: *const i32, out: *mut LaneI32) -> i32 { return 0 }
incantation art mul_i32(count: u32, a: *const i32, b: *const i32, out: *mut LaneI32) -> i32 { return 0 }
incantation art row_sum_i32(rows: u32, cols: u32, data: *const i32, out: *mut LaneI32) -> i32 { return 0 }
incantation art matmul_f32(batches: i32, m: i32, k: i32, n: i32, a: *const u32, b: *const u32, out: *mut LaneF32) -> i32 { return 0 }
incantation art rmsnorm_f32(rows: u32, cols: u32, x: *const u32, weight: *const u32, eps_bits: u32, out: *mut LaneF32) -> i32 { return 0 }
incantation art q8_matvec_f32(rows: u32, cols: u32, w_q8: *const i8, row_scales: *const u32, x_f32: *const u32, out: *mut LaneF32) -> i32 { return 0 }
incantation art fwht256_f32(rows: u32, x: *const u32, out: *mut LaneF32) -> i32 { return 0 }
@gpu incantation art user_affine_div(a: *const i32, n: Int, denom: Int, scale: Int) -> Int {
  bind id = tid()
  geis scale > 0
  bind x = load_i32(a, id, n)
  bind scaled = x * scale
  if id >= 0 && (x & 1) == 0 {
    return (scaled / denom) + ((x << 1) ^ 3) - (scaled % denom)
  } else {
    return (scaled / denom) - (x >> 1)
  }
}
@gpu incantation art user_loop_sum(data: *const i32, n: Int, limit: Int) -> Int {
  bind id = tid()
  geis limit >= 0
  bind mut acc = 0
  bind mut i = 0
  while i < limit {
    if i >= n { break }
    bind v = load_i32(data, i, n)
    if v == 0 {
      set i = i + 1
      continue
    }
    set acc = acc + v
    set i = i + 1
  }
  return acc + id
}
`;

const STD_PTX_14 = `program
kernel fn add_i32(count: u32, a: *const i32, b: *const i32, out: *mut LaneI32) -> i32 { return 0 }
kernel fn mul_i32(count: u32, a: *const i32, b: *const i32, out: *mut LaneI32) -> i32 { return 0 }
kernel fn row_sum_i32(rows: u32, cols: u32, data: *const i32, out: *mut LaneI32) -> i32 { return 0 }
kernel fn matmul_i32(batches: i32, m: i32, k: i32, n: i32, a: *const i32, b: *const i32, out: *mut LaneI32) -> i32 { return 0 }
kernel fn matmul_f32(batches: i32, m: i32, k: i32, n: i32, a: *const u32, b: *const u32, out: *mut LaneF32) -> i32 { return 0 }
kernel fn add_i32_vec4(count: u32, a: *const i32, b: *const i32, out: *mut LaneI32) -> i32 { return 0 }
kernel fn matmul_f32_tiled(batches: i32, m: i32, k: i32, n: i32, a: *const u32, b: *const u32, out: *mut LaneF32) -> i32 { return 0 }
kernel fn rmsnorm_f32(rows: u32, cols: u32, x: *const u32, weight: *const u32, eps_bits: u32, out: *mut LaneF32) -> i32 { return 0 }
kernel fn softmax_f32(rows: u32, cols: u32, x: *const u32, out: *mut LaneF32) -> i32 { return 0 }
kernel fn q8_matvec_f32(rows: u32, cols: u32, w_q8: *const i8, row_scales: *const u32, x_f32: *const u32, out: *mut LaneF32) -> i32 { return 0 }
kernel fn aq4_matvec_f32(rows: u32, cols: u32, w_q4: *const u8, row_scales: *const u32, x_f32: *const u32, out: *mut LaneF32) -> i32 { return 0 }
kernel fn fwht256_f32(rows: u32, x: *const u32, out: *mut LaneF32) -> i32 { return 0 }
@gpu kernel fn user_affine_div(a: *const i32, n: Int, denom: Int, scale: Int) -> Int {
  let id = tid()
  geis scale > 0
  let x = load_i32(a, id, n)
  return x * scale + denom
}
@gpu kernel fn user_loop_sum(data: *const i32, n: Int, limit: Int) -> Int {
  let id = tid()
  geis limit >= 0
  let mut acc = 0
  let mut i = 0
  while i < limit {
    if i >= n { break }
    acc = acc + load_i32(data, i, n)
    i = i + 1
  }
  return acc + id
}
`;

const SPELL_PTX_14 = STD_PTX_14
  .replace(/^program/m, 'system')
  .replace(/kernel fn /g, 'incantation art ')
  .replace(/\blet mut /g, 'bind mut ')
  .replace(/\blet /g, 'bind ')
  .replace(/^(\s*)(acc|i) = /gm, '$1set $2 = ');

function runBounded(exe, args = [], opts = {}) {
  const { input, cwd, env = CLEAN_ENV } = opts;
  const r = spawnSync('/usr/bin/setpriv', [
    '--no-new-privs', '/usr/bin/prlimit', '--cpu=10', '--', exe, ...args,
  ], { cwd, env, input, maxBuffer: 32 << 20, timeout: 20000 });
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

function bootstrapStage4Compilers(rootDir, cleanEnv, poisonEnv) {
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
  ], { cwd: dir, env: cleanEnv, timeout: 15000 });
  execFileSync('cc', ['-O2', '-c', 'runtime.c', '-o', runtimeObj], { cwd: dir, env: cleanEnv, timeout: 15000 });
  execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT4_SRC, '-o', rt4Obj], { cwd: dir, env: cleanEnv, timeout: 15000 });

  const seedJs = fs.readFileSync(path.join(BOOT_DIR, 'seed.js'));
  const histSrc = fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'compiler-f8228236.runelle'));
  const snapSrc = fs.readFileSync(path.join(BOOT_DIR, 'compiler.runelle'));
  const rc3Src = fs.readFileSync(RUNELLEC3_SRC);
  fs.writeFileSync(path.join(dir, 'seed.js'), seedJs);
  fs.writeFileSync(path.join(dir, 'hist.runelle'), histSrc);
  execFileSync(process.execPath, ['seed.js', 'hist.runelle', 'seed.bin'], { cwd: dir, timeout: 15000 });

  const wrapLink = (name, raw) => {
    fs.writeFileSync(path.join(dir, `${name}.raw`), raw);
    execFileSync('as', ['--64', '-o', `${name}.o`], {
      cwd: dir, env: cleanEnv,
      input: `.section .runelle,"ax",@progbits\n.globl _blobcode\n_blobcode:\n.incbin "${name}.raw"\n`,
      timeout: 15000,
    });
    execFileSync('cc', [runtimeObj, entryObj, `${name}.o`, '-Wl,-z,noexecstack', '-o', name], {
      cwd: dir, env: cleanEnv, timeout: 15000,
    });
    return path.join(dir, name);
  };

  const s0 = wrapLink('s0', fs.readFileSync(path.join(dir, 'seed.bin')));
  const hist = wrapLink('hist', mustBounded(s0, histSrc, dir, cleanEnv));
  const s1 = wrapLink('s1', mustBounded(hist, snapSrc, dir, cleanEnv));
  const s3 = wrapLink('s3', mustBounded(s1, snapSrc, dir, cleanEnv));
  const rc1 = wrapLink('rc1', mustBounded(s3, rc3Src, dir, cleanEnv));

  const rc2Obj = path.join(dir, 'rc2.o');
  fs.writeFileSync(rc2Obj, mustBounded(rc1, rc3Src, dir, cleanEnv));
  execFileSync('cc', [runtimeObj, entryObj, rc2Obj, '-Wl,-z,noexecstack', '-o', 'rc2'], { cwd: dir, env: cleanEnv, timeout: 15000 });

  const rc3Obj = path.join(dir, 'rc3.o');
  fs.writeFileSync(rc3Obj, mustBounded(path.join(dir, 'rc2'), rc3Src, dir, cleanEnv));
  execFileSync('cc', [runtimeObj, entryObj, rc3Obj, '-Wl,-z,noexecstack', '-o', 'rc3'], { cwd: dir, env: cleanEnv, timeout: 15000 });

  const rc4Dir = path.join(rootDir, 'rc4-out');
  execFileSync('/bin/sh', [
    DRIVER_SH, 'bootstrap',
    '--runellec3', path.join(dir, 'rc3'),
    '--entry-obj', entryObj,
    '--runtime-obj', rt4Obj,
    '--out-dir', rc4Dir,
  ], { cwd: rootDir, env: poisonEnv, timeout: 45000 });
  const rc4Exe = path.join(rc4Dir, 'rc4_3');

  const optDir = path.join(rootDir, 'rc4opt-out');
  fs.mkdirSync(optDir);
  const rc4optSrc = fs.readFileSync(RC4OPT_SRC);
  let prev = rc4Exe;
  for (const idx of [1, 2, 3]) {
    const objP = path.join(optDir, `rc4opt_${idx}.o`);
    const exeP = path.join(optDir, `rc4opt_${idx}`);
    fs.writeFileSync(objP, mustBounded(prev, rc4optSrc, optDir, poisonEnv));
    execFileSync('cc', [rt4Obj, objP, '-Wl,-z,noexecstack', '-o', exeP], { cwd: optDir, env: poisonEnv, timeout: 15000 });
    prev = exeP;
  }
  assert.equal(
    fs.readFileSync(path.join(optDir, 'rc4opt_2.o')).equals(fs.readFileSync(path.join(optDir, 'rc4opt_3.o'))),
    true,
    'rc4opt_2.o !== rc4opt_3.o'
  );

  return { rc4Exe, rc4optExe: path.join(optDir, 'rc4opt_3'), rt4Obj };
}

// ============================================================================
// Float32 Strict RN Bit Helpers
// ============================================================================

const _fb = new ArrayBuffer(4);
const _fu = new Uint32Array(_fb);
const _ff = new Float32Array(_fb);
function f32Bits(v) { _ff[0] = v; return _fu[0] >>> 0; }
function bitsF32(b) { _fu[0] = b >>> 0; return _ff[0]; }
function f32Add(a, b) { _ff[0] = bitsF32(a) + bitsF32(b); return _fu[0] >>> 0; }
function f32Sub(a, b) { _ff[0] = bitsF32(a) - bitsF32(b); return _fu[0] >>> 0; }
function f32Mul(a, b) { _ff[0] = bitsF32(a) * bitsF32(b); return _fu[0] >>> 0; }
function f32Div(a, b) { _ff[0] = bitsF32(a) / bitsF32(b); return _fu[0] >>> 0; }
function f32Sqrt(a) { _ff[0] = Math.sqrt(bitsF32(a)); return _fu[0] >>> 0; }
function isSpec(b) { return ((b >>> 0) & 0x7f800000) === 0x7f800000; }
function specSt(b) { return ((b >>> 0) & 0x007fffff) !== 0 ? STATUS_FLOAT_NAN : STATUS_FLOAT_INF; }
function canon0(b) { return (b >>> 0) === 0x80000000 ? 0 : (b >>> 0); }

// ============================================================================
// Strict SPIR-V 1.0 Structural Validator + Binary SSA Interpreter / Simulator
// ============================================================================

function decodeSpvString(words, startIdx) {
  const bytes = [];
  for (let i = startIdx; i < words.length; i++) {
    const w = words[i];
    for (let s = 0; s < 4; s++) {
      const b = (w >>> (s * 8)) & 0xff;
      if (b === 0) return Buffer.from(bytes).toString('utf8');
      bytes.push(b);
    }
  }
  throw new Error('Unterminated SPIR-V literal string');
}

function parseAndValidateSpv(buf) {
  assert.equal(buf.length % 4, 0, '.spv byte length must be a multiple of 4');
  assert.ok(buf.length >= 20, '.spv must contain at least 5 header words');
  const words = new Uint32Array(buf.length / 4);
  for (let i = 0; i < words.length; i++) words[i] = buf.readUInt32LE(i * 4);

  assert.equal(words[0], 0x07230203, 'SPIR-V magic must be 0x07230203');
  assert.equal(words[1], 0x00010000, 'SPIR-V version must be 1.0 (0x00010000)');
  const bound = words[3];
  assert.ok(bound > 1, 'SPIR-V bound must be > 1');
  assert.equal(words[4], 0, 'SPIR-V schema must be 0');

  const insts = [];
  let p = 5;
  while (p < words.length) {
    const hdr = words[p];
    const wc = hdr >>> 16;
    const op = hdr & 0xffff;
    assert.ok(wc >= 1, `Invalid instruction word count 0 at word ${p}`);
    assert.ok(p + wc <= words.length, `Truncated instruction op=${op} at word ${p}`);
    insts.push({ op, wc, ops: words.subarray(p + 1, p + wc), wordOff: p });
    p += wc;
  }

  // Enforce SPIR-V 1.0 Section 2.4 Logical Layout order
  const sectionRank = (op) => {
    if (op === 17) return 1; // OpCapability
    if (op === 10) return 2; // OpExtension
    if (op === 11) return 3; // OpExtInstImport
    if (op === 14) return 4; // OpMemoryModel
    if (op === 15) return 5; // OpEntryPoint
    if (op === 16) return 6; // OpExecutionMode
    if (op === 5 || op === 6) return 7; // OpName / OpMemberName
    if (op === 71 || op === 72) return 8; // OpDecorate / OpMemberDecorate
    if ([19, 20, 21, 22, 23, 28, 29, 30, 32, 33, 41, 42, 43, 59].includes(op)) return 9;
    return 10; // Functions
  };

  let curSec = 0;
  let inFunc = false;
  let inBlock = false;
  let inEntryBlock = false;
  let curFnId = 0;
  let prevOp = 0;
  let caps = [];
  let memModel = null;
  let hasGlsl = false;
  const entryPoints = new Map();
  const execModes = new Map();
  const names = new Map();
  const decorations = new Map(); // id -> [{dec, args}]
  const memberDecs = new Map();  // id -> [{member, dec, args}]
  const types = new Map();
  const constants = new Map();
  const globals = new Map();
  const definedIds = new Set();
  const functions = new Map();
  let curFn = null;
  let curBlock = null;
  const seenBindings = new Set();
  let noContractCount = 0;

  const defId = (id) => {
    assert.ok(id > 0 && id < bound, `SSA id ${id} out of [1, ${bound - 1}]`);
    assert.equal(definedIds.has(id), false, `Duplicate SSA result id %${id}`);
    definedIds.add(id);
  };

  const RESULT_OPS = new Set([
    11, 12, 19, 20, 21, 22, 23, 28, 29, 30, 32, 33, 41, 42, 43, 54, 59, 61, 65, 81,
    111, 112, 124, 126, 128, 129, 130, 131, 132, 133, 134, 135, 136, 137, 138, 152,
    166, 167, 168, 169, 170, 171, 172, 173, 174, 175, 176, 177, 178, 179,
    194, 195, 196, 197, 198, 199, 200, 248,
  ]);
  const TERMINATORS = new Set([249, 250, 253, 255]);

  for (const ins of insts) {
    const { op, ops } = ins;
    if (!inFunc) {
      const rank = sectionRank(op);
      assert.ok(rank >= curSec, `SPIR-V Section 2.4 order violation: op=${op} rank=${rank} < ${curSec}`);
      curSec = rank;
    }

    if (op === 17) {
      caps.push(ops[0]);
    } else if (op === 11) {
      defId(ops[0]);
      if (decodeSpvString(ops, 1) === 'GLSL.std.450') hasGlsl = true;
    } else if (op === 14) {
      memModel = [ops[0], ops[1]];
    } else if (op === 15) {
      assert.equal(ops[0], 5, 'EntryPoint must be GLCompute (5)');
      const fnId = ops[1];
      const name = decodeSpvString(ops, 2);
      const nameWords = Math.floor((Buffer.byteLength(name) + 4) / 4);
      const iface = Array.from(ops.subarray(2 + nameWords));
      entryPoints.set(name, { fnId, name, iface });
    } else if (op === 16) {
      execModes.set(ops[0], { mode: ops[1], args: Array.from(ops.subarray(2)) });
    } else if (op === 5) {
      names.set(ops[0], decodeSpvString(ops, 1));
    } else if (op === 71) {
      const [id, dec, ...args] = Array.from(ops);
      if (!decorations.has(id)) decorations.set(id, []);
      decorations.get(id).push({ dec, args });
      if (dec === 42) noContractCount++;
    } else if (op === 72) {
      const [id, member, dec, ...args] = Array.from(ops);
      if (!memberDecs.has(id)) memberDecs.set(id, []);
      memberDecs.get(id).push({ member, dec, args });
    } else if (op === 19) { defId(ops[0]); types.set(ops[0], { kind: 'void' }); }
    else if (op === 20) { defId(ops[0]); types.set(ops[0], { kind: 'bool' }); }
    else if (op === 21) { defId(ops[0]); types.set(ops[0], { kind: 'int', width: ops[1], signed: ops[2] }); }
    else if (op === 22) { defId(ops[0]); types.set(ops[0], { kind: 'float', width: ops[1] }); }
    else if (op === 23) { defId(ops[0]); types.set(ops[0], { kind: 'vec', elem: ops[1], count: ops[2] }); }
    else if (op === 28) { defId(ops[0]); types.set(ops[0], { kind: 'array', elem: ops[1], lenId: ops[2] }); }
    else if (op === 29) { defId(ops[0]); types.set(ops[0], { kind: 'rtarray', elem: ops[1] }); }
    else if (op === 30) { defId(ops[0]); types.set(ops[0], { kind: 'struct', members: Array.from(ops.subarray(1)) }); }
    else if (op === 32) { defId(ops[0]); types.set(ops[0], { kind: 'ptr', sc: ops[1], pointee: ops[2] }); }
    else if (op === 33) { defId(ops[0]); types.set(ops[0], { kind: 'fn', ret: ops[1], params: Array.from(ops.subarray(2)) }); }
    else if (op === 43) { defId(ops[1]); constants.set(ops[1], { ty: ops[0], val: ops[2] >>> 0 }); }
    else if (op === 59 && !inFunc) {
      defId(ops[1]);
      globals.set(ops[1], { ptrTy: ops[0], sc: ops[2] });
    } else if (op === 54) {
      assert.equal(inFunc, false, 'Nested OpFunction illegal');
      defId(ops[1]);
      inFunc = true;
      inBlock = false;
      inEntryBlock = false;
      curFnId = ops[1];
      curFn = { id: curFnId, blocks: new Map(), blockOrder: [], entryBlock: 0, vars: [] };
      functions.set(curFnId, curFn);
    } else if (op === 56) {
      assert.equal(inFunc, true, 'OpFunctionEnd outside function');
      assert.equal(inBlock, false, 'Unclosed basic block at OpFunctionEnd');
      inFunc = false;
      curFn = null;
    } else if (op === 248) {
      assert.equal(inFunc, true, 'OpLabel outside function');
      assert.equal(inBlock, false, 'Previous block missing terminator before OpLabel');
      defId(ops[0]);
      inBlock = true;
      inEntryBlock = curFn.blockOrder.length === 0;
      if (inEntryBlock) curFn.entryBlock = ops[0];
      curBlock = { id: ops[0], insts: [] };
      curFn.blocks.set(ops[0], curBlock);
      curFn.blockOrder.push(ops[0]);
    } else {
      assert.equal(inBlock, true, `Instruction op=${op} outside basic block`);
      if (op === 59) {
        assert.equal(inEntryBlock, true, 'Function OpVariable must reside in entry block');
        assert.equal(ops[2], 7, 'Local OpVariable must use Function storage class (7)');
        defId(ops[1]);
        curFn.vars.push(ops[1]);
      } else if (RESULT_OPS.has(op)) {
        defId(ops[1]);
      }
      if (prevOp === 246 || prevOp === 247) {
        assert.ok(op === 249 || op === 250, `OpLoopMerge/OpSelectionMerge must immediately precede branch, got op=${op}`);
      }
      curBlock.insts.push(ins);
      if (TERMINATORS.has(op)) {
        inBlock = false;
        curBlock = null;
      }
    }
    prevOp = op;
  }

  assert.equal(inFunc, false, 'Unterminated OpFunction');
  assert.deepEqual(caps, [1], 'Must declare ONLY OpCapability Shader (1)');
  assert.equal(hasGlsl, true, 'Must import GLSL.std.450');
  assert.deepEqual(memModel, [0, 1], 'Must use OpMemoryModel Logical GLSL450');

  // Verify unique bindings and BufferBlock / ArrayStride / Offset decorations
  for (const [gid, g] of globals.entries()) {
    const decs = decorations.get(gid) || [];
    if (g.sc === 2) {
      const ds = decs.find(d => d.dec === 34);
      const bi = decs.find(d => d.dec === 33);
      assert.ok(ds && bi, `SSBO %${gid} missing DescriptorSet/Binding`);
      const key = `${ds.args[0]}:${bi.args[0]}`;
      assert.equal(seenBindings.has(key), false, `Duplicate binding ${key}`);
      seenBindings.add(key);
      const pt = types.get(g.ptrTy);
      const bbTy = types.get(pt.pointee);
      assert.ok((decorations.get(pt.pointee) || []).some(d => d.dec === 3), 'SSBO struct missing BufferBlock');
      const rtId = bbTy.members[0];
      assert.ok((decorations.get(rtId) || []).some(d => d.dec === 6), 'RuntimeArray missing ArrayStride');
    }
  }

  // Verify every entry point has LocalSize execution mode and every instruction ID ref is defined
  for (const [name, ep] of entryPoints.entries()) {
    assert.ok(functions.has(ep.fnId), `EntryPoint ${name} function missing`);
    const em = execModes.get(ep.fnId);
    assert.ok(em && em.mode === 17 && em.args.length === 3, `EntryPoint ${name} missing LocalSize`);
    for (const id of ep.iface) assert.ok(definedIds.has(id), `Undefined iface id %${id}`);
  }
  for (const fn of functions.values()) {
    for (const blk of fn.blocks.values()) {
      for (const ins of blk.insts) {
        if (ins.op === 249) assert.ok(fn.blocks.has(ins.ops[0]), `Bad branch target %${ins.ops[0]}`);
        if (ins.op === 250) {
          assert.ok(fn.blocks.has(ins.ops[1]) && fn.blocks.has(ins.ops[2]), 'Bad branch cond target');
        }
      }
    }
  }

  return {
    words, bound, entryPoints, execModes, names, decorations, memberDecs,
    types, constants, globals, functions, noContractCount,
  };
}

function getKernelBindings(mod, shortName) {
  const map = new Map();
  for (const [gid, g] of mod.globals.entries()) {
    if (g.sc !== 2) continue;
    const nm = mod.names.get(gid) || '';
    if (nm.startsWith(`${shortName}.`)) {
      const decs = mod.decorations.get(gid) || [];
      const b = decs.find(d => d.dec === 33).args[0];
      map.set(b, nm.slice(shortName.length + 1));
    }
  }
  return map;
}

// Real SPIR-V 1.0 Binary SSA Instruction Interpreter / Simulator
function dispatchSpv(mod, entryName, workgroups, bindingBuffers) {
  const ep = mod.entryPoints.get(entryName);
  assert.ok(ep, `Missing entry point ${entryName}`);
  const fn = mod.functions.get(ep.fnId);
  const em = mod.execModes.get(ep.fnId);
  const [lx, ly, lz] = em.args;
  const shortName = entryName.replace(/^runelle_/, '');

  // Map binding -> buffer (Uint32Array or Int32Array view over ArrayBuffer)
  const varBuffers = new Map();
  for (const [gid, g] of mod.globals.entries()) {
    if (g.sc !== 2) continue;
    const decs = mod.decorations.get(gid) || [];
    const b = decs.find(d => d.dec === 33).args[0];
    if (bindingBuffers.has(b)) {
      varBuffers.set(gid, bindingBuffers.get(b));
    }
  }

  const getPtrMeta = (varId) => {
    const g = mod.globals.get(varId);
    const pt = mod.types.get(g.ptrTy);
    const bb = mod.types.get(pt.pointee);
    const rt = mod.types.get(bb.members[0]);
    const elem = mod.types.get(rt.elem);
    return { elemKind: elem.kind };
  };

  for (let wz = 0; wz < workgroups[2]; wz++) {
    for (let wy = 0; wy < workgroups[1]; wy++) {
      for (let wx = 0; wx < workgroups[0]; wx++) {
        // Allocate Workgroup shared memory per workgroup
        const wgMem = new Map();
        for (const [gid, g] of mod.globals.entries()) {
          if (g.sc === 4) {
            const pt = mod.types.get(g.ptrTy);
            const arr = mod.types.get(pt.pointee);
            const len = mod.constants.get(arr.lenId).val;
            wgMem.set(gid, new Uint32Array(len));
          }
        }

        // Create invocation states for all threads in workgroup (cooperative barrier stepping)
        const threads = [];
        for (let iz = 0; iz < lz; iz++) {
          for (let iy = 0; iy < ly; iy++) {
            for (let ix = 0; ix < lx; ix++) {
              const fnMem = new Map();
              for (const vid of fn.vars) fnMem.set(vid, 0);
              const regs = new Map();
              for (const [cid, c] of mod.constants.entries()) regs.set(cid, c.val);
              threads.push({
                lx: ix, ly: iy, lz: iz,
                wx, wy, wz,
                gx: wx * lx + ix, gy: wy * ly + iy, gz: wz * lz + iz,
                fnMem, regs,
                blk: fn.blocks.get(fn.entryBlock),
                ip: 0,
                done: false,
                atBarrier: false,
                steps: 0,
              });
            }
          }
        }

        const evalThread = (th) => {
          while (!th.done && !th.atBarrier) {
            assert.ok(++th.steps < 500000, `SPIR-V sim exceeded step limit in ${shortName}`);
            const ins = th.blk.insts[th.ip++];
            const { op, ops } = ins;
            const R = th.regs;
            const getI = (id) => (R.get(id) | 0);
            const getU = (id) => (R.get(id) >>> 0);
            const getF = (id) => bitsF32(R.get(id));

            if (op === 65) { // OpAccessChain
              const base = ops[2];
              const idxs = Array.from(ops.subarray(3)).map(getU);
              if (mod.globals.has(base)) {
                const g = mod.globals.get(base);
                if (g.sc === 1) {
                  const dec = (mod.decorations.get(base) || []).find(d => d.dec === 11);
                  const bi = dec.args[0];
                  const vec = bi === 28 ? [th.gx, th.gy, th.gz] : bi === 27 ? [th.lx, th.ly, th.lz] : [th.wx, th.wy, th.wz];
                  R.set(ops[1], { kind: 'val', val: vec[idxs[0]] >>> 0 });
                } else if (g.sc === 4) {
                  R.set(ops[1], { kind: 'wg', varId: base, idx: idxs[0] });
                } else {
                  const meta = getPtrMeta(base);
                  if (meta.elemKind === 'struct') {
                    R.set(ops[1], { kind: 'ssbo', varId: base, wordIdx: idxs[1] * 4 + idxs[2] });
                  } else {
                    R.set(ops[1], { kind: 'ssbo', varId: base, wordIdx: idxs[1] });
                  }
                }
              } else {
                throw new Error(`Unsupported AccessChain base %${base}`);
              }
            } else if (op === 61) { // OpLoad
              const ptr = ops[2];
              if (th.fnMem.has(ptr)) {
                R.set(ops[1], th.fnMem.get(ptr) >>> 0);
              } else {
                const pObj = R.get(ptr);
                if (pObj.kind === 'val') R.set(ops[1], pObj.val >>> 0);
                else if (pObj.kind === 'wg') R.set(ops[1], wgMem.get(pObj.varId)[pObj.idx] >>> 0);
                else if (pObj.kind === 'ssbo') {
                  const buf = varBuffers.get(pObj.varId);
                  assert.ok(buf && pObj.wordIdx < buf.length, `SSBO OOB load in ${shortName}: idx=${pObj.wordIdx} len=${buf ? buf.length : 0}`);
                  R.set(ops[1], buf[pObj.wordIdx] >>> 0);
                } else throw new Error(`Bad OpLoad ptr ${JSON.stringify(pObj)}`);
              }
            } else if (op === 62) { // OpStore
              const ptr = ops[0];
              const v = getU(ops[1]);
              if (th.fnMem.has(ptr)) {
                th.fnMem.set(ptr, v);
              } else {
                const pObj = R.get(ptr);
                if (pObj.kind === 'wg') wgMem.get(pObj.varId)[pObj.idx] = v;
                else if (pObj.kind === 'ssbo') {
                  const buf = varBuffers.get(pObj.varId);
                  assert.ok(buf && pObj.wordIdx < buf.length, `SSBO OOB store in ${shortName}: idx=${pObj.wordIdx} len=${buf ? buf.length : 0}`);
                  buf[pObj.wordIdx] = v;
                } else throw new Error(`Bad OpStore ptr ${JSON.stringify(pObj)}`);
              }
            } else if (op === 12) { // OpExtInst
              const extOp = ops[3];
              assert.equal(extOp, 31, `Unsupported GLSL.std.450 extOp ${extOp}`);
              R.set(ops[1], f32Sqrt(getU(ops[4])));
            } else if (op === 81) { // OpCompositeExtract
              R.set(ops[1], R.get(ops[2])[ops[3]] >>> 0);
            } else if (op === 111) { // OpConvertSToF
              R.set(ops[1], f32Bits(getI(ops[2])));
            } else if (op === 112) { // OpConvertUToF
              R.set(ops[1], f32Bits(getU(ops[2])));
            } else if (op === 124) { // OpBitcast
              R.set(ops[1], getU(ops[2]));
            } else if (op === 126) { // OpSNegate
              R.set(ops[1], (-getI(ops[2])) >>> 0);
            } else if (op === 128) { R.set(ops[1], (getU(ops[2]) + getU(ops[3])) >>> 0); }
            else if (op === 130) { R.set(ops[1], (getU(ops[2]) - getU(ops[3])) >>> 0); }
            else if (op === 132) { R.set(ops[1], Math.imul(getU(ops[2]), getU(ops[3])) >>> 0); }
            else if (op === 134) { R.set(ops[1], Math.trunc(getU(ops[2]) / getU(ops[3])) >>> 0); }
            else if (op === 135) { R.set(ops[1], Math.trunc(getI(ops[2]) / getI(ops[3])) >>> 0); }
            else if (op === 137) { R.set(ops[1], (getU(ops[2]) % getU(ops[3])) >>> 0); }
            else if (op === 138) { R.set(ops[1], (getI(ops[2]) % getI(ops[3])) >>> 0); }
            else if (op === 129) { R.set(ops[1], f32Add(getU(ops[2]), getU(ops[3]))); }
            else if (op === 131) { R.set(ops[1], f32Sub(getU(ops[2]), getU(ops[3]))); }
            else if (op === 133) { R.set(ops[1], f32Mul(getU(ops[2]), getU(ops[3]))); }
            else if (op === 136) { R.set(ops[1], f32Div(getU(ops[2]), getU(ops[3]))); }
            else if (op === 152) { // OpSMulExtended
              const prod = BigInt(getI(ops[2])) * BigInt(getI(ops[3]));
              const lo = Number(BigInt.asUintN(32, prod));
              const hi = Number(BigInt.asUintN(32, prod >> 32n));
              R.set(ops[1], [lo, hi]);
            } else if (op === 166) { R.set(ops[1], (R.get(ops[2]) || R.get(ops[3])) ? 1 : 0); }
            else if (op === 167) { R.set(ops[1], (R.get(ops[2]) && R.get(ops[3])) ? 1 : 0); }
            else if (op === 168) { R.set(ops[1], R.get(ops[2]) ? 0 : 1); }
            else if (op === 169) { R.set(ops[1], R.get(ops[2]) ? getU(ops[3]) : getU(ops[4])); }
            else if (op === 170) { R.set(ops[1], getU(ops[2]) === getU(ops[3]) ? 1 : 0); }
            else if (op === 171) { R.set(ops[1], getU(ops[2]) !== getU(ops[3]) ? 1 : 0); }
            else if (op === 172) { R.set(ops[1], getU(ops[2]) > getU(ops[3]) ? 1 : 0); }
            else if (op === 173) { R.set(ops[1], getI(ops[2]) > getI(ops[3]) ? 1 : 0); }
            else if (op === 174) { R.set(ops[1], getU(ops[2]) >= getU(ops[3]) ? 1 : 0); }
            else if (op === 175) { R.set(ops[1], getI(ops[2]) >= getI(ops[3]) ? 1 : 0); }
            else if (op === 176) { R.set(ops[1], getU(ops[2]) < getU(ops[3]) ? 1 : 0); }
            else if (op === 177) { R.set(ops[1], getI(ops[2]) < getI(ops[3]) ? 1 : 0); }
            else if (op === 178) { R.set(ops[1], getU(ops[2]) <= getU(ops[3]) ? 1 : 0); }
            else if (op === 179) { R.set(ops[1], getI(ops[2]) <= getI(ops[3]) ? 1 : 0); }
            else if (op === 194) { R.set(ops[1], (getU(ops[2]) >>> (getU(ops[3]) & 31)) >>> 0); }
            else if (op === 195) { R.set(ops[1], (getI(ops[2]) >> (getU(ops[3]) & 31)) >>> 0); }
            else if (op === 196) { R.set(ops[1], (getU(ops[2]) << (getU(ops[3]) & 31)) >>> 0); }
            else if (op === 197) { R.set(ops[1], (getU(ops[2]) | getU(ops[3])) >>> 0); }
            else if (op === 198) { R.set(ops[1], (getU(ops[2]) ^ getU(ops[3])) >>> 0); }
            else if (op === 199) { R.set(ops[1], (getU(ops[2]) & getU(ops[3])) >>> 0); }
            else if (op === 200) { R.set(ops[1], (~getU(ops[2])) >>> 0); }
            else if (op === 224) { // OpControlBarrier
              th.atBarrier = true;
            } else if (op === 59) { // OpVariable (Function storage class, pre-allocated in fnMem)
            } else if (op === 246 || op === 247) {
              // Merge annotations
            } else if (op === 249) {
              th.blk = fn.blocks.get(ops[0]);
              th.ip = 0;
            } else if (op === 250) {
              th.blk = fn.blocks.get(R.get(ops[0]) ? ops[1] : ops[2]);
              th.ip = 0;
            } else if (op === 253) {
              th.done = true;
            } else {
              throw new Error(`Unhandled SPIR-V opcode ${op} in ${shortName}`);
            }
          }
        };

        // Run all threads in workgroup cooperatively across barriers
        while (threads.some(t => !t.done)) {
          for (const th of threads) evalThread(th);
          const active = threads.filter(t => !t.done);
          if (active.length === 0) break;
          assert.equal(active.every(t => t.atBarrier), true, `Barrier divergence deadlock in ${shortName}`);
          for (const th of active) th.atBarrier = false;
        }
      }
    }
  }
}

function makeSentinelOut(count) {
  const buf = new Uint32Array(count * 4);
  for (let i = 0; i < count; i++) {
    buf[i * 4 + 0] = 0xdeadbeef;
    buf[i * 4 + 1] = STATUS_UNWRITTEN;
    buf[i * 4 + 2] = (-99) >>> 0;
    buf[i * 4 + 3] = 0x11223344;
  }
  return buf;
}

function readLanesI32(buf, count) {
  const iv = new Int32Array(buf.buffer, buf.byteOffset, buf.length);
  const out = [];
  for (let i = 0; i < count; i++) {
    out.push({ value: iv[i * 4], status: iv[i * 4 + 1], fault_index: iv[i * 4 + 2], pad: iv[i * 4 + 3] });
  }
  return out;
}

function readLanesF32(buf, count) {
  const iv = new Int32Array(buf.buffer, buf.byteOffset, buf.length);
  const out = [];
  for (let i = 0; i < count; i++) {
    out.push({ bits: buf[i * 4] >>> 0, status: iv[i * 4 + 1], fault_index: iv[i * 4 + 2], pad: iv[i * 4 + 3] });
  }
  return out;
}

function packQ8Words(bytes) {
  const words = new Uint32Array(Math.ceil(bytes.length / 4));
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i] & 0xff;
    words[i >>> 2] |= (b << ((i & 3) * 8)) >>> 0;
  }
  return words;
}

// ============================================================================
// Minimal PTX 8.0 Simulator for aq4_matvec_f32 and fwht256_f32
// ============================================================================

function parsePtxEntries(ptx) {
  const entries = new Map();
  const re = /\.visible\s+\.entry\s+(\w+)\s*\(([\s\S]*?)\)\s*\{([\s\S]*?)\n\}/g;
  let m;
  while ((m = re.exec(ptx)) !== null) {
    const name = m[1];
    const params = m[2].split(',').map(s => s.trim()).filter(Boolean).map(p => {
      const pm = p.match(/\.param\s+\.([a-z0-9]+)\s+(\w+)/);
      return { type: pm[1], name: pm[2] };
    });
    const shared = [];
    const lines = m[3].split('\n').map(l => l.replace(/\/\/.*$/, '').trim()).filter(Boolean);
    const body = [];
    const labels = new Map();
    for (const line of lines) {
      const sm = line.match(/^\.shared\s+\.align\s+\d+\s+\.b8\s+(\w+)\[(\d+)\];$/);
      if (sm) { shared.push({ name: sm[1], bytes: Number(sm[2]) }); continue; }
      if (line.startsWith('.reg ')) continue;
      if (line.endsWith(':')) { labels.set(line.slice(0, -1), body.length); continue; }
      body.push(line);
    }
    entries.set(name, { name, params, shared, body, labels });
  }
  return entries;
}

function simPtxKernel(entry, paramVals, memBuf, gridX, blockX) {
  const dv = new DataView(memBuf.buffer);
  const sharedBaseMap = new Map();
  let nextShared = 0x100000;
  for (const s of entry.shared) {
    sharedBaseMap.set(s.name, nextShared);
    nextShared += (s.bytes + 15) & ~15;
  }

  for (let cx = 0; cx < gridX; cx++) {
    const sDv = new DataView(new ArrayBuffer(nextShared - 0x100000 + 64));
    const threads = [];
    for (let tx = 0; tx < blockX; tx++) {
      threads.push({
        cx, tx, ntid: blockX,
        pc: 0, done: false, atBar: false, steps: 0,
        u32: new Map(), s32: new Map(), u64: new Map(), f32: new Map(), pred: new Map(),
      });
    }

    const rd = (th, op) => {
      if (op === '%ctaid.x') return BigInt(th.cx);
      if (op === '%ntid.x') return BigInt(th.ntid);
      if (op === '%tid.x') return BigInt(th.tx);
      if (op.startsWith('0x')) return BigInt(op);
      if (/^-?\d+$/.test(op)) return BigInt(op);
      if (sharedBaseMap.has(op)) return BigInt(sharedBaseMap.get(op));
      if (op.startsWith('%p')) return th.pred.get(op) ? 1n : 0n;
      if (op.startsWith('%ru') || op.startsWith('%rb')) return BigInt(th.u32.get(op) || 0);
      if (op.startsWith('%rs')) return BigInt(th.s32.get(op) || 0);
      if (op.startsWith('%rdu')) return th.u64.get(op) || 0n;
      if (op.startsWith('%f')) return BigInt(th.f32.get(op) || 0);
      throw new Error(`Unknown PTX operand: ${op}`);
    };
    const wr = (th, dst, val) => {
      if (dst.startsWith('%p')) th.pred.set(dst, Boolean(val));
      else if (dst.startsWith('%ru') || dst.startsWith('%rb')) th.u32.set(dst, Number(BigInt.asUintN(32, BigInt(val))));
      else if (dst.startsWith('%rs')) th.s32.set(dst, Number(BigInt.asIntN(32, BigInt(val))));
      else if (dst.startsWith('%rdu')) th.u64.set(dst, BigInt.asUintN(64, BigInt(val)));
      else if (dst.startsWith('%f')) th.f32.set(dst, Number(BigInt.asUintN(32, BigInt(val))));
      else throw new Error(`Unknown PTX dst: ${dst}`);
    };
    const parseAddr = (th, a) => {
      const m = a.slice(1, -1).match(/^(\%\w+)(?:\+(\d+))?$/);
      return Number(rd(th, m[1])) + (m[2] ? Number(m[2]) : 0);
    };
    const paramMap = new Map();
    entry.params.forEach((p, i) => paramMap.set(p.name, BigInt(paramVals[i])));

    const step = (th) => {
      while (!th.done && !th.atBar) {
        assert.ok(++th.steps < 500000, `PTX sim step limit in ${entry.name}`);
        let line = entry.body[th.pc++].replace(/;$/, '');
        const pm = line.match(/^@(!?)(\%\w+)\s+(.*)$/);
        if (pm) {
          const pv = Boolean(th.pred.get(pm[2]));
          if ((pm[1] === '!' ? !pv : pv) === false) continue;
          line = pm[3];
        }
        const sp = line.indexOf(' ');
        const op = sp < 0 ? line : line.slice(0, sp);
        const args = sp < 0 ? [] : line.slice(sp + 1).split(',').map(s => s.trim());

        if (op === 'ret') { th.done = true; }
        else if (op === 'bra') { th.pc = entry.labels.get(args[0]); }
        else if (op === 'bar.sync') { th.atBar = true; }
        else if (op.startsWith('ld.param.')) { wr(th, args[0], paramMap.get(args[1].slice(1, -1))); }
        else if (op === 'cvta.to.global.u64') { wr(th, args[0], rd(th, args[1])); }
        else if (op.startsWith('mov.')) { wr(th, args[0], rd(th, args[1])); }
        else if (op.startsWith('cvt.u64.u32') || op.startsWith('cvt.u64.s32')) { wr(th, args[0], BigInt.asUintN(64, rd(th, args[1]))); }
        else if (op === 'cvt.rn.f32.s32') { wr(th, args[0], f32Bits(Number(rd(th, args[1])))); }
        else if (op === 'mad.lo.u32') { wr(th, args[0], (rd(th, args[1]) * rd(th, args[2]) + rd(th, args[3])) & 0xffffffffn); }
        else if (op === 'mul.wide.u32') { wr(th, args[0], rd(th, args[1]) * rd(th, args[2])); }
        else if (op === 'mul.lo.u64') { wr(th, args[0], BigInt.asUintN(64, rd(th, args[1]) * rd(th, args[2]))); }
        else if (op === 'add.u64' || op === 'add.u32') { wr(th, args[0], rd(th, args[1]) + rd(th, args[2])); }
        else if (op === 'sub.s32') { wr(th, args[0], rd(th, args[1]) - rd(th, args[2])); }
        else if (op === 'shl.b64' || op === 'shl.b32') { wr(th, args[0], rd(th, args[1]) << rd(th, args[2])); }
        else if (op === 'shr.u64' || op === 'shr.u32') { wr(th, args[0], BigInt.asUintN(64, rd(th, args[1])) >> rd(th, args[2])); }
        else if (op === 'and.b32') { wr(th, args[0], rd(th, args[1]) & rd(th, args[2])); }
        else if (op === 'xor.b32') { wr(th, args[0], rd(th, args[1]) ^ rd(th, args[2])); }
        else if (op.startsWith('selp.')) { wr(th, args[0], rd(th, args[3]) ? rd(th, args[1]) : rd(th, args[2])); }
        else if (op.startsWith('setp.')) {
          const [, cmp] = op.split('.');
          const a = rd(th, args[1]), b = rd(th, args[2]);
          const r = cmp === 'eq' ? a === b : cmp === 'ne' ? a !== b : cmp === 'ge' ? a >= b : a < b;
          wr(th, args[0], r ? 1n : 0n);
        } else if (op === 'add.rn.f32') { wr(th, args[0], f32Add(Number(rd(th, args[1])), Number(rd(th, args[2])))); }
        else if (op === 'sub.rn.f32') { wr(th, args[0], f32Sub(Number(rd(th, args[1])), Number(rd(th, args[2])))); }
        else if (op === 'mul.rn.f32') { wr(th, args[0], f32Mul(Number(rd(th, args[1])), Number(rd(th, args[2])))); }
        else if (op === 'ld.global.b32') { wr(th, args[0], dv.getUint32(parseAddr(th, args[1]), true)); }
        else if (op === 'ld.global.u8') { wr(th, args[0], dv.getUint8(parseAddr(th, args[1]))); }
        else if (op === 'st.global.b32' || op === 'st.global.s32') { dv.setUint32(parseAddr(th, args[0]), Number(rd(th, args[1]) & 0xffffffffn), true); }
        else if (op === 'ld.shared.b32') { wr(th, args[0], sDv.getUint32(parseAddr(th, args[1]) - 0x100000, true)); }
        else if (op === 'ld.shared.s32') { wr(th, args[0], sDv.getInt32(parseAddr(th, args[1]) - 0x100000, true)); }
        else if (op === 'st.shared.b32' || op === 'st.shared.s32') { sDv.setUint32(parseAddr(th, args[0]) - 0x100000, Number(rd(th, args[1]) & 0xffffffffn), true); }
        else throw new Error(`Unhandled PTX op: ${line}`);
      }
    };

    while (threads.some(t => !t.done)) {
      for (const th of threads) step(th);
      const active = threads.filter(t => !t.done);
      if (active.length === 0) break;
      assert.equal(active.every(t => t.atBar), true, `PTX barrier divergence in ${entry.name}`);
      for (const th of active) th.atBar = false;
    }
  }
}

// ============================================================================
// Tests
// ============================================================================

test('guardrails & confidentiality across Wave 16 Track 3 deliverables', () => {
  const forbidden = [
    /\/home\/[A-Za-z0-9_.-]+\//,
    new RegExp(['runelle', 'worktrees/'].join('-')),
    new RegExp(['b', 'lood'].join('')),
    new RegExp(['anomaly', 'co'].join('')),
    new RegExp(['jkin', 'drix'].join('')),
    new RegExp(['rat', 'tle'].join('')),
  ];
  for (const f of [SPIRV_SRC, SPIRV_MD, PTX_SRC, RT4CU_SRC, GPU_MOD_SRC, VERIFY_DRIVER_CU, __filename]) {
    assert.equal(fs.existsSync(f), true, `Missing deliverable: ${f}`);
    const txt = fs.readFileSync(f, 'utf8');
    for (const re of forbidden) {
      assert.equal(re.test(txt), false, `${f} matched forbidden pattern ${re}`);
    }
  }
});

test('runtime-stage4-cuda.c (31 symbols, gcc/clang -Werror -Wpedantic) & mock CUDA 12/13 async/pinned/graph traps', { skip: !IS_LINUX_X64 }, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-cuda-async-'));
  try {
    const rt4Obj = path.join(tmp, 'rt4.o');
    const gccObj = path.join(tmp, 'rt4cu-gcc.o');
    const clangObj = path.join(tmp, 'rt4cu-clang.o');
    execFileSync('gcc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic', '-c', RT4_SRC, '-o', rt4Obj], { env: CLEAN_ENV });
    execFileSync('gcc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic', '-c', RT4CU_SRC, '-o', gccObj], { env: CLEAN_ENV });
    execFileSync('clang', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic', '-c', RT4CU_SRC, '-o', clangObj], { env: CLEAN_ENV });

    const nm = execFileSync('nm', ['-g', '--defined-only', gccObj], { encoding: 'utf8', env: CLEAN_ENV });
    const syms = nm.trim().split('\n').map(l => l.trim().split(/\s+/).pop()).sort();
    assert.deepEqual(syms, EXPECTED_CUDA_EXPORTS);

    const gpuSrc = fs.readFileSync(GPU_MOD_SRC, 'utf8');
    for (const s of EXPECTED_CUDA_EXPORTS) {
      assert.match(gpuSrc, new RegExp(`extern fn ${s}\\(`), `gpu.runelle missing extern ${s}`);
    }
    for (const w of NEW_10_GPU_WRAPPERS) {
      assert.match(gpuSrc, new RegExp(`export fn ${w}\\(`), `gpu.runelle missing export ${w}`);
    }

    // Build direct C test harness
    const harnessSrc = path.join(tmp, 'harness.c');
    fs.writeFileSync(harnessSrc, `
#include <assert.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

extern int32_t r4_argc(void);
extern int32_t r4_argv(int32_t i);
extern int32_t r4_len(int32_t h);
extern int32_t r4_get8(int32_t h, int32_t idx);
extern int32_t r4_alloc(int32_t bytes);
extern int32_t r4_cuda_available(void);
extern int32_t r4_cuda_init(int32_t device_idx);
extern int32_t r4_cuda_shutdown(void);
extern int32_t r4_cuda_alloc(int32_t bytes);
extern int32_t r4_cuda_free(int32_t buf_h);
extern int32_t r4_cuda_htod(int32_t buf_h, int32_t src_h, int32_t dst_off, int32_t len);
extern int32_t r4_cuda_dtoh(int32_t buf_h, int32_t dst_h, int32_t src_off, int32_t len);
extern int32_t r4_cuda_stream_create(void);
extern int32_t r4_cuda_stream_sync(int32_t stream_h);
extern int32_t r4_cuda_stream_destroy(int32_t stream_h);
extern int32_t r4_cuda_host_alloc_pinned(int32_t bytes);
extern int32_t r4_cuda_host_free_pinned(int32_t pin_h);
extern int32_t r4_cuda_htod_async(int32_t buf_h, int32_t pin_h, int32_t dst_off, int32_t len, int32_t stream_h);
extern int32_t r4_cuda_dtoh_async(int32_t buf_h, int32_t pin_h, int32_t src_off, int32_t len, int32_t stream_h);
extern int32_t r4_cuda_graph_begin_capture(int32_t stream_h);
extern int32_t r4_cuda_graph_end_launch(int32_t stream_h);
extern int32_t r4_cuda_graph_free(int32_t graph_h);

int32_t runelle_stage4_entry(void) {
    char m[64];
    memset(m, 0, sizeof(m));
    assert(r4_argc() >= 2);
    int32_t mh = r4_argv(1);
    int32_t ml = r4_len(mh);
    if (ml > 63) ml = 63;
    for (int32_t i = 0; i < ml; i++) m[i] = (char)r4_get8(mh, i);
    if (strcmp(m, "cpu_only") == 0) {
        assert(r4_cuda_available() == 0);
        assert(r4_cuda_stream_create() == -1);
        assert(r4_cuda_host_alloc_pinned(64) == -1);
        assert(r4_cuda_shutdown() == 0);
        return 0;
    }
    if (strcmp(m, "trap_stream_zero") == 0) return r4_cuda_stream_sync(0);
    if (strcmp(m, "trap_pin_neg") == 0) return r4_cuda_host_alloc_pinned(-4);
    if (strcmp(m, "trap_graph_zero") == 0) return r4_cuda_graph_free(0);

    assert(r4_cuda_available() == 1);
    assert(r4_cuda_init(0) == 0);

    if (strcmp(m, "legacy_driver") == 0) {
        assert(r4_cuda_stream_create() == -1);
        assert(r4_cuda_host_alloc_pinned(32) == -1);
        int32_t b = r4_cuda_alloc(32);
        assert(b > 0);
        assert(r4_cuda_free(b) == 0);
        assert(r4_cuda_shutdown() == 0);
        return 0;
    }

    int32_t buf = r4_cuda_alloc(64);
    int32_t st = r4_cuda_stream_create();
    int32_t pin = r4_cuda_host_alloc_pinned(64);
    assert(buf > 0 && st > 0 && pin > 0);

    if (strcmp(m, "mock_ok") == 0) {
        assert(r4_cuda_htod_async(buf, pin, 0, 64, st) == 0);
        assert(r4_cuda_dtoh_async(buf, pin, 0, 64, st) == 0);
        assert(r4_cuda_stream_sync(st) == 0);
        assert(r4_cuda_graph_end_launch(st) == -1); /* not capturing yet */
        assert(r4_cuda_graph_begin_capture(st) == 0);
        assert(r4_cuda_graph_begin_capture(st) == -1); /* already capturing */
        int32_t grp = r4_cuda_graph_end_launch(st);
        assert(grp > 0);
        assert(r4_cuda_graph_free(grp) == 0);
        assert(r4_cuda_stream_destroy(st) == 0);
        int32_t st2 = r4_cuda_stream_create();
        assert(st2 != st); /* bumped generation */
        assert(r4_cuda_stream_destroy(st2) == 0);
        assert(r4_cuda_host_free_pinned(pin) == 0);
        assert(r4_cuda_free(buf) == 0);
        assert(r4_cuda_shutdown() == 0);
        return 0;
    }
    if (strcmp(m, "trap_stream_uaf") == 0) { r4_cuda_stream_destroy(st); return r4_cuda_stream_sync(st); }
    if (strcmp(m, "trap_stream_dfree") == 0) { r4_cuda_stream_destroy(st); return r4_cuda_stream_destroy(st); }
    if (strcmp(m, "trap_stream_stale") == 0) { r4_cuda_stream_destroy(st); (void)r4_cuda_stream_create(); return r4_cuda_stream_sync(st); }
    if (strcmp(m, "trap_pin_uaf") == 0) { r4_cuda_host_free_pinned(pin); return r4_cuda_htod_async(buf, pin, 0, 16, st); }
    if (strcmp(m, "trap_pin_dfree") == 0) { r4_cuda_host_free_pinned(pin); return r4_cuda_host_free_pinned(pin); }
    if (strcmp(m, "trap_graph_dfree") == 0) { r4_cuda_graph_begin_capture(st); int32_t g = r4_cuda_graph_end_launch(st); r4_cuda_graph_free(g); return r4_cuda_graph_free(g); }
    if (strcmp(m, "trap_xkind_buf_as_stream") == 0) return r4_cuda_stream_sync(buf);
    if (strcmp(m, "trap_xkind_stream_as_buf") == 0) return r4_cuda_free(st);
    if (strcmp(m, "trap_xkind_pin_as_graph") == 0) return r4_cuda_graph_free(pin);
    if (strcmp(m, "trap_xkind_stream_as_pin") == 0) return r4_cuda_host_free_pinned(st);
    if (strcmp(m, "trap_htod_async_oob") == 0) return r4_cuda_htod_async(buf, pin, 48, 32, st);
    if (strcmp(m, "trap_dtoh_async_oob") == 0) return r4_cuda_dtoh_async(buf, pin, 0, 80, st);
    if (strcmp(m, "trap_htod_async_neg") == 0) return r4_cuda_htod_async(buf, pin, -4, 4, st);
    if (strcmp(m, "trap_after_shutdown") == 0) { r4_cuda_shutdown(); return r4_cuda_stream_sync(st); }
    return 99;
}
`);
    const harnessBin = path.join(tmp, 'harness');
    execFileSync('gcc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', rt4Obj, gccObj, harnessSrc, '-ldl', '-Wl,-z,noexecstack', '-o', harnessBin], { env: CLEAN_ENV });

    assert.equal(runBounded(harnessBin, ['cpu_only'], { env: CLEAN_ENV }).status, 0);
    for (const t of ['trap_stream_zero', 'trap_pin_neg', 'trap_graph_zero']) {
      assert.equal(runBounded(harnessBin, [t], { env: CLEAN_ENV }).status, 2, `${t} must exit 2`);
    }

    // Legacy mock without optional async symbols
    const legDir = path.join(tmp, 'mock-leg');
    fs.mkdirSync(legDir);
    const legSrc = path.join(legDir, 'mock_leg.c');
    fs.writeFileSync(legSrc, `
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
int cuInit(unsigned f) { (void)f; return 0; }
int cuDeviceGetCount(int *c) { *c = 1; return 0; }
int cuDeviceGet(int *d, int i) { *d = i; return 0; }
int cuDeviceGetName(char *n, int l, int d) { (void)d; strncpy(n, "MockLegacy", (size_t)l); return 0; }
int cuDeviceGetAttribute(int *pi, int a, int d) { (void)d; *pi = (a == 75) ? 12 : 0; return 0; }
int cuDevicePrimaryCtxRetain(void **c, int d) { (void)d; *c = (void*)0x1111; return 0; }
int cuDevicePrimaryCtxRelease(int d) { (void)d; return 0; }
int cuCtxSetCurrent(void *c) { (void)c; return 0; }
int cuCtxSynchronize(void) { return 0; }
int cuMemAlloc_v2(uint64_t *p, size_t n) { *p = (uint64_t)(uintptr_t)calloc(1, n); return 0; }
int cuMemFree_v2(uint64_t p) { free((void*)(uintptr_t)p); return 0; }
int cuMemcpyHtoD_v2(uint64_t d, const void *s, size_t n) { memcpy((void*)(uintptr_t)d, s, n); return 0; }
int cuMemcpyDtoH_v2(void *d, uint64_t s, size_t n) { memcpy(d, (const void*)(uintptr_t)s, n); return 0; }
int cuModuleLoadData(void **m, const void *i) { (void)i; *m = (void*)0x2222; return 0; }
int cuModuleUnload(void *m) { (void)m; return 0; }
int cuModuleGetFunction(void **f, void *m, const char *n) { (void)m; (void)n; *f = (void*)0x3333; return 0; }
int cuLaunchKernel(void *f, unsigned gx, unsigned gy, unsigned gz, unsigned bx, unsigned by, unsigned bz, unsigned sm, void *s, void **p, void **e) {
  (void)f;(void)gx;(void)gy;(void)gz;(void)bx;(void)by;(void)bz;(void)sm;(void)s;(void)p;(void)e; return 0;
}
`);
    execFileSync('gcc', ['-std=c11', '-O2', '-shared', '-fPIC', '-Wall', '-Wextra', '-Werror', legSrc, '-o', path.join(legDir, 'libcuda.so.1')], { env: CLEAN_ENV });
    assert.equal(runBounded(harnessBin, ['legacy_driver'], { env: { ...CLEAN_ENV, LD_LIBRARY_PATH: legDir } }).status, 0);

    // Full CUDA 12/13.0+ async mock libcuda.so.1
    const mockDir = path.join(tmp, 'mock-full');
    fs.mkdirSync(mockDir);
    const mockSrc = path.join(mockDir, 'mock_full.c');
    fs.writeFileSync(mockSrc, `
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
static int g_str_id = 1;
static int g_grp_id = 1;
int cuInit(unsigned f) { (void)f; return 0; }
int cuDeviceGetCount(int *c) { *c = 1; return 0; }
int cuDeviceGet(int *d, int i) { *d = i; return 0; }
int cuDeviceGetName(char *n, int l, int d) { (void)d; strncpy(n, "MockRTX", (size_t)l); return 0; }
int cuDeviceGetAttribute(int *pi, int a, int d) { (void)d; *pi = (a == 75) ? 12 : 0; return 0; }
int cuDevicePrimaryCtxRetain(void **c, int d) { (void)d; *c = (void*)0x1111; return 0; }
int cuDevicePrimaryCtxRelease(int d) { (void)d; return 0; }
int cuCtxSetCurrent(void *c) { (void)c; return 0; }
int cuCtxSynchronize(void) { return 0; }
int cuMemAlloc_v2(uint64_t *p, size_t n) { *p = (uint64_t)(uintptr_t)calloc(1, n); return 0; }
int cuMemFree_v2(uint64_t p) { free((void*)(uintptr_t)p); return 0; }
int cuMemcpyHtoD_v2(uint64_t d, const void *s, size_t n) { memcpy((void*)(uintptr_t)d, s, n); return 0; }
int cuMemcpyDtoH_v2(void *d, uint64_t s, size_t n) { memcpy(d, (const void*)(uintptr_t)s, n); return 0; }
int cuModuleLoadData(void **m, const void *i) { (void)i; *m = (void*)0x2222; return 0; }
int cuModuleUnload(void *m) { (void)m; return 0; }
int cuModuleGetFunction(void **f, void *m, const char *n) { (void)m; (void)n; *f = (void*)0x3333; return 0; }
int cuLaunchKernel(void *f, unsigned gx, unsigned gy, unsigned gz, unsigned bx, unsigned by, unsigned bz, unsigned sm, void *s, void **p, void **e) {
  (void)f;(void)gx;(void)gy;(void)gz;(void)bx;(void)by;(void)bz;(void)sm;(void)s;(void)p;(void)e; return 0;
}
int cuStreamCreate(void **ph, unsigned f) { (void)f; *ph = (void*)(uintptr_t)(g_str_id++); return 0; }
int cuStreamSynchronize(void *s) { (void)s; return 0; }
int cuStreamDestroy_v2(void *s) { (void)s; return 0; }
int cuMemHostAlloc(void **pp, size_t n, unsigned f) { (void)f; *pp = calloc(1, n); return 0; }
int cuMemFreeHost(void *p) { free(p); return 0; }
int cuMemcpyHtoDAsync_v2(uint64_t d, const void *s, size_t n, void *st) { (void)st; memcpy((void*)(uintptr_t)d, s, n); return 0; }
int cuMemcpyDtoHAsync_v2(void *d, uint64_t s, size_t n, void *st) { (void)st; memcpy(d, (const void*)(uintptr_t)s, n); return 0; }
int cuStreamBeginCapture_v2(void *s, unsigned m) { (void)s; (void)m; return 0; }
int cuStreamEndCapture(void *s, void **g) { (void)s; *g = (void*)(uintptr_t)(g_grp_id++); return 0; }
int cuGraphInstantiateWithFlags(void **ge, void *g, uint64_t f) { (void)g; (void)f; *ge = (void*)(uintptr_t)(0x4000 + (g_grp_id++)); return 0; }
int cuGraphLaunch(void *ge, void *s) { (void)ge; (void)s; return 0; }
int cuGraphExecDestroy(void *ge) { (void)ge; return 0; }
int cuGraphDestroy(void *g) { (void)g; return 0; }
`);
    execFileSync('gcc', ['-std=c11', '-O2', '-shared', '-fPIC', '-Wall', '-Wextra', '-Werror', mockSrc, '-o', path.join(mockDir, 'libcuda.so.1')], { env: CLEAN_ENV });
    const mockEnv = { ...CLEAN_ENV, LD_LIBRARY_PATH: mockDir };
    const okRes = runBounded(harnessBin, ['mock_ok'], { env: mockEnv });
    assert.equal(okRes.status, 0, okRes.stderr.toString());
    for (const trap of [
      'trap_stream_uaf', 'trap_stream_dfree', 'trap_stream_stale',
      'trap_pin_uaf', 'trap_pin_dfree', 'trap_graph_dfree',
      'trap_xkind_buf_as_stream', 'trap_xkind_stream_as_buf',
      'trap_xkind_pin_as_graph', 'trap_xkind_stream_as_pin',
      'trap_htod_async_oob', 'trap_dtoh_async_oob', 'trap_htod_async_neg',
      'trap_after_shutdown',
    ]) {
      assert.equal(runBounded(harnessBin, [trap], { env: mockEnv }).status, 2, `${trap} must exit 2`);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('verify_ptx_driver.cu host oracle self-test (14 kernels incl. aq4_matvec_f32 & fwht256_f32)', { skip: !IS_LINUX_X64 }, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-ptx-oracle-'));
  try {
    const bin = path.join(tmp, 'verify_ptx_oracles');
    execFileSync('g++', [
      '-std=c++17', '-O2', '-Wall', '-Wextra', '-Werror', '-ffp-contract=off',
      '-DRUNELLE_HOST_TEST', '-DRUNELLE_HOST_ORACLE_TEST',
      '-x', 'c++', VERIFY_DRIVER_CU, '-o', bin,
    ], { env: CLEAN_ENV });
    const out = execFileSync(bin, [], { encoding: 'utf8', env: CLEAN_ENV });
    assert.match(out, /Host oracle check passed/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test.describe('Pure-Runelle SPIR-V 1.0 & 14-Kernel PTX 8.0+ End-to-End', { skip: !IS_LINUX_X64 }, () => {
  let tmp;
  let poisonEnv;
  let spvA;
  let spvB;
  let spvOpt;
  let ptxA;
  let ptxOpt;

  test.before(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-spirv-ptx-'));
    const poisonDir = path.join(tmp, 'poison');
    fs.mkdirSync(poisonDir);
    const cleanEnv = { ...CLEAN_ENV, TMPDIR: tmp };
    poisonEnv = { PATH: `${poisonDir}:/usr/bin:/bin`, LC_ALL: 'C', TMPDIR: tmp };
    for (const tool of ['node', 'rustc', 'as']) {
      fs.writeFileSync(path.join(poisonDir, tool), `#!/bin/sh\necho "FORBIDDEN:${tool}" >&2\nexit 99\n`, { mode: 0o755 });
    }
    const { rc4Exe, rc4optExe, rt4Obj } = bootstrapStage4Compilers(tmp, cleanEnv, poisonEnv);
    const build = (compiler, src, name) => {
      const exe = path.join(tmp, name);
      execFileSync('/bin/sh', [DRIVER_SH, 'build', '--rc4', compiler, '--runtime-obj', rt4Obj, src, '-o', exe], { cwd: tmp, env: poisonEnv, timeout: 25000 });
      assertCleanElfExe(exe, CLEAN_ENV);
      return exe;
    };
    spvA = build(rc4Exe, SPIRV_SRC, 'runellec_spirv_a');
    spvB = build(rc4Exe, SPIRV_SRC, 'runellec_spirv_b');
    spvOpt = build(rc4optExe, SPIRV_SRC, 'runellec_spirv_opt');
    ptxA = build(rc4Exe, PTX_SRC, 'runellec_ptx_a');
    ptxOpt = build(rc4optExe, PTX_SRC, 'runellec_ptx_opt');
  });

  test.after(() => {
    if (tmp && fs.existsSync(tmp)) fs.rmSync(tmp, { recursive: true, force: true });
  });

  test('1. runellec-spirv: rc4_3 === rc4opt_3, Standard === Spell, valid SPIR-V 1.0 structure & CLI errors', () => {
    const rA = runBounded(spvA, [], { input: STD_SPIRV_ALL, env: poisonEnv });
    const rB = runBounded(spvB, [], { input: STD_SPIRV_ALL, env: poisonEnv });
    const rOpt = runBounded(spvOpt, [], { input: STD_SPIRV_ALL, env: poisonEnv });
    const rSpl = runBounded(spvA, [], { input: SPELL_SPIRV_ALL, env: poisonEnv });
    assert.equal(rA.status, 0, rA.stderr.toString());
    assert.equal(rB.status, 0, rB.stderr.toString());
    assert.equal(rOpt.status, 0, rOpt.stderr.toString());
    assert.equal(rSpl.status, 0, rSpl.stderr.toString());
    assert.equal(rA.stdout.equals(rB.stdout), true, 'SPIR-V runA !== runB');
    assert.equal(rA.stdout.equals(rOpt.stdout), true, 'SPIR-V rc4_3 !== rc4opt_3');
    assert.equal(rA.stdout.equals(rSpl.stdout), true, 'SPIR-V Standard !== Spell');

    const mod = parseAndValidateSpv(rA.stdout);
    assert.deepEqual([...mod.entryPoints.keys()], [
      'runelle_add_i32',
      'runelle_mul_i32',
      'runelle_row_sum_i32',
      'runelle_matmul_f32',
      'runelle_rmsnorm_f32',
      'runelle_q8_matvec_f32',
      'runelle_fwht256_f32',
      'runelle_user_affine_div',
      'runelle_user_loop_sum',
    ]);
    assert.ok(mod.noContractCount >= 10, 'Expected NoContraction decorations on FP32 ops');
    assert.deepEqual(mod.execModes.get(mod.entryPoints.get('runelle_fwht256_f32').fnId).args, [256, 1, 1]);

    // -o file emission + --local-size
    const outPath = path.join(tmp, 'out.spv');
    const rFile = runBounded(spvA, ['--local-size', '32', '-o', outPath], { input: STD_SPIRV_ALL, env: poisonEnv });
    assert.equal(rFile.status, 0, rFile.stderr.toString());
    const mod32 = parseAndValidateSpv(fs.readFileSync(outPath));
    assert.deepEqual(mod32.execModes.get(mod32.entryPoints.get('runelle_add_i32').fnId).args, [32, 1, 1]);
    assert.deepEqual(mod32.execModes.get(mod32.entryPoints.get('runelle_fwht256_f32').fnId).args, [256, 1, 1]);

    // External Khronos spirv-val / spirv-dis verification (strictly required when RUNELLE_REQUIRE_EXTERNAL_VALIDATORS=1)
    if (REQUIRE_EXT) {
      assert.equal(HAS_SPIRV_VAL, true, 'RUNELLE_REQUIRE_EXTERNAL_VALIDATORS=1 requires spirv-val');
      assert.equal(HAS_SPIRV_DIS, true, 'RUNELLE_REQUIRE_EXTERNAL_VALIDATORS=1 requires spirv-dis');
    }
    const report = { spirvValVerified: false, spirvDisVerified: false };
    if (HAS_SPIRV_VAL) {
      const outPath64 = path.join(tmp, 'out64.spv');
      fs.writeFileSync(outPath64, rA.stdout);
      const sv64 = spawnSync('spirv-val', ['--target-env', 'vulkan1.0', outPath64], { encoding: 'utf8' });
      assert.equal(sv64.status, 0, `spirv-val (local-size 64) failed: ${sv64.stderr}`);
      const sv32 = spawnSync('spirv-val', ['--target-env', 'vulkan1.0', outPath], { encoding: 'utf8' });
      assert.equal(sv32.status, 0, `spirv-val (local-size 32) failed: ${sv32.stderr}`);
      report.spirvValVerified = true;
    }
    if (HAS_SPIRV_DIS) {
      const sd = spawnSync('spirv-dis', [outPath], { encoding: 'utf8' });
      assert.equal(sd.status, 0, `spirv-dis failed: ${sd.stderr}`);
      assert.ok(sd.stdout.includes('OpCapability Shader'), 'Missing OpCapability Shader in spirv-dis output');
      assert.equal(sd.stdout.includes('OpCapability Int64'), false, 'Unexpected OpCapability Int64 in spirv-dis output');
      assert.equal(sd.stdout.includes('OpCapability Int8'), false, 'Unexpected OpCapability Int8 in spirv-dis output');
      for (const epName of [
        'runelle_add_i32',
        'runelle_mul_i32',
        'runelle_row_sum_i32',
        'runelle_matmul_f32',
        'runelle_rmsnorm_f32',
        'runelle_q8_matvec_f32',
        'runelle_fwht256_f32',
        'runelle_user_affine_div',
        'runelle_user_loop_sum',
      ]) {
        assert.match(sd.stdout, new RegExp(`OpEntryPoint GLCompute %\\S+ "${epName}"`), `Missing entrypoint ${epName} in spirv-dis`);
      }
      report.spirvDisVerified = true;
    }
    assert.equal(typeof report.spirvValVerified, 'boolean');
    assert.equal(typeof report.spirvDisVerified, 'boolean');

    // Error rejections
    for (const bad of [
      { args: ['--local-size', '0'], input: STD_SPIRV_ALL },
      { args: ['--local-size', '512'], input: STD_SPIRV_ALL },
      { args: [], input: 'program\n' },
      { args: [], input: 'program\nkernel fn add_i32(a: i32) -> i32 {}\n' },
      { args: [], input: 'program\n@gpu kernel fn k(x: Int) -> Int { x = 1\n return x }\n' },
      { args: [], input: 'program\n@gpu\n' },
    ]) {
      const r = runBounded(spvA, bad.args, { input: bad.input, env: poisonEnv });
      assert.equal(r.status, 2, `Expected exit 2 for ${JSON.stringify(bad)}`);
      assert.equal(r.stdout.length, 0);
    }
  });

  test('2. Real SPIR-V binary SSA simulator verifies all 7 library kernels + fault injection', () => {
    const r = runBounded(spvA, [], { input: STD_SPIRV_ALL, env: poisonEnv });
    assert.equal(r.status, 0, r.stderr.toString());
    const mod = parseAndValidateSpv(r.stdout);

    const bindByName = (shortName, obj) => {
      const bm = getKernelBindings(mod, shortName);
      const map = new Map();
      for (const [b, role] of bm.entries()) {
        assert.ok(role in obj, `Missing buffer role ${shortName}.${role}`);
        map.set(b, obj[role]);
      }
      return map;
    };

    // 2a. add_i32
    {
      const a = new Int32Array([5, INT32_MAX, INT32_MAX, INT32_MIN, INT32_MIN, 0, -7]);
      const b = new Int32Array([-2, 0, 1, 0, -1, 0, 7]);
      const out = makeSentinelOut(a.length + 1);
      dispatchSpv(mod, 'runelle_add_i32', [1, 1, 1], bindByName('add_i32', {
        params: new Uint32Array([a.length]),
        a: new Uint32Array(a.buffer),
        b: new Uint32Array(b.buffer),
        out,
      }));
      const lanes = readLanesI32(out, a.length + 1);
      assert.deepEqual(lanes.slice(0, a.length), [
        { value: 3, status: STATUS_OK, fault_index: -1, pad: 0 },
        { value: INT32_MAX, status: STATUS_OK, fault_index: -1, pad: 0 },
        { value: 0, status: STATUS_OVERFLOW, fault_index: 2, pad: 0 },
        { value: INT32_MIN, status: STATUS_OK, fault_index: -1, pad: 0 },
        { value: 0, status: STATUS_OVERFLOW, fault_index: 4, pad: 0 },
        { value: 0, status: STATUS_OK, fault_index: -1, pad: 0 },
        { value: 0, status: STATUS_OK, fault_index: -1, pad: 0 },
      ]);
      assert.equal(lanes[a.length].status, STATUS_UNWRITTEN);
    }

    // 2b. mul_i32 (OpSMulExtended exact 32-bit widening!)
    {
      const a = new Int32Array([0, INT32_MIN, INT32_MIN, INT32_MAX, 46340, 46341, -46341, INT32_MIN]);
      const b = new Int32Array([INT32_MIN, 1, -1, 2, 46340, 46341, 46341, 0]);
      const out = makeSentinelOut(a.length);
      dispatchSpv(mod, 'runelle_mul_i32', [1, 1, 1], bindByName('mul_i32', {
        params: new Uint32Array([a.length]),
        a: new Uint32Array(a.buffer),
        b: new Uint32Array(b.buffer),
        out,
      }));
      assert.deepEqual(readLanesI32(out, a.length), [
        { value: 0, status: STATUS_OK, fault_index: -1, pad: 0 },
        { value: INT32_MIN, status: STATUS_OK, fault_index: -1, pad: 0 },
        { value: 0, status: STATUS_OVERFLOW, fault_index: 2, pad: 0 },
        { value: 0, status: STATUS_OVERFLOW, fault_index: 3, pad: 0 },
        { value: 2147395600, status: STATUS_OK, fault_index: -1, pad: 0 },
        { value: 0, status: STATUS_OVERFLOW, fault_index: 5, pad: 0 },
        { value: 0, status: STATUS_OVERFLOW, fault_index: 6, pad: 0 },
        { value: 0, status: STATUS_OK, fault_index: -1, pad: 0 },
      ]);
    }

    // 2c. row_sum_i32
    {
      const data = new Int32Array([1, -2, 3, INT32_MAX, 1, -1, INT32_MIN, -1, 1, INT32_MAX, -INT32_MAX, INT32_MIN]);
      const out = makeSentinelOut(4);
      dispatchSpv(mod, 'runelle_row_sum_i32', [1, 1, 1], bindByName('row_sum_i32', {
        params: new Uint32Array([4, 3]),
        data: new Uint32Array(data.buffer),
        out,
      }));
      assert.deepEqual(readLanesI32(out, 4), [
        { value: 2, status: STATUS_OK, fault_index: -1, pad: 0 },
        { value: 0, status: STATUS_OVERFLOW, fault_index: 1, pad: 0 },
        { value: 0, status: STATUS_OVERFLOW, fault_index: 1, pad: 0 },
        { value: INT32_MIN, status: STATUS_OK, fault_index: -1, pad: 0 },
      ]);
    }

    // 2d. matmul_f32 (non-fused RN counterexample + NaN precedence over overflow)
    {
      const a = new Uint32Array([0x3f800001, 0xbf800000, 0x00000003, 0x7f7fffff, 0x7f7fffff, 0x7fc01234]);
      const b = new Uint32Array([0x3f7ffffe, 0x7f800000, 0x3f800000, 0x3f800000, 0x3f000000, 0x3f800000]);
      const out = makeSentinelOut(4);
      dispatchSpv(mod, 'runelle_matmul_f32', [1, 1, 1], bindByName('matmul_f32', {
        params: new Uint32Array([1, 2, 3, 2]),
        a, b, out,
      }));
      const lanes = readLanesF32(out, 4);
      const exp0 = f32Add(f32Add(f32Mul(a[0], b[0]), f32Mul(a[1], b[2])), f32Mul(a[2], b[4]));
      assert.deepEqual(lanes[0], { bits: exp0, status: STATUS_OK, fault_index: -1, pad: 0 });
      assert.deepEqual(lanes[1], { bits: 0, status: STATUS_FLOAT_INF, fault_index: 0, pad: 0 });
      assert.deepEqual(lanes[2], { bits: 0, status: STATUS_FLOAT_NAN, fault_index: 2, pad: 0 });
      assert.deepEqual(lanes[3], { bits: 0, status: STATUS_FLOAT_INF, fault_index: 0, pad: 0 });
    }

    // 2e. rmsnorm_f32
    {
      const x = new Uint32Array([
        f32Bits(1), f32Bits(-2), f32Bits(3), f32Bits(-4),
        f32Bits(0.5), 0x7fc00001, f32Bits(1), f32Bits(2),
      ]);
      const w = new Uint32Array([f32Bits(1), f32Bits(0.5), f32Bits(-1.5), f32Bits(2)]);
      const eps = 0x3727c5ac;
      const out = makeSentinelOut(8);
      dispatchSpv(mod, 'runelle_rmsnorm_f32', [1, 1, 1], bindByName('rmsnorm_f32', {
        params: new Uint32Array([2, 4, eps]),
        x, weight: w, out,
      }));
      const lanes = readLanesF32(out, 8);
      let ssq = 0;
      for (let j = 0; j < 4; j++) ssq = canon0(f32Add(ssq, canon0(f32Mul(x[j], x[j]))));
      const den = f32Sqrt(f32Add(f32Div(ssq, f32Bits(4)), eps));
      for (let j = 0; j < 4; j++) {
        assert.deepEqual(lanes[j], { bits: canon0(f32Mul(f32Div(x[j], den), w[j])), status: STATUS_OK, fault_index: -1, pad: 0 });
        assert.deepEqual(lanes[4 + j], { bits: 0, status: STATUS_FLOAT_NAN, fault_index: 1, pad: 0 });
      }
    }

    // 2f. q8_matvec_f32 (packed 4x s8/u32!)
    {
      const wq = [1, -2, 3, -4, -128, 0, 127, 1, 5, 5, 5, 5, 2, -2, 2, -2];
      const scales = new Uint32Array([f32Bits(0.5), f32Bits(0.25), 0x7fc00002, 0x7f7fffff]);
      const x = new Uint32Array([f32Bits(2.0), f32Bits(-3.0), f32Bits(1.5), 0x80000000]);
      const out = makeSentinelOut(4);
      dispatchSpv(mod, 'runelle_q8_matvec_f32', [1, 1, 1], bindByName('q8_matvec_f32', {
        params: new Uint32Array([4, 4]),
        w_q8_packed: packQ8Words(wq),
        scales, x, out,
      }));
      assert.deepEqual(readLanesF32(out, 4), [
        { bits: f32Bits(6.25), status: STATUS_OK, fault_index: -1, pad: 0 },
        { bits: f32Bits(-16.375), status: STATUS_OK, fault_index: -1, pad: 0 },
        { bits: 0, status: STATUS_FLOAT_NAN, fault_index: -1, pad: 0 },
        { bits: 0, status: STATUS_FLOAT_INF, fault_index: -1, pad: 0 },
      ]);
    }

    // 2g. fwht256_f32 (256-thread workgroup barrier involution + NaN + butterfly Inf overflow!)
    {
      const x = new Uint32Array(3 * 256);
      x[0] = f32Bits(1.0);
      x[1] = f32Bits(-2.0);
      x[5] = f32Bits(3.5);
      x[255] = f32Bits(0.5);
      x[256 + 17] = 0x7fc00003; // row 1 NaN at 17
      x[512 + 3] = 0x7f7fffff;  // row 2 FLT_MAX + FLT_MAX overflow in stage s=1 at idx 3 & 4? Pair (2,3) & (3,2)
      x[512 + 2] = 0x7f7fffff;
      const out = makeSentinelOut(3 * 256);
      dispatchSpv(mod, 'runelle_fwht256_f32', [3, 1, 1], bindByName('fwht256_f32', {
        params: new Uint32Array([3]),
        x, out,
      }));
      const lanes = readLanesF32(out, 3 * 256);
      const mid = new Uint32Array(256);
      for (let i = 0; i < 256; i++) {
        assert.equal(lanes[i].status, STATUS_OK);
        mid[i] = lanes[i].bits;
        assert.deepEqual(lanes[256 + i], { bits: 0, status: STATUS_FLOAT_NAN, fault_index: 17, pad: 0 });
        assert.deepEqual(lanes[512 + i], { bits: 0, status: STATUS_FLOAT_INF, fault_index: 2, pad: 0 });
      }
      // Involution: FWHT(FWHT(v)) === v bit-exact!
      const rtOut = makeSentinelOut(256);
      dispatchSpv(mod, 'runelle_fwht256_f32', [1, 1, 1], bindByName('fwht256_f32', {
        params: new Uint32Array([1]),
        x: mid, out: rtOut,
      }));
      const rtLanes = readLanesF32(rtOut, 256);
      for (let i = 0; i < 256; i++) {
        assert.equal(rtLanes[i].status, STATUS_OK);
        assert.equal(rtLanes[i].bits, x[i], `SPIR-V fwht256 involution mismatch at ${i}`);
      }
    }
  });

  test('3. Real SPIR-V binary SSA simulator verifies general @gpu kernels & fault codes', () => {
    const r = runBounded(spvA, [], { input: STD_SPIRV_ALL, env: poisonEnv });
    assert.equal(r.status, 0, r.stderr.toString());
    const mod = parseAndValidateSpv(r.stdout);
    const bindByName = (shortName, obj) => {
      const bm = getKernelBindings(mod, shortName);
      const map = new Map();
      for (const [b, role] of bm.entries()) map.set(b, obj[role]);
      return map;
    };

    // user_affine_div: ok + oob, div0, geis, overflow, INT32_MIN / -1
    const runAff = (count, fuel, arr, n, denom, scale) => {
      const out = makeSentinelOut(count);
      dispatchSpv(mod, 'runelle_user_affine_div', [1, 1, 1], bindByName('user_affine_div', {
        params: new Uint32Array([count, fuel, n >>> 0, denom >>> 0, scale >>> 0]),
        a: new Uint32Array(new Int32Array(arr).buffer),
        out,
      }));
      return readLanesI32(out, count);
    };
    assert.deepEqual(runAff(5, 16, [4, 5, -6, 7], 4, 3, 2), [
      { value: 11, status: STATUS_OK, fault_index: -1, pad: 0 },
      { value: 1, status: STATUS_OK, fault_index: -1, pad: 0 },
      { value: -13, status: STATUS_OK, fault_index: -1, pad: 0 },
      { value: 1, status: STATUS_OK, fault_index: -1, pad: 0 },
      { value: 0, status: STATUS_BOUNDS, fault_index: 4, pad: 0 },
    ]);
    assert.equal(runAff(1, 16, [4], 1, 0, 1)[0].status, STATUS_DIV_ZERO);
    assert.equal(runAff(1, 16, [INT32_MIN], 1, -1, 1)[0].status, STATUS_DIV_ZERO);
    assert.equal(runAff(1, 16, [4], 1, 1, 0)[0].status, STATUS_GEIS);
    assert.equal(runAff(1, 16, [INT32_MAX], 1, 1, 2)[0].status, STATUS_OVERFLOW);

    // user_loop_sum: ok (break/continue), fuel exhausted, geis, overflow
    const runLoop = (count, fuel, data, n, limit) => {
      const out = makeSentinelOut(count);
      dispatchSpv(mod, 'runelle_user_loop_sum', [1, 1, 1], bindByName('user_loop_sum', {
        params: new Uint32Array([count, fuel, n >>> 0, limit >>> 0]),
        data: new Uint32Array(new Int32Array(data).buffer),
        out,
      }));
      return readLanesI32(out, count);
    };
    assert.deepEqual(runLoop(3, 16, [3, 0, 4, 5], 4, 6), [
      { value: 12, status: STATUS_OK, fault_index: -1, pad: 0 },
      { value: 13, status: STATUS_OK, fault_index: -1, pad: 0 },
      { value: 14, status: STATUS_OK, fault_index: -1, pad: 0 },
    ]);
    assert.deepEqual(runLoop(1, 2, [3, 0, 4, 5], 4, 4), [
      { value: 0, status: STATUS_FUEL_EXHAUSTED, fault_index: 2, pad: 0 },
    ]);
    assert.equal(runLoop(1, 16, [1], 1, -1)[0].status, STATUS_GEIS);
    assert.equal(runLoop(1, 16, [INT32_MAX, 1], 2, 2)[0].status, STATUS_OVERFLOW);
  });

  test('4. 14-kernel PTX 8.0+: rc4_3 === rc4opt_3, Standard === Spell, aq4_matvec_f32 & fwht256_f32 simulation', () => {
    const rA = runBounded(ptxA, ['--arch', 'sm_120'], { input: STD_PTX_14, env: poisonEnv });
    const rOpt = runBounded(ptxOpt, ['--arch', 'sm_120'], { input: STD_PTX_14, env: poisonEnv });
    const rSpl = runBounded(ptxA, ['--arch', 'sm_120'], { input: SPELL_PTX_14, env: poisonEnv });
    assert.equal(rA.status, 0, rA.stderr.toString());
    assert.equal(rOpt.status, 0, rOpt.stderr.toString());
    assert.equal(rSpl.status, 0, rSpl.stderr.toString());
    const ptxText = rA.stdout.toString('utf8');
    assert.equal(ptxText, rOpt.stdout.toString('utf8'), '14-kernel PTX rc4_3 !== rc4opt_3');
    assert.equal(ptxText, rSpl.stdout.toString('utf8'), '14-kernel PTX Standard !== Spell');
    assert.equal(/fma\.|ex2\.approx|rsqrt\.approx|\.ftz/.test(ptxText), false, 'Forbidden approx/fma/ftz op in strict-RN PTX');

    const entries = parsePtxEntries(ptxText);
    assert.equal(entries.size, 14);
    assert.ok(entries.has('runelle_aq4_matvec_f32'));
    assert.ok(entries.has('runelle_fwht256_f32'));

    // Simulate runelle_aq4_matvec_f32 (odd cols=5, nibbles [-8..7], NaN scale, FLT_MAX overflow)
    {
      const mem = new Uint8Array(4096);
      const dv = new DataView(mem.buffer);
      const wBytes = [0x97, 0xF1, 0x03, 0x08, 0x87, 0x0A, 0x55, 0x55, 0x05, 0x22, 0x22, 0x02];
      const scales = [f32Bits(0.5), f32Bits(0.25), 0x7fc00002, 0x7f7fffff];
      const xv = [f32Bits(2.0), f32Bits(-3.0), f32Bits(1.5), 0x80000000, f32Bits(1.0)];
      const pw = 64, ps = 128, px = 256, po = 512;
      wBytes.forEach((b, i) => { mem[pw + i] = b; });
      scales.forEach((u, i) => dv.setUint32(ps + i * 4, u, true));
      xv.forEach((u, i) => dv.setUint32(px + i * 4, u, true));
      for (let i = 0; i < 4; i++) dv.setUint32(po + i * 16 + 4, STATUS_UNWRITTEN, true);

      simPtxKernel(entries.get('runelle_aq4_matvec_f32'), [4, 5, pw, ps, px, po], mem, 1, 32);
      const got = readLanesF32(new Uint32Array(mem.buffer, po, 16), 4);
      // Row 0: [7, -7, 1, -1, 3] . [2, -3, 1.5, 0, 1] * 0.5 = (14 + 21 + 1.5 + 0 + 3) * 0.5 = 19.75
      // Row 1: [-8, 0, 7, -8, -6] . [2, -3, 1.5, 0, 1] * 0.25 = (-16 + 0 + 10.5 + 0 - 6) * 0.25 = -2.875
      assert.deepEqual(got, [
        { bits: f32Bits(19.75), status: STATUS_OK, fault_index: -1, pad: 0 },
        { bits: f32Bits(-2.875), status: STATUS_OK, fault_index: -1, pad: 0 },
        { bits: 0, status: STATUS_FLOAT_NAN, fault_index: -1, pad: 0 },
        { bits: 0, status: STATUS_FLOAT_INF, fault_index: -1, pad: 0 },
      ]);
    }

    // Simulate runelle_fwht256_f32 (256-thread block + bar.sync 0 + involution + NaN + Inf)
    {
      const mem = new Uint8Array(65536);
      const dv = new DataView(mem.buffer);
      const px = 256, po = 4096;
      const row0 = new Uint32Array(256);
      row0[0] = f32Bits(1.0);
      row0[1] = f32Bits(-2.0);
      row0[5] = f32Bits(3.5);
      row0[255] = f32Bits(0.5);
      for (let i = 0; i < 256; i++) dv.setUint32(px + i * 4, row0[i], true);
      dv.setUint32(px + (256 + 42) * 4, 0x7fc00003, true);
      dv.setUint32(px + (512 + 2) * 4, 0x7f7fffff, true);
      dv.setUint32(px + (512 + 3) * 4, 0x7f7fffff, true);

      simPtxKernel(entries.get('runelle_fwht256_f32'), [3, px, po], mem, 3, 256);
      const lanes = readLanesF32(new Uint32Array(mem.buffer, po, 3 * 256 * 4), 3 * 256);
      const mid = new Uint32Array(256);
      for (let i = 0; i < 256; i++) {
        assert.equal(lanes[i].status, STATUS_OK);
        mid[i] = lanes[i].bits;
        assert.deepEqual(lanes[256 + i], { bits: 0, status: STATUS_FLOAT_NAN, fault_index: 42, pad: 0 });
        assert.deepEqual(lanes[512 + i], { bits: 0, status: STATUS_FLOAT_INF, fault_index: 2, pad: 0 });
      }
      // Second pass involution check
      const px2 = 20000, po2 = 24000;
      for (let i = 0; i < 256; i++) dv.setUint32(px2 + i * 4, mid[i], true);
      simPtxKernel(entries.get('runelle_fwht256_f32'), [1, px2, po2], mem, 1, 256);
      const rt = readLanesF32(new Uint32Array(mem.buffer, po2, 256 * 4), 256);
      for (let i = 0; i < 256; i++) {
        assert.equal(rt[i].status, STATUS_OK);
        assert.equal(rt[i].bits, row0[i], `PTX fwht256 involution mismatch at ${i}`);
      }
    }
  });
});
