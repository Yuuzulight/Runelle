'use strict';

// Direct x86-64 AVX2 machine-code emitters for Runelle checked SIMD kernels.
// SysV AMD64 ABI return convention (matches module-bytes/linux-x64.js):
//   rax = sign-extended i32/index result, or positive fault code:
//         FAULT_OVERFLOW = 2147483648 (0x80000000)
//         FAULT_LIMIT    = 2147483650 (0x80000002)
//         FAULT_BOUNDS   = 2147483651 (0x80000003)
//   rdx = remaining fuel (uint64_t)
//
// Zero relocations, zero .rodata, zero external compiler/LLVM/GCC codegen.
// All 4 kernels are pure leaf functions that execute vzeroupper before
// returning from any path that touched 256-bit YMM registers.

const { AsmX64Avx2 } = require('./asm-x64-avx2');

const FAULT_OVERFLOW = 0x80000000; // 2147483648
const FAULT_LIMIT    = 0x80000002; // 2147483650
const FAULT_BOUNDS   = 0x80000003; // 2147483651
const INT32_MAX      = 0x7fffffff; // 2147483647

// 1. checked_add_i32_avx2(int32_t *out, const int32_t *a, const int32_t *b, uint64_t n, uint64_t fuel)
//    rdi = out, rsi = a, rdx = b, rcx = n, r8 = fuel
//    Returns { value: 0 | fault, fuel: remaining }
function emitCheckedAddI32Avx2(asm) {
  const L = name => `add_${name}`;
  const start = asm.offset;

  asm.test_r64_r64('rcx', 'rcx');
  asm.jcc('z', L('done_zero'));

  // Null pointer guard when n > 0
  asm.test_r64_r64('rdi', 'rdi');
  asm.jcc('z', L('bounds'));
  asm.test_r64_r64('rsi', 'rsi');
  asm.jcc('z', L('bounds'));
  asm.test_r64_r64('rdx', 'rdx');
  asm.jcc('z', L('bounds'));

  asm.xor_r64_r64('r9', 'r9');     // byte offset = i * 4
  asm.mov_r64_r64('r10', 'rcx');   // remaining element count

  // Enter AVX2 loop only when remaining >= 8 && fuel >= 8
  asm.cmp_r64_imm('r10', 8);
  asm.jcc('b', L('scalar_loop'));
  asm.cmp_r64_imm('r8', 8);
  asm.jcc('b', L('scalar_loop'));

  asm.label(L('simd_loop'));
  asm.vmovdqu_ymm_mem('ymm0', 'rsi', 'r9', 1, 0);   // a[i..i+7]
  asm.vmovdqu_ymm_mem('ymm1', 'rdx', 'r9', 1, 0);   // b[i..i+7]
  asm.vpaddd_ymm('ymm2', 'ymm0', 'ymm1');           // sum = a + b (wrapping i32)
  // Exact signed overflow predicate: ((a ^ sum) & (b ^ sum)) < 0
  asm.vpxor_ymm('ymm3', 'ymm0', 'ymm2');
  asm.vpxor_ymm('ymm4', 'ymm1', 'ymm2');
  asm.vpand_ymm('ymm3', 'ymm3', 'ymm4');
  asm.vpmovmskb_r32_ymm('eax', 'ymm3');
  asm.test_r32_imm32('eax', 0x88888888);            // sign bit of each 32-bit lane
  asm.jcc('nz', L('vzero_scalar'));                 // scan failing chunk left-to-right

  asm.vmovdqu_mem_ymm('rdi', 'r9', 1, 0, 'ymm2');
  asm.add_r64_imm('r9', 32);
  asm.sub_r64_imm('r10', 8);
  asm.sub_r64_imm('r8', 8);

  asm.cmp_r64_imm('r10', 8);
  asm.jcc('b', L('vzero_scalar'));
  asm.cmp_r64_imm('r8', 8);
  asm.jcc('ae', L('simd_loop'));

  asm.label(L('vzero_scalar'));
  asm.vzeroupper();

  // Exact sequential left-to-right scalar tail / overflow locator
  asm.label(L('scalar_loop'));
  asm.test_r64_r64('r10', 'r10');
  asm.jcc('z', L('done_zero'));
  asm.test_r64_r64('r8', 'r8');
  asm.jcc('z', L('limit'));
  asm.dec_r64('r8');
  asm.mov_r32_mem('eax', 'rsi', 'r9', 1, 0);
  asm.mov_r32_mem('r11d', 'rdx', 'r9', 1, 0);
  asm.add_r32_r32('eax', 'r11d');
  asm.jcc('o', L('overflow'));
  asm.mov_mem_r32('rdi', 'r9', 1, 0, 'eax');
  asm.add_r64_imm('r9', 4);
  asm.dec_r64('r10');
  asm.jmp(L('scalar_loop'));

  asm.label(L('done_zero'));
  asm.xor_r32_r32('eax', 'eax');
  asm.mov_r64_r64('rdx', 'r8');
  asm.ret();

  asm.label(L('overflow'));
  asm.mov_r32_imm32('eax', FAULT_OVERFLOW);
  asm.mov_r64_r64('rdx', 'r8');
  asm.ret();

  asm.label(L('limit'));
  asm.mov_r32_imm32('eax', FAULT_LIMIT);
  asm.xor_r32_r32('edx', 'edx');
  asm.ret();

  asm.label(L('bounds'));
  asm.mov_r32_imm32('eax', FAULT_BOUNDS);
  asm.mov_r64_r64('rdx', 'r8');
  asm.ret();

  return { name: 'checked_add_i32_avx2', offset: start, size: asm.offset - start };
}

// 2. checked_sum_i32_avx2(const int32_t *a, uint64_t n, uint64_t fuel)
//    rdi = a, rsi = n, rdx = fuel  (all preserved for exact scalar fallback)
//    Provably sound guard:
//      Track maxAbs = max(|a[i]|) as unsigned 32-bit (0..0x80000000, exact
//      even for INT_MIN).
//      - If maxAbs == 0: every element is 0, return { 0, fuel - n }.
//      - Else if maxAbs <= INT32_MAX && n <= INT32_MAX && maxAbs * n <= INT32_MAX:
//          sum(|a[i]|) <= n * maxAbs <= INT32_MAX, so every left-to-right
//          prefix sum satisfies |prefix| <= INT32_MAX and NO intermediate
//          signed i32 overflow can ever occur regardless of order (including
//          INT_MIN and canceling sequences like [INT_MAX, 1, -1]).
//      - Otherwise fall back to exact sequential left-to-right checked i32 sum.
function emitCheckedSumI32Avx2(asm) {
  const L = name => `sum_${name}`;
  const start = asm.offset;

  asm.test_r64_r64('rsi', 'rsi');
  asm.jcc('z', L('done_zero'));

  asm.test_r64_r64('rdi', 'rdi');
  asm.jcc('z', L('bounds'));

  // Fall directly to exact scalar loop when fuel < n or n < 8
  asm.cmp_r64_r64('rdx', 'rsi');
  asm.jcc('b', L('scalar_entry'));
  asm.cmp_r64_imm('rsi', 8);
  asm.jcc('b', L('scalar_entry'));

  // Fast AVX2 path: widen signed i32 -> i64 via vpmovsxdq + vpaddq,
  // and simultaneously track exact u32 max(|a[i]|) via vpabsd + vpmaxud.
  asm.mov_r64_r64('r8', 'rdi');      // cursor ptr
  asm.mov_r64_r64('r9', 'rsi');
  asm.and_r64_imm('r9', -8);         // n & ~7
  asm.lea_r64_mem('r9', 'rdi', 'r9', 4, 0); // end ptr

  asm.vpxor_ymm('ymm0', 'ymm0', 'ymm0'); // sum_lo (4x i64)
  asm.vpxor_ymm('ymm1', 'ymm1', 'ymm1'); // sum_hi (4x i64)
  asm.vpxor_ymm('ymm2', 'ymm2', 'ymm2'); // max_abs (8x u32)

  asm.label(L('simd_loop'));
  asm.vmovdqu_ymm_mem('ymm4', 'r8', null, 1, 0);
  asm.vextracti128_xmm_ymm('xmm5', 'ymm4', 1);
  asm.vpmovsxdq_ymm_xmm('ymm6', 'xmm4');
  asm.vpmovsxdq_ymm_xmm('ymm7', 'xmm5');
  asm.vpaddq_ymm('ymm0', 'ymm0', 'ymm6');
  asm.vpaddq_ymm('ymm1', 'ymm1', 'ymm7');

  asm.vpabsd_ymm('ymm4', 'ymm4');
  asm.vpmaxud_ymm('ymm2', 'ymm2', 'ymm4');

  asm.add_r64_imm('r8', 32);
  asm.cmp_r64_r64('r8', 'r9');
  asm.jcc('b', L('simd_loop'));

  // Horizontal reduction of signed i64 sum -> rax
  asm.vpaddq_ymm('ymm0', 'ymm0', 'ymm1');
  asm.vextracti128_xmm_ymm('xmm4', 'ymm0', 1);
  asm.vpaddq_xmm('xmm0', 'xmm0', 'xmm4');
  asm.vpsrldq_xmm_imm('xmm4', 'xmm0', 8);
  asm.vpaddq_xmm('xmm0', 'xmm0', 'xmm4');
  asm.vmovq_r64_xmm('rax', 'xmm0');

  // Horizontal unsigned max reduction of ymm2 -> ecx (zero-extended in rcx)
  asm.vextracti128_xmm_ymm('xmm4', 'ymm2', 1);
  asm.vpmaxud_xmm('xmm2', 'xmm2', 'xmm4');
  asm.vpsrldq_xmm_imm('xmm4', 'xmm2', 8);
  asm.vpmaxud_xmm('xmm2', 'xmm2', 'xmm4');
  asm.vpsrldq_xmm_imm('xmm4', 'xmm2', 4);
  asm.vpmaxud_xmm('xmm2', 'xmm2', 'xmm4');
  asm.vmovd_r32_xmm('ecx', 'xmm2');

  // Fold scalar tail (0..7 elements) into exact i64 sum and u64 maxAbs
  asm.mov_r64_r64('r9', 'rsi');
  asm.and_r64_imm('r9', 7);
  asm.jcc('z', L('check_guard'));

  asm.label(L('tail_loop'));
  asm.movsxd_r64_mem32('r10', 'r8', null, 1, 0);
  asm.add_r64_r64('rax', 'r10');
  asm.mov_r64_r64('r11', 'r10');
  asm.sar_r64_imm('r11', 63);
  asm.xor_r64_r64('r10', 'r11');
  asm.sub_r64_r64('r10', 'r11');
  asm.cmp_r64_r64('r10', 'rcx');
  asm.cmova_r64_r64('rcx', 'r10');
  asm.add_r64_imm('r8', 4);
  asm.dec_r64('r9');
  asm.jcc('nz', L('tail_loop'));

  // Provably sound guard: maxAbs == 0 || (maxAbs <= INT32_MAX && n <= INT32_MAX && maxAbs * n <= INT32_MAX)
  asm.label(L('check_guard'));
  asm.test_r64_r64('rcx', 'rcx');
  asm.jcc('z', L('safe_zero'));
  asm.cmp_r64_imm('rcx', INT32_MAX);
  asm.jcc('a', L('vzero_fallback'));
  asm.cmp_r64_imm('rsi', INT32_MAX);
  asm.jcc('a', L('vzero_fallback'));
  // Both rcx and rsi are in [1, 2^31 - 1], so rcx * rsi <= (2^31 - 1)^2 < 2^62 < 2^64.
  asm.imul_r64_r64('rcx', 'rsi');
  asm.cmp_r64_imm('rcx', INT32_MAX);
  asm.jcc('a', L('vzero_fallback'));

  asm.movsxd_r64_r32('rax', 'eax');
  asm.sub_r64_r64('rdx', 'rsi');
  asm.vzeroupper();
  asm.ret();

  asm.label(L('safe_zero'));
  asm.xor_r32_r32('eax', 'eax');
  asm.sub_r64_r64('rdx', 'rsi');
  asm.vzeroupper();
  asm.ret();

  asm.label(L('vzero_fallback'));
  asm.vzeroupper();

  // Exact sequential left-to-right checked i32 sum (uses untouched rdi=a, rsi=n, rdx=fuel)
  asm.label(L('scalar_entry'));
  asm.xor_r32_r32('eax', 'eax');
  asm.xor_r64_r64('r8', 'r8');

  asm.label(L('scalar_loop'));
  asm.cmp_r64_r64('r8', 'rsi');
  asm.jcc('e', L('scalar_done'));
  asm.test_r64_r64('rdx', 'rdx');
  asm.jcc('z', L('limit'));
  asm.dec_r64('rdx');
  asm.mov_r32_mem('r10d', 'rdi', 'r8', 4, 0);
  asm.add_r32_r32('eax', 'r10d');
  asm.jcc('o', L('overflow'));
  asm.inc_r64('r8');
  asm.jmp(L('scalar_loop'));

  asm.label(L('scalar_done'));
  asm.movsxd_r64_r32('rax', 'eax');
  asm.ret();

  asm.label(L('done_zero'));
  asm.xor_r32_r32('eax', 'eax');
  asm.ret();

  asm.label(L('overflow'));
  asm.mov_r32_imm32('eax', FAULT_OVERFLOW);
  asm.ret();

  asm.label(L('limit'));
  asm.mov_r32_imm32('eax', FAULT_LIMIT);
  asm.xor_r32_r32('edx', 'edx');
  asm.ret();

  asm.label(L('bounds'));
  asm.mov_r32_imm32('eax', FAULT_BOUNDS);
  asm.ret();

  return { name: 'checked_sum_i32_avx2', offset: start, size: asm.offset - start };
}

// 3. checked_dot_i32_avx2(const int32_t *a, const int32_t *b, uint64_t n, uint64_t fuel)
//    rdi = a, rsi = b, rdx = n, rcx = fuel  (all preserved for exact scalar fallback)
//    Provably sound guard:
//      Track maxA = max(|a[i]|) and maxB = max(|b[i]|) as unsigned 32-bit values
//      (0..0x80000000, exact even for INT_MIN). Let p = maxA * maxB in u64 (max 2^62).
//      - If p == 0: every product is 0, so dot == 0 with zero overflow risk.
//      - Else if p <= INT32_MAX && n <= INT32_MAX && p * n <= INT32_MAX:
//          Every product |a[i]*b[i]| <= p <= INT32_MAX, and every prefix sum
//          |prefix| <= n * p <= INT32_MAX, so NO multiply or add overflow can
//          ever occur, and the widened i64 SIMD dot equals the exact sequential
//          checked i32 dot product.
//      - Otherwise fall back to exact sequential left-to-right checked mul/add.
function emitCheckedDotI32Avx2(asm) {
  const L = name => `dot_${name}`;
  const start = asm.offset;

  asm.test_r64_r64('rdx', 'rdx');
  asm.jcc('z', L('done_zero'));

  asm.test_r64_r64('rdi', 'rdi');
  asm.jcc('z', L('bounds'));
  asm.test_r64_r64('rsi', 'rsi');
  asm.jcc('z', L('bounds'));

  asm.cmp_r64_r64('rcx', 'rdx');
  asm.jcc('b', L('scalar_entry'));
  asm.cmp_r64_imm('rdx', 8);
  asm.jcc('b', L('scalar_entry'));

  asm.xor_r64_r64('r8', 'r8');      // byte offset
  asm.mov_r64_r64('r9', 'rdx');
  asm.and_r64_imm('r9', -8);        // n & ~7
  asm.shl_r64_imm('r9', 2);         // end byte offset = (n & ~7) * 4

  asm.vpxor_ymm('ymm0', 'ymm0', 'ymm0'); // sum_even (4x i64)
  asm.vpxor_ymm('ymm1', 'ymm1', 'ymm1'); // sum_odd  (4x i64)
  asm.vpxor_ymm('ymm2', 'ymm2', 'ymm2'); // max_abs_a (8x u32)
  asm.vpxor_ymm('ymm3', 'ymm3', 'ymm3'); // max_abs_b (8x u32)

  asm.label(L('simd_loop'));
  asm.vmovdqu_ymm_mem('ymm4', 'rdi', 'r8', 1, 0);
  asm.vmovdqu_ymm_mem('ymm5', 'rsi', 'r8', 1, 0);

  // Track exact unsigned max(|a|), max(|b|) including INT_MIN -> 0x80000000
  asm.vpabsd_ymm('ymm6', 'ymm4');
  asm.vpabsd_ymm('ymm7', 'ymm5');
  asm.vpmaxud_ymm('ymm2', 'ymm2', 'ymm6');
  asm.vpmaxud_ymm('ymm3', 'ymm3', 'ymm7');

  // Even lanes (0, 2, 4, 6): vpmuldq ignores upper 32 bits of each qword
  asm.vpmuldq_ymm('ymm6', 'ymm4', 'ymm5');
  asm.vpaddq_ymm('ymm0', 'ymm0', 'ymm6');

  // Odd lanes (1, 3, 5, 7)
  asm.vpsrlq_ymm_imm('ymm4', 'ymm4', 32);
  asm.vpsrlq_ymm_imm('ymm5', 'ymm5', 32);
  asm.vpmuldq_ymm('ymm7', 'ymm4', 'ymm5');
  asm.vpaddq_ymm('ymm1', 'ymm1', 'ymm7');

  asm.add_r64_imm('r8', 32);
  asm.cmp_r64_r64('r8', 'r9');
  asm.jcc('b', L('simd_loop'));

  // Horizontal reduction of sum_even + sum_odd -> rax
  asm.vpaddq_ymm('ymm0', 'ymm0', 'ymm1');
  asm.vextracti128_xmm_ymm('xmm4', 'ymm0', 1);
  asm.vpaddq_xmm('xmm0', 'xmm0', 'xmm4');
  asm.vpsrldq_xmm_imm('xmm4', 'xmm0', 8);
  asm.vpaddq_xmm('xmm0', 'xmm0', 'xmm4');
  asm.vmovq_r64_xmm('rax', 'xmm0');

  // Horizontal unsigned max reduction of ymm2 -> r10d (zero-extended in r10)
  asm.vextracti128_xmm_ymm('xmm4', 'ymm2', 1);
  asm.vpmaxud_xmm('xmm2', 'xmm2', 'xmm4');
  asm.vpsrldq_xmm_imm('xmm4', 'xmm2', 8);
  asm.vpmaxud_xmm('xmm2', 'xmm2', 'xmm4');
  asm.vpsrldq_xmm_imm('xmm4', 'xmm2', 4);
  asm.vpmaxud_xmm('xmm2', 'xmm2', 'xmm4');
  asm.vmovd_r32_xmm('r10d', 'xmm2');

  // Horizontal unsigned max reduction of ymm3 -> r11d (zero-extended in r11)
  asm.vextracti128_xmm_ymm('xmm4', 'ymm3', 1);
  asm.vpmaxud_xmm('xmm3', 'xmm3', 'xmm4');
  asm.vpsrldq_xmm_imm('xmm4', 'xmm3', 8);
  asm.vpmaxud_xmm('xmm3', 'xmm3', 'xmm4');
  asm.vpsrldq_xmm_imm('xmm4', 'xmm3', 4);
  asm.vpmaxud_xmm('xmm3', 'xmm3', 'xmm4');
  asm.vmovd_r32_xmm('r11d', 'xmm3');

  // Fold scalar tail (0..7 elements) into rax (sum), r10 (maxAbsA), r11 (maxAbsB)
  asm.mov_r64_r64('r9', 'rdx');
  asm.and_r64_imm('r9', 7);
  asm.jcc('z', L('check_guard'));

  asm.push_r64('rbx');
  asm.push_r64('r12');
  asm.push_r64('rdx');
  asm.push_r64('rcx');

  asm.label(L('tail_loop'));
  asm.movsxd_r64_mem32('rcx', 'rdi', 'r8', 1, 0);
  asm.movsxd_r64_mem32('rdx', 'rsi', 'r8', 1, 0);
  asm.mov_r64_r64('rbx', 'rcx');
  asm.imul_r64_r64('rbx', 'rdx');
  asm.add_r64_r64('rax', 'rbx');

  // rcx = |rcx|
  asm.mov_r64_r64('r12', 'rcx');
  asm.sar_r64_imm('r12', 63);
  asm.xor_r64_r64('rcx', 'r12');
  asm.sub_r64_r64('rcx', 'r12');
  asm.cmp_r64_r64('rcx', 'r10');
  asm.cmova_r64_r64('r10', 'rcx');

  // rdx = |rdx|
  asm.mov_r64_r64('r12', 'rdx');
  asm.sar_r64_imm('r12', 63);
  asm.xor_r64_r64('rdx', 'r12');
  asm.sub_r64_r64('rdx', 'r12');
  asm.cmp_r64_r64('rdx', 'r11');
  asm.cmova_r64_r64('r11', 'rdx');

  asm.add_r64_imm('r8', 4);
  asm.dec_r64('r9');
  asm.jcc('nz', L('tail_loop'));

  asm.pop_r64('rcx');
  asm.pop_r64('rdx');
  asm.pop_r64('r12');
  asm.pop_r64('rbx');

  // Provably sound overflow guard:
  //   r8 = maxAbsA * maxAbsB (u64, max 2^62, exact)
  asm.label(L('check_guard'));
  asm.mov_r64_r64('r8', 'r10');
  asm.imul_r64_r64('r8', 'r11');
  asm.test_r64_r64('r8', 'r8');
  asm.jcc('z', L('safe_zero'));
  asm.cmp_r64_imm('r8', INT32_MAX);
  asm.jcc('a', L('vzero_fallback'));
  asm.cmp_r64_imm('rdx', INT32_MAX);
  asm.jcc('a', L('vzero_fallback'));
  // Both r8 and rdx are in [1, 2^31 - 1], so r8 * rdx <= (2^31 - 1)^2 < 2^62 < 2^64.
  asm.imul_r64_r64('r8', 'rdx');
  asm.cmp_r64_imm('r8', INT32_MAX);
  asm.jcc('a', L('vzero_fallback'));

  asm.movsxd_r64_r32('rax', 'eax');
  asm.sub_r64_r64('rcx', 'rdx');
  asm.mov_r64_r64('rdx', 'rcx');
  asm.vzeroupper();
  asm.ret();

  asm.label(L('safe_zero'));
  asm.xor_r32_r32('eax', 'eax');
  asm.sub_r64_r64('rcx', 'rdx');
  asm.mov_r64_r64('rdx', 'rcx');
  asm.vzeroupper();
  asm.ret();

  asm.label(L('vzero_fallback'));
  asm.vzeroupper();

  // Exact sequential left-to-right checked mul + add (untouched rdi=a, rsi=b, rdx=n, rcx=fuel)
  asm.label(L('scalar_entry'));
  asm.xor_r32_r32('eax', 'eax');
  asm.xor_r64_r64('r8', 'r8');

  asm.label(L('scalar_loop'));
  asm.cmp_r64_r64('r8', 'rdx');
  asm.jcc('e', L('scalar_done'));
  asm.test_r64_r64('rcx', 'rcx');
  asm.jcc('z', L('limit'));
  asm.dec_r64('rcx');
  asm.mov_r32_mem('r9d', 'rdi', 'r8', 4, 0);
  asm.mov_r32_mem('r10d', 'rsi', 'r8', 4, 0);
  asm.imul_r32_r32('r9d', 'r10d');
  asm.jcc('o', L('overflow'));
  asm.add_r32_r32('eax', 'r9d');
  asm.jcc('o', L('overflow'));
  asm.inc_r64('r8');
  asm.jmp(L('scalar_loop'));

  asm.label(L('scalar_done'));
  asm.movsxd_r64_r32('rax', 'eax');
  asm.mov_r64_r64('rdx', 'rcx');
  asm.ret();

  asm.label(L('done_zero'));
  asm.xor_r32_r32('eax', 'eax');
  asm.mov_r64_r64('rdx', 'rcx');
  asm.ret();

  asm.label(L('overflow'));
  asm.mov_r32_imm32('eax', FAULT_OVERFLOW);
  asm.mov_r64_r64('rdx', 'rcx');
  asm.ret();

  asm.label(L('limit'));
  asm.mov_r32_imm32('eax', FAULT_LIMIT);
  asm.xor_r32_r32('edx', 'edx');
  asm.ret();

  asm.label(L('bounds'));
  asm.mov_r32_imm32('eax', FAULT_BOUNDS);
  asm.mov_r64_r64('rdx', 'rcx');
  asm.ret();

  return { name: 'checked_dot_i32_avx2', offset: start, size: asm.offset - start };
}

// 4. bytes_scan_json_avx2(const uint8_t *buf, uint64_t n, uint64_t start, uint64_t fuel)
//    rdi = buf, rsi = n, rdx = start, rcx = fuel
//    Finds first byte b at index >= start matching stdlib/json.runelle string-stop set:
//      b == '"' (0x22) || b == '\\' (0x5c) || b < 0x20 || b >= 0x80
//    Signed byte identity: (int8_t)0x20 > (int8_t)b  <==>  b < 0x20 || b >= 0x80.
//    Returns { value: first_idx (or n if none) | fault, fuel: remaining }.
function emitBytesScanJsonAvx2(asm) {
  const L = name => `json_${name}`;
  const start = asm.offset;

  asm.cmp_r64_r64('rdx', 'rsi');
  asm.jcc('a', L('bounds'));         // start > n

  asm.test_r64_r64('rsi', 'rsi');
  asm.jcc('z', L('done_n'));

  asm.test_r64_r64('rdi', 'rdi');
  asm.jcc('z', L('bounds'));         // n > 0 && buf == NULL

  asm.mov_r64_r64('r8', 'rdx');      // current index i
  asm.mov_r64_r64('r9', 'rsi');
  asm.sub_r64_r64('r9', 'r8');       // remaining = n - i
  asm.jcc('z', L('done_n'));

  asm.cmp_r64_imm('r9', 32);
  asm.jcc('b', L('scalar_loop'));
  asm.cmp_r64_imm('rcx', 32);
  asm.jcc('b', L('scalar_loop'));

  // Broadcast comparison constants without .rodata or relocations
  asm.mov_r32_imm32('eax', 0x22);    // '"'
  asm.vmovd_xmm_r32('xmm4', 'eax');
  asm.vpbroadcastb_ymm_xmm('ymm4', 'xmm4');

  asm.mov_r32_imm32('eax', 0x5c);    // '\\'
  asm.vmovd_xmm_r32('xmm5', 'eax');
  asm.vpbroadcastb_ymm_xmm('ymm5', 'xmm5');

  asm.mov_r32_imm32('eax', 0x20);    // signed threshold: 0x20 > b <=> b < 0x20 || b >= 0x80
  asm.vmovd_xmm_r32('xmm6', 'eax');
  asm.vpbroadcastb_ymm_xmm('ymm6', 'xmm6');

  asm.label(L('simd_loop'));
  asm.vmovdqu_ymm_mem('ymm0', 'rdi', 'r8', 1, 0);
  asm.vpcmpeqb_ymm('ymm1', 'ymm0', 'ymm4');
  asm.vpcmpeqb_ymm('ymm2', 'ymm0', 'ymm5');
  asm.vpcmpgtb_ymm('ymm3', 'ymm6', 'ymm0');
  asm.vpor_ymm('ymm1', 'ymm1', 'ymm2');
  asm.vpor_ymm('ymm1', 'ymm1', 'ymm3');
  asm.vpmovmskb_r32_ymm('eax', 'ymm1');
  asm.test_r32_r32('eax', 'eax');
  asm.jcc('nz', L('found_simd'));

  asm.add_r64_imm('r8', 32);
  asm.sub_r64_imm('r9', 32);
  asm.sub_r64_imm('rcx', 32);

  asm.cmp_r64_imm('r9', 32);
  asm.jcc('b', L('vzero_scalar'));
  asm.cmp_r64_imm('rcx', 32);
  asm.jcc('ae', L('simd_loop'));

  asm.label(L('vzero_scalar'));
  asm.vzeroupper();

  asm.label(L('scalar_loop'));
  asm.test_r64_r64('r9', 'r9');
  asm.jcc('z', L('done_n'));
  asm.test_r64_r64('rcx', 'rcx');
  asm.jcc('z', L('limit'));
  asm.dec_r64('rcx');
  asm.movzx_r32_mem8('eax', 'rdi', 'r8', 1, 0);
  asm.cmp_r32_imm('eax', 0x22);
  asm.jcc('e', L('found_scalar'));
  asm.cmp_r32_imm('eax', 0x5c);
  asm.jcc('e', L('found_scalar'));
  asm.cmp_r32_imm('eax', 0x20);
  asm.jcc('b', L('found_scalar'));
  asm.cmp_r32_imm('eax', 0x80);
  asm.jcc('ae', L('found_scalar'));
  asm.inc_r64('r8');
  asm.dec_r64('r9');
  asm.jmp(L('scalar_loop'));

  asm.label(L('found_simd'));
  asm.bsf_r32_r32('eax', 'eax');     // exact first matching lane 0..31 (zero-extended)
  asm.add_r64_r64('r8', 'rax');
  asm.sub_r64_r64('rcx', 'rax');
  asm.dec_r64('rcx');                // charge the matching byte itself
  asm.mov_r64_r64('rax', 'r8');
  asm.mov_r64_r64('rdx', 'rcx');
  asm.vzeroupper();
  asm.ret();

  asm.label(L('found_scalar'));
  asm.mov_r64_r64('rax', 'r8');
  asm.mov_r64_r64('rdx', 'rcx');
  asm.ret();

  asm.label(L('done_n'));
  asm.mov_r64_r64('rax', 'rsi');
  asm.mov_r64_r64('rdx', 'rcx');
  asm.ret();

  asm.label(L('limit'));
  asm.mov_r32_imm32('eax', FAULT_LIMIT);
  asm.xor_r32_r32('edx', 'edx');
  asm.ret();

  asm.label(L('bounds'));
  asm.mov_r32_imm32('eax', FAULT_BOUNDS);
  asm.mov_r64_r64('rdx', 'rcx');
  asm.ret();

  return { name: 'bytes_scan_json_avx2', offset: start, size: asm.offset - start };
}

function buildAllKernels() {
  const asm = new AsmX64Avx2();
  const symbols = [];
  const emitters = [
    emitCheckedAddI32Avx2,
    emitCheckedSumI32Avx2,
    emitCheckedDotI32Avx2,
    emitBytesScanJsonAvx2,
  ];
  for (const emit of emitters) {
    asm.align(16);
    symbols.push(emit(asm));
  }
  const text = asm.finalize();
  return { text, symbols };
}

module.exports = {
  FAULT_OVERFLOW,
  FAULT_LIMIT,
  FAULT_BOUNDS,
  INT32_MAX,
  emitCheckedAddI32Avx2,
  emitCheckedSumI32Avx2,
  emitCheckedDotI32Avx2,
  emitBytesScanJsonAvx2,
  buildAllKernels,
};
