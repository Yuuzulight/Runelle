#!/usr/bin/env node
'use strict';

// Cross-OS verification runner for Runelle Stage-4 sys64 Runtime
//   - runtime-stage4-sys64.c    (checked i64/u64, IEEE-754 f32/f16/bf16 & FWHT256,
//                                zero-copy mmap, positional fd I/O, >128 MiB arena)
//   - runtime-stage4-portable.c (portable C11 base runtime across all 4 OSes)
//   - stdlib/stage4/sys64.runelle (ergonomic wrappers over all 71 primitives)
//
// Targets:
//   - linux-x64   : ELF64 x86-64 (rc4_3)
//   - win64-coff  : Windows x64 PE/COFF .obj (rc4_win64)
//   - arm64-macho : macOS Apple Silicon Mach-O .o (rc4_arm64 --format macho)
//   - arm64-elf   : Linux ARM64 ELF64 AArch64 .o (rc4_arm64 --format elf)
//
// Modes:
//   1. Native Linux x64 end-to-end (gcc + clang + readelf + nm + runtime tests):
//        node tools/ci/stage4-sys64-cross-verify.js --target linux-x64
//   2. Offline cross-target compilation + structural/ABI verification:
//        node tools/ci/stage4-sys64-cross-verify.js --target win64-coff|arm64-macho|arm64-elf --compile-only
//   3. Emit cross-OS object bundle on Linux x64 (for CI artifact upload):
//        node tools/ci/stage4-sys64-cross-verify.js --emit-bundle <dir> [--target <t>]
//   4. Verify bundle natively on Linux x64, Windows x64 MSVC, macOS ARM64, or Linux ARM64:
//        node tools/ci/stage4-sys64-cross-verify.js --verify-bundle <dir> [--target <t>]

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  VALID_TARGETS,
  detectHostTarget,
  objectExtFor,
  validateStage4Elf64,
  validateStage4Coff,
  validateStage4MachO,
  bootstrapStage4Compilers,
} = require('./stage4-cross-verify');

const REPO_ROOT = path.resolve(__dirname, '../..');
const STAGE4_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage4');
const STDLIB_S4_DIR = path.join(REPO_ROOT, 'stdlib', 'stage4');
const RT_PORTABLE_C = path.join(STAGE4_DIR, 'runtime-stage4-portable.c');
const RT_SYS64_C = path.join(STAGE4_DIR, 'runtime-stage4-sys64.c');
const VALID_TARGET_SET = new Set(VALID_TARGETS);

const EXPECTED_EXPORTS = [
  'r4_aq2_0_dot',
  'r4_arena_free',
  'r4_arena_new',
  'r4_arena_read',
  'r4_arena_size_hi',
  'r4_arena_size_lo',
  'r4_arena_write',
  'r4_bf16_to_f32_bits',
  'r4_f16_to_f32_bits',
  'r4_f32_add_bits',
  'r4_f32_axpy',
  'r4_f32_cmp_bits',
  'r4_f32_cos_bits',
  'r4_f32_div_bits',
  'r4_f32_dot',
  'r4_f32_exp_bits',
  'r4_f32_from_i32_bits',
  'r4_f32_fwht256',
  'r4_f32_log_bits',
  'r4_f32_mul_bits',
  'r4_f32_pow_bits',
  'r4_f32_rmsnorm',
  'r4_f32_sin_bits',
  'r4_f32_softmax',
  'r4_f32_sqrt_bits',
  'r4_f32_sub_bits',
  'r4_f32_tanh_bits',
  'r4_f32_to_bf16_bits',
  'r4_f32_to_f16_bits',
  'r4_f32_to_i32_bits',
  'r4_fd_close',
  'r4_fd_open',
  'r4_fd_pread',
  'r4_fd_pwrite',
  'r4_fd_size_hi',
  'r4_fd_size_lo',
  'r4_i64_add',
  'r4_i64_and',
  'r4_i64_cmp',
  'r4_i64_div',
  'r4_i64_free',
  'r4_i64_from_i32',
  'r4_i64_hi',
  'r4_i64_lo',
  'r4_i64_mul',
  'r4_i64_new',
  'r4_i64_or',
  'r4_i64_rem',
  'r4_i64_sar',
  'r4_i64_shl',
  'r4_i64_shr',
  'r4_i64_sub',
  'r4_i64_to_hex',
  'r4_i64_xor',
  'r4_mmap_close',
  'r4_mmap_get32',
  'r4_mmap_get8',
  'r4_mmap_open_ro',
  'r4_mmap_read',
  'r4_mmap_size_hi',
  'r4_mmap_size_lo',
  'r4_q4_0_dot',
  'r4_q4_k_dot',
  'r4_q6_k_dot',
  'r4_q8_0_dot',
  'r4_u32_add_wrap',
  'r4_u32_mul_wrap',
  'r4_u32_rotl',
  'r4_u32_rotr',
  'r4_u32_sub_wrap',
  'r4_u64_cmp',
];

const ALLOWED_R4_IMPORTS = new Set(['r4_len', 'r4_get8', 'r4_set8', 'r4_get32', 'r4_set32']);

const sha256 = buf => createHash('sha256').update(buf).digest('hex');

function f32Bits(v) {
  const b = Buffer.alloc(4);
  b.writeFloatLE(v, 0);
  return b.readInt32LE(0);
}

function bitsToF32(bits) {
  const b = Buffer.alloc(4);
  b.writeInt32LE(bits | 0, 0);
  return b.readFloatLE(0);
}

function hasCommand(cmd, args = ['--version']) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, timeout: 10000 });
  return !r.error && r.status === 0;
}

function runBounded(exe, args = [], opts = {}) {
  const { input, cwd, env } = opts;
  if (process.platform === 'linux' && fs.existsSync('/usr/bin/setpriv') && fs.existsSync('/usr/bin/prlimit')) {
    const r = spawnSync('/usr/bin/setpriv', [
      '--no-new-privs', '/usr/bin/prlimit', '--cpu=20', '--', exe, ...args,
    ], {
      cwd,
      env,
      input,
      maxBuffer: 32 << 20,
      timeout: 30000,
    });
    if (r.error) throw r.error;
    return r;
  }
  const r = spawnSync(exe, args, {
    cwd,
    env,
    input,
    maxBuffer: 32 << 20,
    timeout: 30000,
    windowsHide: true,
  });
  if (r.error) throw r.error;
  return r;
}

function parseArgs(argv) {
  let target = null;
  let compileOnly = false;
  let emitBundle = null;
  let verifyBundle = null;
  let jsonOnly = false;
  let outPath = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--target') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --target');
      target = argv[++i];
    } else if (arg === '--compile-only') {
      compileOnly = true;
    } else if (arg === '--emit-bundle') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --emit-bundle');
      emitBundle = path.resolve(argv[++i]);
    } else if (arg === '--verify-bundle') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --verify-bundle');
      verifyBundle = path.resolve(argv[++i]);
    } else if (arg === '--json') {
      jsonOnly = true;
    } else if (arg === '--out') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --out');
      outPath = path.resolve(argv[++i]);
    } else if (arg === '-h' || arg === '--help') {
      console.log(
        'Usage: node tools/ci/stage4-sys64-cross-verify.js ' +
        '[--target linux-x64|win64-coff|arm64-macho|arm64-elf] [--compile-only] ' +
        '[--emit-bundle <dir>] [--verify-bundle <dir>] [--json] [--out <file.json>]'
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (emitBundle && verifyBundle) {
    throw new Error('Cannot specify both --emit-bundle and --verify-bundle');
  }
  if (target && !VALID_TARGET_SET.has(target)) {
    throw new Error(`Unsupported --target: ${target} (expected ${VALID_TARGETS.join('|')})`);
  }

  const hostTarget = detectHostTarget();
  if (emitBundle) {
    if (hostTarget !== 'linux-x64') {
      throw new Error(`--emit-bundle requires Linux x64 host (got ${process.platform}/${process.arch})`);
    }
  } else if (verifyBundle) {
    if (!target) {
      if (!hostTarget) throw new Error(`Unsupported host ${process.platform}/${process.arch}; specify --target`);
      target = hostTarget;
    }
    if (!compileOnly && target !== hostTarget) {
      throw new Error(`Cannot natively execute target '${target}' on host ${process.platform}/${process.arch}`);
    }
  } else {
    if (!target) {
      if (!hostTarget) throw new Error(`Unsupported host ${process.platform}/${process.arch}; specify --target --compile-only`);
      target = hostTarget;
    }
    if (!compileOnly && target !== hostTarget) {
      throw new Error(
        `Cannot natively execute target '${target}' on host ${process.platform}/${process.arch}; pass --compile-only or --emit-bundle`
      );
    }
  }

  return { target, hostTarget, compileOnly, emitBundle, verifyBundle, jsonOnly, outPath };
}

function buildSys64Workloads() {
  const f1_5 = f32Bits(1.5);
  const f2_25 = f32Bits(2.25);
  const f2_5 = f32Bits(2.5);
  const f3_0 = f32Bits(3.0);
  const f5_0 = f32Bits(5.0);
  const f7_5 = f32Bits(7.5);
  const f2_0 = f32Bits(2.0);
  const f9_0 = f32Bits(9.0);
  const fNeg1 = f32Bits(-1.0);
  const f0_5 = f32Bits(0.5);
  const f4_0 = f32Bits(4.0);
  const fNeg2_0 = f32Bits(-2.0);

  return [
    {
      id: 'sys64_functional',
      label: 'i64/u64, f32/f16/bf16/dot/axpy/fwht256, mmap, pread/pwrite, and 160 MiB arena round-trip',
      libs: ['sys64', 'mem', 'io', 'str'],
      mode: 'functional',
      wantExit: 0,
      src: `
program
fn check(cond: Int, code: Int) -> Int {
  if cond == 0 { abort(code) }
  return 0
}

fn check_bits_close_i32(label: Int, val: Int) -> Int {
  io_print(label)
  let s = str_from_i32(val)
  io_println(s)
  str_free(s)
  return 0
}

fn main() -> Int {
  // 1. Checked i64 / u64 arithmetic, shifts, signed vs unsigned cmp, hex, free/reuse.
  let two32 = i64_new(0, 1)
  let ten = i64_from_i32(10)
  let prod = i64_mul(two32, ten)
  check(i64_lo(prod) == 0, 10)
  check(i64_hi(prod) == 10, 11)

  let neg_one = i64_from_i32(-1)
  let one = i64_from_i32(1)
  check(i64_cmp(neg_one, one) == -1, 12)
  check(u64_cmp(neg_one, one) == 1, 13)
  check(i64_cmp(two32, two32) == 0, 14)

  let sum = i64_add(prod, i64_from_i32(7))
  let diff = i64_sub(sum, i64_from_i32(10))
  check(i64_hi(diff) == 9, 15)
  check(i64_lo(diff) == -3, 16)

  let neg10b = i64_mul(i64_new(0, -1), i64_from_i32(10))
  let neg_ten = i64_sub(i64_from_i32(0), prod)
  let three = i64_from_i32(3)
  let q = i64_div(neg_ten, three)
  let r = i64_rem(neg_ten, three)
  check(i64_cmp(i64_add(i64_mul(q, three), r), neg_ten) == 0, 17)
  check(i64_lo(r) == -1, 18)
  check(i64_hi(r) == -1, 19)
  // INT64_MIN / 1 == INT64_MIN
  let intmin = i64_new(0, -2147483647 - 1)
  let intmin_d = i64_div(intmin, one)
  check(i64_cmp(intmin_d, intmin) == 0, 20)

  let a_bit = i64_new(15, 240)
  let b_bit = i64_new(51, 15)
  check(i64_lo(i64_and(a_bit, b_bit)) == 3, 21)
  check(i64_hi(i64_and(a_bit, b_bit)) == 0, 22)
  check(i64_lo(i64_or(a_bit, b_bit)) == 63, 23)
  check(i64_hi(i64_or(a_bit, b_bit)) == 255, 24)
  check(i64_lo(i64_xor(a_bit, b_bit)) == 60, 25)
  check(i64_hi(i64_xor(a_bit, b_bit)) == 255, 26)

  let s1 = i64_shl(one, 35)
  check(i64_lo(s1) == 0, 27)
  check(i64_hi(s1) == 8, 28)
  let s2 = i64_shr(neg_one, 32)
  check(i64_lo(s2) == -1, 29)
  check(i64_hi(s2) == 0, 30)
  let s3 = i64_sar(neg_one, 32)
  check(i64_lo(s3) == -1, 31)
  check(i64_hi(s3) == -1, 32)
  check(i64_cmp(i64_shl(one, 0), one) == 0, 33)
  check(i64_cmp(i64_shr(s1, 0), s1) == 0, 34)
  check(i64_cmp(i64_sar(neg_one, 0), neg_one) == 0, 35)

  // 0x01234567cafebabe -> lo = -889275714, hi = 19088743
  let hx = i64_new(-889275714, 19088743)
  let hexbuf = alloc(16)
  check(i64_to_hex(hx, hexbuf) == 16, 36)
  io_print("HEX=")
  io_println(hexbuf)
  free(hexbuf)

  // Verify handle partition & free-list reuse
  let hx_slot = hx & 131071
  check(hx_slot >= 48001 && hx_slot <= 80768, 37)
  i64_free(neg10b)
  let reused = i64_from_i32(77)
  check(i64_lo(reused) == 77, 38)
  i64_free(reused)

  // 2. IEEE-754 f32 / f16 / bf16 scalar conversions
  check(f32_add_bits(${f1_5}, ${f2_25}) == ${f32Bits(3.75)}, 40)
  check(f32_sub_bits(${f5_0}, ${f1_5}) == ${f32Bits(3.5)}, 41)
  check(f32_mul_bits(${f3_0}, ${f2_5}) == ${f7_5}, 42)
  check(f32_div_bits(${f7_5}, ${f2_5}) == ${f3_0}, 43)
  check(f32_sqrt_bits(${f9_0}) == ${f3_0}, 44)
  check(f32_sqrt_bits(${f2_0}) == ${f32Bits(Math.fround(Math.sqrt(2.0)))}, 45)
  let nan_bits = f32_sqrt_bits(${fNeg1})
  check(((nan_bits >> 23) & 255) == 255 && (nan_bits & 8388607) != 0, 46)

  check(f16_to_f32_bits(15360) == ${f32Bits(1.0)}, 47)   // 0x3C00 -> 1.0f
  check(f16_to_f32_bits(49152) == ${fNeg2_0}, 48)        // 0xC000 -> -2.0f
  check(f16_to_f32_bits(1) == 864026624, 49)             // 0x0001 -> 2^-24 (0x33800000)
  check(f16_to_f32_bits(31744) == 2139095040, 50)        // 0x7C00 -> +Inf (0x7F800000)
  let hnan = f16_to_f32_bits(32256)                      // 0x7E00 -> qNaN
  check(((hnan >> 23) & 255) == 255 && (hnan & 8388607) != 0, 51)

  check(bf16_to_f32_bits(16256) == ${f32Bits(1.0)}, 52)  // 0x3F80 -> 1.0f
  check(f32_to_bf16_bits(1065385984) == 16256, 53)       // 0x3F808000 tie even -> 0x3F80
  check(f32_to_bf16_bits(1065451520) == 16258, 54)       // 0x3F818000 tie odd  -> 0x3F82
  check(f32_to_bf16_bits(2139095041) == 32704, 55)       // 0x7F800001 sNaN     -> 0x7FC0

  // 3. f32_dot & f32_axpy (with non-zero element offsets)
  let va = alloc(24)
  let vb = alloc(24)
  set32(va, 1, ${f1_5})
  set32(va, 2, ${f2_0})
  set32(va, 3, ${fNeg2_0})
  set32(va, 4, ${f4_0})
  set32(vb, 2, ${f2_0})
  set32(vb, 3, ${f3_0})
  set32(vb, 4, ${f0_5})
  set32(vb, 5, ${f2_5})
  // dot = 1.5*2 + 2*3 + (-2)*0.5 + 4*2.5 = 3 + 6 - 1 + 10 = 18.0
  check(f32_dot(va, 1, vb, 2, 4) == ${f32Bits(18.0)}, 56)
  // zero count at exact end returns 0.0
  check(f32_dot(va, 6, vb, 6, 0) == 0, 57)

  // axpy: vb[2..6] = 2.5 * va[1..5] + vb[2..6]
  f32_axpy(${f2_5}, va, 1, vb, 2, 4)
  check(get32(vb, 2) == ${f32Bits(5.75)}, 58)
  check(get32(vb, 3) == ${f32Bits(8.0)}, 59)
  check(get32(vb, 4) == ${f32Bits(-4.5)}, 60)
  check(get32(vb, 5) == ${f32Bits(12.5)}, 61)
  free(va)
  free(vb)

  // 4. Normalized orthogonal FWHT256 (H * H = I, norm preserved, non-identity)
  let fw = alloc(1088) // 272 f32 elements, test non-zero offset 5
  let mut i = 0
  while i < 256 {
    let val = ((i * 17 + 3) % 19) - 9
    let fb = f32_div_bits(f32_mul_bits(${f0_5}, i32_to_f32_bits_local(val)), ${f2_0})
    set32(fw, 5 + i, fb)
    i = i + 1
  }
  let orig = alloc(1024)
  i = 0
  while i < 256 {
    set32(orig, i, get32(fw, 5 + i))
    i = i + 1
  }
  let norm0 = f32_dot(fw, 5, fw, 5, 256)
  f32_fwht256(fw, 5)
  let norm1 = f32_dot(fw, 5, fw, 5, 256)
  // Emit first transformed element to verify transform is non-identity
  check_bits_close_i32("FWHT_MID0=", get32(fw, 5))
  check_bits_close_i32("FWHT_NORM0=", norm0)
  check_bits_close_i32("FWHT_NORM1=", norm1)
  f32_fwht256(fw, 5)
  i = 0
  while i < 256 {
    let b0 = get32(orig, i)
    let b1 = get32(fw, 5 + i)
    if b0 != b1 {
      io_print("FWHT_MISMATCH=")
      let si = str_from_i32(i)
      io_println(si)
      str_free(si)
      abort(62)
    }
    i = i + 1
  }
  free(orig)
  free(fw)

  // 5. Missing file returns -1 for both mmap_open_ro and fd_open
  check(mmap_open_ro("no_such_file_sys64.bin") == -1, 63)
  check(fd_open("no_such_file_sys64.bin", SYS64_FD_RO) == -1, 64)

  // 6. Positional fd_open / fd_pwrite / fd_pread + zero-copy mmap_open_ro / read / get8 / get32
  let fd = fd_open("sys64_io.bin", SYS64_FD_RW_CREATE)
  check(fd > 0, 65)
  let fd_slot = fd & 131071
  check(fd_slot >= 81793 && fd_slot <= 82816, 66)

  let p1 = "SYS64_HEAD!"
  check(fd_pwrite(fd, 0, 0, p1, 0, len(p1)) == len(p1), 67)
  let p2 = alloc(12)
  set32(p2, 0, 305419896)   // 0x12345678
  set32(p2, 1, -1412567295) // 0xABCDEF01
  set32(p2, 2, 16909060)    // 0x04030201 -> LE bytes 01 02 03 04
  // Write at unaligned sparse offset 8193
  check(fd_pwrite(fd, 8193, 0, p2, 0, 12) == 12, 68)
  check(fd_size_lo(fd) == 8205 && fd_size_hi(fd) == 0, 69)

  // Read back at unaligned dst_off=3 and check short EOF read
  let rbuf = alloc(32)
  check(fd_pread(fd, 8193, 0, rbuf, 3, 12) == 12, 70)
  i = 0
  while i < 12 {
    check(get8(rbuf, 3 + i) == get8(p2, i), 71)
    i = i + 1
  }
  check(fd_pread(fd, 8200, 0, rbuf, 0, 20) == 5, 72)
  fd_close(fd)

  // Open read-only via mmap and verify exact bytes & unaligned get32
  let m = mmap_open_ro("sys64_io.bin")
  check(m > 0, 73)
  let m_slot = m & 131071
  check(m_slot >= 80769 && m_slot <= 81792, 74)
  check(mmap_size_lo(m) == 8205 && mmap_size_hi(m) == 0, 75)
  check(mmap_get8(m, 0, 0) == 83, 76) // 'S'
  check(mmap_get32(m, 8193, 0) == 305419896, 77)
  check(mmap_get32(m, 8197, 0) == -1412567295, 78)
  let mbuf = alloc(20)
  check(mmap_read(m, 8193, 0, mbuf, 5, 12) == 12, 79)
  i = 0
  while i < 12 {
    check(get8(mbuf, 5 + i) == get8(p2, i), 80)
    i = i + 1
  }
  // Check sparse zero hole at offset 4096
  check(mmap_get32(m, 4096, 0) == 0, 81)
  mmap_close(m)
  free(p2)
  free(rbuf)
  free(mbuf)

  // Empty file mmap check
  let efd = fd_open("sys64_empty.bin", SYS64_FD_RW_CREATE)
  check(efd > 0, 82)
  fd_close(efd)
  let em = mmap_open_ro("sys64_empty.bin")
  check(em > 0, 83)
  check(mmap_size_lo(em) == 0 && mmap_size_hi(em) == 0, 84)
  let zbuf = alloc(4)
  check(mmap_read(em, 0, 0, zbuf, 0, 0) == 0, 85)
  mmap_close(em)
  free(zbuf)

  // 7. 160 MiB large arena (>128 MiB cap of default r4_alloc!)
  let ar = arena_new(160)
  check(ar > 0, 86)
  let a_slot = ar & 131071
  check(a_slot >= 82817 && a_slot <= 83072, 87)
  check(arena_size_lo(ar) == 167772160 && arena_size_hi(ar) == 0, 88)

  let tag = alloc(8)
  set32(tag, 0, 1145132097) // 0x44415441
  set32(tag, 1, 909522486)  // 0x36363636
  let out_t = alloc(8)
  // Offset 0
  check(arena_write(ar, 0, 0, tag, 0, 8) == 8, 89)
  // Offset 64 MiB + 3 (unaligned)
  check(arena_write(ar, 67108867, 0, tag, 0, 8) == 8, 90)
  // Offset 128 MiB boundary (134217728)
  check(arena_write(ar, 134217728, 0, tag, 0, 8) == 8, 91)
  // Offset 160 MiB - 8 (167772152)
  check(arena_write(ar, 167772152, 0, tag, 0, 8) == 8, 92)

  check(arena_read(ar, 0, 0, out_t, 0, 8) == 8, 93)
  check(get32(out_t, 0) == 1145132097 && get32(out_t, 1) == 909522486, 94)
  check(arena_read(ar, 67108867, 0, out_t, 0, 8) == 8, 95)
  check(get32(out_t, 0) == 1145132097 && get32(out_t, 1) == 909522486, 96)
  check(arena_read(ar, 134217728, 0, out_t, 0, 8) == 8, 97)
  check(get32(out_t, 0) == 1145132097 && get32(out_t, 1) == 909522486, 98)
  check(arena_read(ar, 167772152, 0, out_t, 0, 8) == 8, 99)
  check(get32(out_t, 0) == 1145132097 && get32(out_t, 1) == 909522486, 100)
  // Untouched middle page stays zero
  check(arena_read(ar, 100663296, 0, out_t, 0, 8) == 8, 101)
  check(get32(out_t, 0) == 0 && get32(out_t, 1) == 0, 102)

  arena_free(ar)
  free(tag)
  free(out_t)

  io_println("SYS64_OK")
  return 0
}

// Convert small signed integer [-9..9] to exact IEEE-754 f32 bits without float syntax
fn i32_to_f32_bits_local(v: Int) -> Int {
  if v == 0 { return 0 }
  if v < 0 { return i32_to_f32_bits_local(-v) | (-2147483647 - 1) }
  let mut acc = 0
  let mut k = 0
  while k < v {
    acc = f32_add_bits(acc, ${f32Bits(1.0)})
    k = k + 1
  }
  return acc
}
`,
    },
    // Exit-3 arithmetic traps
    {
      id: 'trap_i64_add_overflow',
      label: 'i64 INT64_MAX + 1 traps exit 3',
      libs: ['sys64'],
      wantExit: 3,
      src: `
program
fn main() -> Int {
  let max = i64_new(-1, 2147483647)
  let one = i64_from_i32(1)
  return i64_add(max, one)
}
`,
    },
    {
      id: 'trap_i64_sub_overflow',
      label: 'i64 INT64_MIN - 1 traps exit 3',
      libs: ['sys64'],
      wantExit: 3,
      src: `
program
fn main() -> Int {
  let min = i64_new(0, -2147483647 - 1)
  let one = i64_from_i32(1)
  return i64_sub(min, one)
}
`,
    },
    {
      id: 'trap_i64_mul_overflow',
      label: 'i64 INT64_MAX * 2 traps exit 3',
      libs: ['sys64'],
      wantExit: 3,
      src: `
program
fn main() -> Int {
  let max = i64_new(-1, 2147483647)
  let two = i64_from_i32(2)
  return i64_mul(max, two)
}
`,
    },
    {
      id: 'trap_i64_div0',
      label: 'i64 division by zero traps exit 3',
      libs: ['sys64'],
      wantExit: 3,
      src: `
program
fn main() -> Int {
  return i64_div(i64_from_i32(42), i64_from_i32(0))
}
`,
    },
    {
      id: 'trap_i64_intmin_div_neg1',
      label: 'i64 INT64_MIN / -1 traps exit 3',
      libs: ['sys64'],
      wantExit: 3,
      src: `
program
fn main() -> Int {
  let min = i64_new(0, -2147483647 - 1)
  return i64_div(min, i64_from_i32(-1))
}
`,
    },
    {
      id: 'trap_i64_rem0',
      label: 'i64 remainder by zero traps exit 3',
      libs: ['sys64'],
      wantExit: 3,
      src: `
program
fn main() -> Int {
  return i64_rem(i64_from_i32(42), i64_from_i32(0))
}
`,
    },
    {
      id: 'trap_i64_intmin_rem_neg1',
      label: 'i64 INT64_MIN % -1 traps exit 3',
      libs: ['sys64'],
      wantExit: 3,
      src: `
program
fn main() -> Int {
  let min = i64_new(0, -2147483647 - 1)
  return i64_rem(min, i64_from_i32(-1))
}
`,
    },
    // Exit-2 safety traps
    {
      id: 'trap_i64_uaf',
      label: 'i64 use-after-free traps exit 2',
      libs: ['sys64'],
      wantExit: 2,
      src: `
program
fn main() -> Int {
  let h = i64_from_i32(123)
  i64_free(h)
  return i64_lo(h)
}
`,
    },
    {
      id: 'trap_i64_double_free',
      label: 'i64 double-free traps exit 2',
      libs: ['sys64'],
      wantExit: 2,
      src: `
program
fn main() -> Int {
  let h = i64_from_i32(123)
  i64_free(h)
  return i64_free(h)
}
`,
    },
    {
      id: 'trap_i64_wrong_kind',
      label: 'passing arena handle to i64_lo traps exit 2',
      libs: ['sys64'],
      wantExit: 2,
      src: `
program
fn main() -> Int {
  let a = arena_new(1)
  return i64_lo(a)
}
`,
    },
    {
      id: 'trap_i64_bad_shift',
      label: 'i64 shift >= 64 traps exit 2',
      libs: ['sys64'],
      wantExit: 2,
      src: `
program
fn main() -> Int {
  return i64_shl(i64_from_i32(1), 64)
}
`,
    },
    {
      id: 'trap_f32_dot_oob',
      label: 'f32_dot past buffer end traps exit 2',
      libs: ['sys64', 'mem'],
      wantExit: 2,
      src: `
program
fn main() -> Int {
  let b = alloc(16)
  return f32_dot(b, 0, b, 0, 5)
}
`,
    },
    {
      id: 'trap_f32_fwht_oob',
      label: 'f32_fwht256 past buffer end traps exit 2',
      libs: ['sys64', 'mem'],
      wantExit: 2,
      src: `
program
fn main() -> Int {
  let b = alloc(1024)
  return f32_fwht256(b, 1)
}
`,
    },
    {
      id: 'trap_mmap_uaf',
      label: 'mmap use-after-close traps exit 2',
      libs: ['sys64'],
      wantExit: 2,
      src: `
program
fn main() -> Int {
  let fd = fd_open("trap_mmap.bin", SYS64_FD_RW_CREATE)
  fd_pwrite(fd, 0, 0, "ABCD", 0, 4)
  fd_close(fd)
  let m = mmap_open_ro("trap_mmap.bin")
  mmap_close(m)
  return mmap_get8(m, 0, 0)
}
`,
    },
    {
      id: 'trap_mmap_double_close',
      label: 'mmap double-close traps exit 2',
      libs: ['sys64'],
      wantExit: 2,
      src: `
program
fn main() -> Int {
  let fd = fd_open("trap_mmap2.bin", SYS64_FD_RW_CREATE)
  fd_pwrite(fd, 0, 0, "ABCD", 0, 4)
  fd_close(fd)
  let m = mmap_open_ro("trap_mmap2.bin")
  mmap_close(m)
  return mmap_close(m)
}
`,
    },
    {
      id: 'trap_mmap_oob',
      label: 'mmap_read past EOF traps exit 2',
      libs: ['sys64', 'mem'],
      wantExit: 2,
      src: `
program
fn main() -> Int {
  let fd = fd_open("trap_mmap3.bin", SYS64_FD_RW_CREATE)
  fd_pwrite(fd, 0, 0, "ABCD", 0, 4)
  fd_close(fd)
  let m = mmap_open_ro("trap_mmap3.bin")
  let dst = alloc(8)
  return mmap_read(m, 0, 0, dst, 0, 5)
}
`,
    },
    {
      id: 'trap_fd_ro_pwrite',
      label: 'fd_pwrite on read-only fd traps exit 2',
      libs: ['sys64'],
      wantExit: 2,
      src: `
program
fn main() -> Int {
  let rw = fd_open("trap_ro.bin", SYS64_FD_RW_CREATE)
  fd_pwrite(rw, 0, 0, "ABCD", 0, 4)
  fd_close(rw)
  let ro = fd_open("trap_ro.bin", SYS64_FD_RO)
  return fd_pwrite(ro, 0, 0, "WXYZ", 0, 4)
}
`,
    },
    {
      id: 'trap_arena_cap',
      label: 'arena_new > 1024 MiB traps exit 2',
      libs: ['sys64'],
      wantExit: 2,
      src: `
program
fn main() -> Int {
  return arena_new(1025)
}
`,
    },
    {
      id: 'trap_arena_oob',
      label: 'arena_write past 160 MiB traps exit 2',
      libs: ['sys64'],
      wantExit: 2,
      src: `
program
fn main() -> Int {
  let a = arena_new(160)
  return arena_write(a, 167772158, 0, "ABCD", 0, 4)
}
`,
    },
    {
      id: 'trap_arena_uaf',
      label: 'arena use-after-free traps exit 2',
      libs: ['sys64', 'mem'],
      wantExit: 2,
      src: `
program
fn main() -> Int {
  let a = arena_new(1)
  arena_free(a)
  let dst = alloc(4)
  return arena_read(a, 0, 0, dst, 0, 4)
}
`,
    },
    {
      id: 'trap_arena_double_free',
      label: 'arena double-free traps exit 2',
      libs: ['sys64'],
      wantExit: 2,
      src: `
program
fn main() -> Int {
  let a = arena_new(1)
  arena_free(a)
  return arena_free(a)
}
`,
    },
  ];
}

function combineWorkloadSource(spec) {
  const parts = [];
  for (const libName of spec.libs) {
    parts.push(fs.readFileSync(path.join(STDLIB_S4_DIR, `${libName}.runelle`), 'utf8'));
  }
  parts.push(spec.src);
  return `${parts.join('\n\n')}\n`;
}

function compilerForTarget(target, workDir) {
  const cacheDir = path.join(workDir, 'compilers');
  fs.mkdirSync(cacheDir, { recursive: true });
  const compilers = bootstrapStage4Compilers(cacheDir, [target]);
  return {
    exe: compilers[target],
    args: target === 'arm64-macho' ? ['--format', 'macho'] : target === 'arm64-elf' ? ['--format', 'elf'] : [],
  };
}

function validateObject(target, objBytes, label, objPath) {
  if (target === 'linux-x64') {
    validateStage4Elf64(objBytes, { expectMachine: 62, expectZeroRelocs: false });
  } else if (target === 'win64-coff') {
    validateStage4Coff(objBytes, { expectZeroRelocs: false, objPath });
  } else if (target === 'arm64-macho') {
    validateStage4MachO(objBytes, { expectZeroRelocs: false });
  } else if (target === 'arm64-elf') {
    assert.ok(objBytes.length > 64, `${label}: ARM64 ELF too small`);
    assert.equal(objBytes.readUInt32BE(0), 0x7f454c46, `${label}: bad ELF magic`);
    assert.equal(objBytes.readUInt16LE(18), 183, `${label}: expected EM_AARCH64 (183)`);
  }
}

function verifySys64RuntimeSymbols(objPath) {
  if (!hasCommand('nm')) return;
  const defOut = execFileSync('nm', ['--defined-only', '-g', objPath], { encoding: 'utf8', timeout: 15000 });
  const exported = defOut
    .split('\n')
    .map(l => l.trim().split(/\s+/))
    .filter(p => p.length >= 3 && (p[1] === 'T' || p[1] === 'D' || p[1] === 'B' || p[1] === 'R'))
    .map(p => p[2].replace(/^_/, ''))
    .sort();
  assert.deepEqual(exported, EXPECTED_EXPORTS, `sys64 runtime exported symbols mismatch: ${exported.join(', ')}`);

  const undefOut = execFileSync('nm', ['-u', objPath], { encoding: 'utf8', timeout: 15000 });
  const r4Imports = undefOut
    .split('\n')
    .map(l => l.trim().split(/\s+/).pop() || '')
    .map(s => s.replace(/^_/, ''))
    .filter(s => s.startsWith('r4_') || s.startsWith('runelle_'));
  for (const sym of r4Imports) {
    assert.ok(ALLOWED_R4_IMPORTS.has(sym), `disallowed runtime import from runtime-stage4(-portable).o: ${sym}`);
  }
}

function compileRuntimesNative(target, workDir) {
  const rtPortCopy = path.join(workDir, 'runtime-stage4-portable.c');
  const rtSys64Copy = path.join(workDir, 'runtime-stage4-sys64.c');
  fs.copyFileSync(RT_PORTABLE_C, rtPortCopy);
  fs.copyFileSync(RT_SYS64_C, rtSys64Copy);

  if (target === 'win64-coff') {
    let res = spawnSync('cl.exe', [
      '/nologo', '/std:c11', '/W3', '/O2', '/c', 'runtime-stage4-portable.c', '/Foruntime-stage4-portable.obj',
    ], { cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    if (res.error || res.status !== 0) {
      throw new Error(`MSVC portable runtime compile failed: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
    }
    res = spawnSync('cl.exe', [
      '/nologo', '/std:c11', '/W4', '/WX', '/O2', '/c', 'runtime-stage4-sys64.c', '/Foruntime-stage4-sys64.obj',
    ], { cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    if (res.error || res.status !== 0) {
      throw new Error(`MSVC sys64 runtime compile failed: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
    }
    return {
      rtPortObj: path.join(workDir, 'runtime-stage4-portable.obj'),
      rtSys64Obj: path.join(workDir, 'runtime-stage4-sys64.obj'),
      compiler: 'cl.exe',
      extraCompilersChecked: [],
    };
  }

  const cc = target === 'arm64-macho' ? 'clang' : 'cc';
  const rtPortObj = path.join(workDir, 'runtime-stage4-portable.o');
  const rtSys64Obj = path.join(workDir, 'runtime-stage4-sys64.o');
  for (const [src, obj, strict] of [[rtPortCopy, rtPortObj, false], [rtSys64Copy, rtSys64Obj, true]]) {
    const flags = strict
      ? ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wshadow', '-Wconversion', '-Wsign-conversion', '-Wstrict-prototypes', '-Wpedantic']
      : ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror'];
    const res = spawnSync(cc, [...flags, '-c', src, '-o', obj], {
      cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000,
    });
    if (res.error || res.status !== 0) {
      throw new Error(`${cc} compile failed for ${path.basename(src)}: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
    }
  }
  verifySys64RuntimeSymbols(rtSys64Obj);

  const extraCompilersChecked = [];
  if (target === 'linux-x64' || target === 'arm64-elf') {
    for (const altCc of ['gcc', 'clang']) {
      if (!hasCommand(altCc)) continue;
      const altObj = path.join(workDir, `runtime-stage4-sys64.${altCc}.o`);
      const res = spawnSync(altCc, [
        '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wshadow',
        '-Wconversion', '-Wsign-conversion', '-Wstrict-prototypes', '-Wpedantic',
        '-c', rtSys64Copy, '-o', altObj,
      ], { cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000 });
      if (res.error || res.status !== 0) {
        throw new Error(`${altCc} strict C11 compile failed for runtime-stage4-sys64.c: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
      }
      verifySys64RuntimeSymbols(altObj);
      extraCompilersChecked.push(altCc);
    }
  }

  return { rtPortObj, rtSys64Obj, compiler: cc, extraCompilersChecked };
}

function assertLinuxElfHygiene(exePath, exeBase) {
  if (!hasCommand('readelf')) return;
  const ph = execFileSync('readelf', ['-W', '-l', exePath], { encoding: 'utf8', timeout: 15000 });
  assert.match(ph, /GNU_STACK\s+\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+RW\s/, `${exeBase}: GNU_STACK must be RW`);
  const dyn = execFileSync('readelf', ['-d', exePath], { encoding: 'utf8', timeout: 15000 });
  const needed = [...dyn.matchAll(/\(NEEDED\)\s+Shared library:\s+\[([^\]]+)\]/g)].map(m => m[1]);
  assert.deepEqual(needed, ['libc.so.6'], `${exeBase}: expected NEEDED [libc.so.6] only, got ${JSON.stringify(needed)}`);
}

function linkNative(target, workDir, runtime, objPath, exeBase) {
  if (target === 'win64-coff') {
    const exeName = `${exeBase}.exe`;
    const res = spawnSync('cl.exe', [
      '/nologo', `/Fe${exeName}`, runtime.rtPortObj, runtime.rtSys64Obj, objPath,
      'ws2_32.lib', '/link', '/INCREMENTAL:NO',
    ], { cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    if (res.error || res.status !== 0) {
      throw new Error(`MSVC link failed for ${objPath}: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
    }
    return path.join(workDir, exeName);
  }

  if (target === 'arm64-macho') {
    const exePath = path.join(workDir, exeBase);
    const res = spawnSync('clang', [runtime.rtPortObj, runtime.rtSys64Obj, objPath, '-o', exePath], {
      cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000,
    });
    if (res.error || res.status !== 0) {
      throw new Error(`Apple clang link failed for ${objPath}: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
    }
    return exePath;
  }

  const exePath = path.join(workDir, exeBase);
  const res = spawnSync('cc', [runtime.rtPortObj, runtime.rtSys64Obj, objPath, '-Wl,-z,noexecstack', '-o', exePath], {
    cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000,
  });
  if (res.error || res.status !== 0) {
    throw new Error(`cc link failed for ${objPath}: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
  }
  if (target === 'linux-x64') {
    assertLinuxElfHygiene(exePath, exeBase);
  } else if (hasCommand('readelf')) {
    const ph = execFileSync('readelf', ['-W', '-l', exePath], { encoding: 'utf8', timeout: 15000 });
    assert.match(ph, /GNU_STACK\s+\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+RW\s/, `${exeBase}: GNU_STACK must be RW`);
  }
  return exePath;
}

function runWorkloadsNative(target, workDir, objEntries) {
  const runtime = compileRuntimesNative(target, workDir);
  const results = [];
  let fwhtSummary = null;

  for (const entry of objEntries) {
    const spec = entry.spec;
    const exePath = linkNative(target, workDir, runtime, entry.objPath, spec.id);
    const runDir = path.join(workDir, `run-${spec.id}`);
    fs.mkdirSync(runDir, { recursive: true });
    const env = { ...process.env, LC_ALL: 'C' };
    const r = runBounded(exePath, [], { cwd: runDir, env });
    assert.equal(
      r.status, spec.wantExit,
      `${spec.id}: exit=${r.status}, want ${spec.wantExit}; stdout=${r.stdout.toString()} stderr=${r.stderr.toString()}`
    );

    if (spec.mode === 'functional') {
      const stdout = r.stdout.toString('utf8').replace(/\r\n/g, '\n');
      const lines = stdout.trim().split('\n');
      const kv = {};
      for (const line of lines) {
        const eq = line.indexOf('=');
        if (eq > 0) kv[line.slice(0, eq)] = line.slice(eq + 1);
      }
      assert.equal(kv.HEX, '01234567cafebabe', `unexpected HEX: ${stdout}`);
      assert.equal(lines[lines.length - 1], 'SYS64_OK', `missing SYS64_OK: ${stdout}`);

      const norm0 = bitsToF32(Number(kv.FWHT_NORM0));
      const norm1 = bitsToF32(Number(kv.FWHT_NORM1));
      const mid0 = bitsToF32(Number(kv.FWHT_MID0));
      assert.ok(Math.abs(norm1 - norm0) < 1e-4, `FWHT256 norm not preserved: norm0=${norm0} norm1=${norm1}`);
      assert.ok(Math.abs(mid0) > 1e-4, `FWHT256 mid0 unexpectedly zero: ${mid0}`);
      fwhtSummary = { norm0, norm1, mid0 };
    }

    results.push({ id: spec.id, status: 'PASS', exitCode: r.status });
  }

  return {
    compiler: runtime.compiler,
    extraCompilersChecked: runtime.extraCompilersChecked,
    fwhtSummary,
    workloads: results,
  };
}

function runEmitBundle(emitDir, requestedTarget) {
  const targets = requestedTarget ? [requestedTarget] : VALID_TARGETS.slice();
  const workloads = buildSys64Workloads();
  fs.mkdirSync(emitDir, { recursive: true });
  fs.copyFileSync(RT_PORTABLE_C, path.join(emitDir, 'runtime-stage4-portable.c'));
  fs.copyFileSync(RT_SYS64_C, path.join(emitDir, 'runtime-stage4-sys64.c'));
  fs.copyFileSync(path.join(STDLIB_S4_DIR, 'sys64.runelle'), path.join(emitDir, 'sys64.runelle'));

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'r4-sys64-emit-'));
  try {
    const manifest = {
      schema: 'runelle.stage4.sys64.bundle.v1',
      createdAt: new Date().toISOString(),
      runtimePortableSha256: sha256(fs.readFileSync(RT_PORTABLE_C)),
      runtimeSys64Sha256: sha256(fs.readFileSync(RT_SYS64_C)),
      stdlibSys64Sha256: sha256(fs.readFileSync(path.join(STDLIB_S4_DIR, 'sys64.runelle'))),
      expectedExports: EXPECTED_EXPORTS,
      targets: {},
    };

    const cacheDir = path.join(tmp, 'compilers');
    fs.mkdirSync(cacheDir, { recursive: true });
    const compilers = bootstrapStage4Compilers(cacheDir, targets);

    for (const target of targets) {
      const comp = {
        exe: compilers[target],
        args: target === 'arm64-macho' ? ['--format', 'macho'] : target === 'arm64-elf' ? ['--format', 'elf'] : [],
      };
      const tDir = path.join(emitDir, target);
      fs.mkdirSync(tDir, { recursive: true });
      const ext = objectExtFor(target);
      const items = [];
      for (const spec of workloads) {
        const src = combineWorkloadSource(spec);
        const r = runBounded(comp.exe, comp.args, { input: src });
        assert.equal(r.status, 0, `${target}/${spec.id}: compile failed (${r.status}): ${r.stderr.toString()}`);
        const objName = `${spec.id}${ext}`;
        const objPath = path.join(tDir, objName);
        fs.writeFileSync(objPath, r.stdout);
        validateObject(target, r.stdout, `${target}/${spec.id}`, objPath);
        items.push({ id: spec.id, file: objName, bytes: r.stdout.length, sha256: sha256(r.stdout) });
      }
      manifest.targets[target] = items;
    }

    const mPath = path.join(emitDir, 'manifest.json');
    fs.writeFileSync(mPath, JSON.stringify(manifest, null, 2) + '\n');
    return { mode: 'emit-bundle', emitDir, targets, workloadCount: workloads.length, manifestPath: mPath };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function runVerifyBundle(bundleDir, target, compileOnly) {
  const mPath = path.join(bundleDir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(mPath, 'utf8'));
  assert.equal(manifest.schema, 'runelle.stage4.sys64.bundle.v1', 'unexpected bundle schema');
  assert.ok(manifest.targets && manifest.targets[target], `bundle missing target ${target}`);
  assert.equal(sha256(fs.readFileSync(path.join(bundleDir, 'runtime-stage4-portable.c'))), manifest.runtimePortableSha256);
  assert.equal(sha256(fs.readFileSync(path.join(bundleDir, 'runtime-stage4-sys64.c'))), manifest.runtimeSys64Sha256);
  assert.equal(sha256(fs.readFileSync(path.join(bundleDir, 'sys64.runelle'))), manifest.stdlibSys64Sha256);

  const byId = new Map(buildSys64Workloads().map(w => [w.id, w]));
  const objEntries = [];
  for (const item of manifest.targets[target]) {
    const objPath = path.join(bundleDir, target, item.file);
    const buf = fs.readFileSync(objPath);
    assert.equal(sha256(buf), item.sha256, `${target}/${item.file}: sha256 mismatch`);
    validateObject(target, buf, `${target}/${item.id}`, objPath);
    const spec = byId.get(item.id);
    assert.ok(spec, `unknown workload id in manifest: ${item.id}`);
    objEntries.push({ spec, objPath });
  }

  if (compileOnly) {
    return { mode: 'verify-bundle-compile-only', target, checked: objEntries.length };
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `r4-sys64-verify-${target}-`));
  try {
    const runRes = runWorkloadsNative(target, tmp, objEntries);
    return { mode: 'verify-bundle', target, ...runRes };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function runDirectTarget(target, compileOnly) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `r4-sys64-${target}-`));
  try {
    const comp = compilerForTarget(target, tmp);
    const workloads = buildSys64Workloads();
    const ext = objectExtFor(target);
    const objDir = path.join(tmp, 'objs');
    fs.mkdirSync(objDir, { recursive: true });
    const objEntries = [];
    for (const spec of workloads) {
      const src = combineWorkloadSource(spec);
      const r = runBounded(comp.exe, comp.args, { input: src });
      assert.equal(r.status, 0, `${target}/${spec.id}: compile failed (${r.status}): ${r.stderr.toString()}`);
      const objPath = path.join(objDir, `${spec.id}${ext}`);
      fs.writeFileSync(objPath, r.stdout);
      validateObject(target, r.stdout, `${target}/${spec.id}`, objPath);
      objEntries.push({ spec, objPath });
    }
    if (compileOnly) {
      return { mode: 'compile-only', target, checked: objEntries.length, workloads: workloads.map(w => ({ id: w.id, status: 'COMPILED' })) };
    }
    const runRes = runWorkloadsNative(target, tmp, objEntries);
    return { mode: 'native', target, ...runRes };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  let report;
  if (opts.emitBundle) {
    report = runEmitBundle(opts.emitBundle, opts.target);
  } else if (opts.verifyBundle) {
    report = runVerifyBundle(opts.verifyBundle, opts.target, opts.compileOnly);
  } else {
    report = runDirectTarget(opts.target, opts.compileOnly);
  }
  if (opts.outPath) {
    fs.mkdirSync(path.dirname(opts.outPath), { recursive: true });
    fs.writeFileSync(opts.outPath, JSON.stringify(report, null, 2) + '\n');
  }
  if (opts.jsonOnly) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const count = report.workloads ? report.workloads.length : (report.checked ?? report.workloadCount);
    const extra = report.extraCompilersChecked ? ` strictCc=${report.extraCompilersChecked.join(',')}` : '';
    console.log(`STAGE4-SYS64-CROSS-VERIFY PASS: mode=${report.mode} target=${report.target || 'all'} count=${count}${extra}`);
  }
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error('STAGE4-SYS64-CROSS-VERIFY FAIL:', err && err.stack ? err.stack : String(err));
    process.exitCode = 1;
  }
}

module.exports = {
  EXPECTED_EXPORTS,
  ALLOWED_R4_IMPORTS,
  buildSys64Workloads,
  runEmitBundle,
  runVerifyBundle,
  runDirectTarget,
};
