#if defined(_WIN32)
#ifndef _CRT_SECURE_NO_WARNINGS
#define _CRT_SECURE_NO_WARNINGS
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#if defined(_M_X64)
#include <xmmintrin.h>
#endif
#include <limits.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#else
#if defined(__APPLE__)
#define _DARWIN_C_SOURCE
#else
#define _POSIX_C_SOURCE 200809L
#define _DEFAULT_SOURCE
#endif
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>
#if defined(MAP_ANONYMOUS)
#define R4S_MAP_ANON MAP_ANONYMOUS
#else
#define R4S_MAP_ANON MAP_ANON
#endif
#endif

/* ============================================================================
 * Runelle Stage-4 64-Bit Integer, FP32/FP16/BF16, FWHT256, mmap, Positional
 * File I/O & Large Arena Runtime (Pure C11)
 *
 * Platform support:
 *   - Linux x64/ARM64 : NEEDED: [libc.so.6] only (zero libm); mmap/pread/pwrite
 *   - macOS ARM64     : libc/libSystem only (zero -lm); Apple clang -Werror clean
 *   - Windows x64     : kernel32.lib only; CreateFileW/MapViewOfFile/OVERLAPPED/
 *                       VirtualAlloc; MSVC /std:c11 /W4 /WX clean
 *
 * Interop with runtime-stage4(-portable).o strictly via public helpers:
 *   r4_len, r4_get8, r4_set8, r4_get32, r4_set32
 *
 * Generational handle layout (matching runtime-stage4.c, positive 31-bit i32):
 *   bits  0..16 (17 bits): slot in [1 .. 131071]
 *   bits 17..30 (14 bits): generation in [1 .. 16383]
 *   bit  31              : 0
 *
 * Disjoint slot partitions (disjoint from eventloop 1..36864, gui 40961..41472,
 * and durable flock 46000..46511):
 *   - i64   : slots [48001 .. 80768] (max 32768 live checked i64 values)
 *   - mmap  : slots [80769 .. 81792] (max  1024 live read-only mappings)
 *   - fd    : slots [81793 .. 82816] (max  1024 live positional file handles)
 *   - arena : slots [82817 .. 83072] (max   256 live large arenas, <= 1 GiB each)
 *
 * Element vs byte offset conventions:
 *   - r4_f32_dot, r4_f32_axpy, r4_f32_fwht256, r4_f32_softmax use f32 element
 *     offsets & counts (matching r4_get32/r4_set32; byte offset = idx * 4).
 *   - r4_f32_rmsnorm operates on element indices [0 .. n-1] of out_h, x_h, w_h.
 *   - r4_q8_0_dot, r4_q4_0_dot, r4_q4_k_dot, r4_q6_k_dot, r4_aq2_0_dot take a
 *     BYTE offset q_off into q_h and an f32 ELEMENT offset x_off into x_h.
 *   - r4_mmap_*, r4_fd_*, r4_arena_* use 64-bit byte offsets (off_lo, off_hi)
 *     and byte lengths (dst_off/src_off/len).
 *   - r4_f32_cmp_bits returns -1 (<), 0 (==), 1 (>), or -2 if either input is NaN.
 *
 * Deterministic trap codes:
 *   exit 2: invalid/0/negative/wrong-gen/wrong-kind handle, UAF, double-free,
 *           double-close, OOB index/offset/length, invalid shift/mode/size_mb,
 *           write on read-only fd handle.
 *   exit 3: signed i64 overflow, div0, rem0, INT64_MIN/-1, INT64_MIN%-1,
 *           handle-table exhaustion, or fatal OOM / OS size query failure.
 *
 * Exact 71 exported symbols:
 *   i64/u64 (19):
 *     r4_i64_new, r4_i64_from_i32, r4_i64_lo, r4_i64_hi,
 *     r4_i64_add, r4_i64_sub, r4_i64_mul, r4_i64_div, r4_i64_rem,
 *     r4_i64_cmp, r4_u64_cmp, r4_i64_and, r4_i64_or, r4_i64_xor,
 *     r4_i64_shl, r4_i64_shr, r4_i64_sar, r4_i64_to_hex, r4_i64_free
 *   wrapping u32 (5):
 *     r4_u32_add_wrap, r4_u32_sub_wrap, r4_u32_mul_wrap,
 *     r4_u32_rotl, r4_u32_rotr
 *   f32/f16/bf16/fwht256 & pure-C11 math (21):
 *     r4_f32_add_bits, r4_f32_sub_bits, r4_f32_mul_bits, r4_f32_div_bits,
 *     r4_f32_sqrt_bits, r4_f16_to_f32_bits, r4_f32_to_f16_bits,
 *     r4_bf16_to_f32_bits, r4_f32_to_bf16_bits,
 *     r4_f32_from_i32_bits, r4_f32_to_i32_bits, r4_f32_cmp_bits,
 *     r4_f32_exp_bits, r4_f32_log_bits, r4_f32_sin_bits, r4_f32_cos_bits,
 *     r4_f32_tanh_bits, r4_f32_pow_bits,
 *     r4_f32_dot, r4_f32_axpy, r4_f32_fwht256
 *   tensor & quantized hot kernels (7):
 *     r4_f32_rmsnorm, r4_f32_softmax,
 *     r4_q8_0_dot, r4_q4_0_dot, r4_q4_k_dot, r4_q6_k_dot, r4_aq2_0_dot
 *   mmap (7):
 *     r4_mmap_open_ro, r4_mmap_size_lo, r4_mmap_size_hi, r4_mmap_read,
 *     r4_mmap_get8, r4_mmap_get32, r4_mmap_close
 *   fd (6):
 *     r4_fd_open, r4_fd_size_lo, r4_fd_size_hi, r4_fd_pread,
 *     r4_fd_pwrite, r4_fd_close
 *   arena (6):
 *     r4_arena_new, r4_arena_size_lo, r4_arena_size_hi, r4_arena_read,
 *     r4_arena_write, r4_arena_free
 * ============================================================================
 */

extern int32_t r4_len(int32_t h);
extern int32_t r4_get8(int32_t h, int32_t idx);
extern int32_t r4_set8(int32_t h, int32_t idx, int32_t v);
extern int32_t r4_get32(int32_t h, int32_t idx);
extern int32_t r4_set32(int32_t h, int32_t idx, int32_t v);

#if defined(_MSC_VER)
#define R4S_NORETURN __declspec(noreturn)
#else
#define R4S_NORETURN _Noreturn
#endif

static R4S_NORETURN void r4s_trap_safety(void) {
    _exit(2);
}

static R4S_NORETURN void r4s_trap_fatal(void) {
    _exit(3);
}

enum {
    R4S_SLOT_BITS       = 17U,
    R4S_SLOT_MASK       = (1U << 17) - 1U,
    R4S_GEN_MAX         = 16383U,

    R4S_I64_SLOT_BASE   = 48001U,
    R4S_I64_MAX_COUNT   = 32768U,

    R4S_MMAP_SLOT_BASE  = 80769U,
    R4S_MMAP_MAX_COUNT  = 1024U,

    R4S_FD_SLOT_BASE    = 81793U,
    R4S_FD_MAX_COUNT    = 1024U,

    R4S_ARENA_SLOT_BASE = 82817U,
    R4S_ARENA_MAX_COUNT = 256U,

    R4S_MAX_PATH_BYTES  = 65536U,
    R4S_MAX_ARENA_MB    = 1024,
    R4S_IO_CHUNK_BYTES  = 65536
};

#define R4S_INVALID_IDX 0xFFFFFFFFU

/* ============================================================================
 * 1. Shared Utilities
 * ============================================================================
 */

static uint64_t r4s_u64_pair(int32_t lo, int32_t hi) {
    return ((uint64_t)(uint32_t)hi << 32) | (uint64_t)(uint32_t)lo;
}

static int32_t r4s_make_handle(uint32_t base, uint32_t idx, uint16_t gen) {
    uint32_t slot = base + idx;
    return (int32_t)(((uint32_t)gen << R4S_SLOT_BITS) | slot);
}

static uint32_t r4s_decode_handle(int32_t h, uint32_t base, uint32_t count, uint16_t *out_gen) {
    if (h <= 0) r4s_trap_safety();
    uint32_t uh = (uint32_t)h;
    uint32_t slot = uh & R4S_SLOT_MASK;
    uint32_t gen = uh >> R4S_SLOT_BITS;
    if (gen == 0U || gen > R4S_GEN_MAX) r4s_trap_safety();
    if (slot < base || slot >= base + count) r4s_trap_safety();
    *out_gen = (uint16_t)gen;
    return slot - base;
}

static int32_t r4s_check_buf_span(int32_t buf_h, int32_t off, int32_t len) {
    if (off < 0 || len < 0) r4s_trap_safety();
    int32_t buf_len = r4_len(buf_h);
    if (buf_len < 0) r4s_trap_safety();
    uint64_t end = (uint64_t)(uint32_t)off + (uint64_t)(uint32_t)len;
    if (end > (uint64_t)(uint32_t)buf_len) r4s_trap_safety();
    return buf_len;
}

static void r4s_copy_to_handle(int32_t dst_h, int32_t dst_off, const uint8_t *src, int32_t len) {
    int32_t pos = 0;
    if ((dst_off & 3) == 0) {
        int32_t word_off = dst_off >> 2;
        int32_t words = len >> 2;
        for (int32_t i = 0; i < words; i++) {
            uint32_t off = (uint32_t)(i << 2);
            uint32_t v = (uint32_t)src[off]
                       | ((uint32_t)src[off + 1U] << 8)
                       | ((uint32_t)src[off + 2U] << 16)
                       | ((uint32_t)src[off + 3U] << 24);
            (void)r4_set32(dst_h, word_off + i, (int32_t)v);
        }
        pos = words << 2;
    }
    for (int32_t i = pos; i < len; i++) {
        (void)r4_set8(dst_h, dst_off + i, (int32_t)src[i]);
    }
}

static void r4s_copy_from_handle(uint8_t *dst, int32_t src_h, int32_t src_off, int32_t len) {
    int32_t pos = 0;
    if ((src_off & 3) == 0) {
        int32_t word_off = src_off >> 2;
        int32_t words = len >> 2;
        for (int32_t i = 0; i < words; i++) {
            uint32_t v = (uint32_t)r4_get32(src_h, word_off + i);
            uint32_t off = (uint32_t)(i << 2);
            dst[off] = (uint8_t)(v & 0xFFU);
            dst[off + 1U] = (uint8_t)((v >> 8) & 0xFFU);
            dst[off + 2U] = (uint8_t)((v >> 16) & 0xFFU);
            dst[off + 3U] = (uint8_t)((v >> 24) & 0xFFU);
        }
        pos = words << 2;
    }
    for (int32_t i = pos; i < len; i++) {
        dst[i] = (uint8_t)(r4_get8(src_h, src_off + i) & 0xFF);
    }
}

static char *r4s_handle_to_cstr(int32_t h) {
    int32_t len = r4_len(h);
    if (len < 0 || (uint32_t)len > R4S_MAX_PATH_BYTES) r4s_trap_safety();
    if (len == 0) return NULL;
    size_t n = (size_t)(uint32_t)len;
    char *out = (char *)malloc(n + 1U);
    if (!out) r4s_trap_fatal();
    for (int32_t i = 0; i < len; i++) {
        uint8_t b = (uint8_t)(r4_get8(h, i) & 0xFF);
        if (b == 0U) {
            free(out);
            return NULL;
        }
        out[(size_t)(uint32_t)i] = (char)b;
    }
    out[n] = '\0';
    return out;
}

#if defined(_WIN32)
static wchar_t *r4s_utf8_to_wide(const char *path) {
    int wlen = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, path, -1, NULL, 0);
    if (wlen <= 0) return NULL;
    wchar_t *wpath = (wchar_t *)malloc((size_t)wlen * sizeof(wchar_t));
    if (!wpath) r4s_trap_fatal();
    if (MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, path, -1, wpath, wlen) <= 0) {
        free(wpath);
        return NULL;
    }
    return wpath;
}
#endif

/* ============================================================================
 * 2. Checked 64-Bit Integer Handles (r4_i64_*, r4_u64_*)
 * ============================================================================
 */

typedef struct {
    uint64_t val;
    uint32_t next_free;
    uint16_t gen;
    uint8_t  alive;
    uint8_t  pad;
} R4SI64Slot;

static R4SI64Slot *g_i64_slots = NULL;
static uint32_t    g_i64_next = 0U;
static uint32_t    g_i64_free_head = R4S_INVALID_IDX;

static int32_t r4s_i64_alloc(uint64_t u) {
    if (!g_i64_slots) {
        g_i64_slots = (R4SI64Slot *)calloc((size_t)R4S_I64_MAX_COUNT, sizeof(R4SI64Slot));
        if (!g_i64_slots) r4s_trap_fatal();
    }
    uint32_t idx;
    uint16_t gen;
    if (g_i64_free_head != R4S_INVALID_IDX) {
        idx = g_i64_free_head;
        g_i64_free_head = g_i64_slots[idx].next_free;
        gen = g_i64_slots[idx].gen;
    } else if (g_i64_next < R4S_I64_MAX_COUNT) {
        idx = g_i64_next++;
        gen = 1U;
    } else {
        r4s_trap_fatal();
    }
    g_i64_slots[idx].val = u;
    g_i64_slots[idx].next_free = R4S_INVALID_IDX;
    g_i64_slots[idx].gen = gen;
    g_i64_slots[idx].alive = 1U;
    return r4s_make_handle(R4S_I64_SLOT_BASE, idx, gen);
}

static R4SI64Slot *r4s_i64_resolve(int32_t h, uint32_t *out_idx) {
    uint16_t gen = 0U;
    uint32_t idx = r4s_decode_handle(h, R4S_I64_SLOT_BASE, R4S_I64_MAX_COUNT, &gen);
    if (!g_i64_slots) r4s_trap_safety();
    R4SI64Slot *s = &g_i64_slots[idx];
    if (!s->alive || s->gen != gen) r4s_trap_safety();
    if (out_idx) *out_idx = idx;
    return s;
}

static uint64_t r4s_i64_bits(int32_t h) {
    return r4s_i64_resolve(h, NULL)->val;
}

static int64_t r4s_u64_to_i64(uint64_t u) {
    int64_t s = 0;
    memcpy(&s, &u, sizeof(s));
    return s;
}

int32_t r4_i64_new(int32_t lo, int32_t hi) {
    return r4s_i64_alloc(r4s_u64_pair(lo, hi));
}

int32_t r4_i64_from_i32(int32_t v) {
    int64_t sv = (int64_t)v;
    return r4s_i64_alloc((uint64_t)sv);
}

int32_t r4_i64_lo(int32_t h) {
    uint64_t u = r4s_i64_bits(h);
    return (int32_t)(uint32_t)(u & 0xFFFFFFFFULL);
}

int32_t r4_i64_hi(int32_t h) {
    uint64_t u = r4s_i64_bits(h);
    return (int32_t)(uint32_t)(u >> 32);
}

int32_t r4_i64_add(int32_t a, int32_t b) {
    uint64_t ua = r4s_i64_bits(a);
    uint64_t ub = r4s_i64_bits(b);
    uint64_t ur = ua + ub;
    if ((((ua ^ ur) & (ub ^ ur)) >> 63) != 0ULL) r4s_trap_fatal();
    return r4s_i64_alloc(ur);
}

int32_t r4_i64_sub(int32_t a, int32_t b) {
    uint64_t ua = r4s_i64_bits(a);
    uint64_t ub = r4s_i64_bits(b);
    uint64_t ur = ua - ub;
    if ((((ua ^ ub) & (ua ^ ur)) >> 63) != 0ULL) r4s_trap_fatal();
    return r4s_i64_alloc(ur);
}

int32_t r4_i64_mul(int32_t a, int32_t b) {
    int64_t sa = r4s_u64_to_i64(r4s_i64_bits(a));
    int64_t sb = r4s_u64_to_i64(r4s_i64_bits(b));
    if (sa == 0 || sb == 0) return r4s_i64_alloc(0ULL);
    if (sa == INT64_MIN) {
        if (sb == 1) return r4s_i64_alloc((uint64_t)sa);
        r4s_trap_fatal();
    }
    if (sb == INT64_MIN) {
        if (sa == 1) return r4s_i64_alloc((uint64_t)sb);
        r4s_trap_fatal();
    }
    int neg = ((sa < 0) != (sb < 0)) ? 1 : 0;
    uint64_t abs_a = (uint64_t)(sa < 0 ? -sa : sa);
    uint64_t abs_b = (uint64_t)(sb < 0 ? -sb : sb);
    uint64_t limit = neg ? ((uint64_t)INT64_MAX + 1ULL) : (uint64_t)INT64_MAX;
    if (abs_a > limit / abs_b) r4s_trap_fatal();
    uint64_t mag = abs_a * abs_b;
    uint64_t ur = neg ? (0ULL - mag) : mag;
    return r4s_i64_alloc(ur);
}

int32_t r4_i64_div(int32_t a, int32_t b) {
    int64_t sa = r4s_u64_to_i64(r4s_i64_bits(a));
    int64_t sb = r4s_u64_to_i64(r4s_i64_bits(b));
    if (sb == 0) r4s_trap_fatal();
    if (sa == INT64_MIN && sb == -1) r4s_trap_fatal();
    return r4s_i64_alloc((uint64_t)(sa / sb));
}

int32_t r4_i64_rem(int32_t a, int32_t b) {
    int64_t sa = r4s_u64_to_i64(r4s_i64_bits(a));
    int64_t sb = r4s_u64_to_i64(r4s_i64_bits(b));
    if (sb == 0) r4s_trap_fatal();
    if (sa == INT64_MIN && sb == -1) r4s_trap_fatal();
    return r4s_i64_alloc((uint64_t)(sa % sb));
}

int32_t r4_i64_cmp(int32_t a, int32_t b) {
    int64_t sa = r4s_u64_to_i64(r4s_i64_bits(a));
    int64_t sb = r4s_u64_to_i64(r4s_i64_bits(b));
    if (sa < sb) return -1;
    if (sa > sb) return 1;
    return 0;
}

int32_t r4_u64_cmp(int32_t a, int32_t b) {
    uint64_t ua = r4s_i64_bits(a);
    uint64_t ub = r4s_i64_bits(b);
    if (ua < ub) return -1;
    if (ua > ub) return 1;
    return 0;
}

int32_t r4_i64_and(int32_t a, int32_t b) {
    return r4s_i64_alloc(r4s_i64_bits(a) & r4s_i64_bits(b));
}

int32_t r4_i64_or(int32_t a, int32_t b) {
    return r4s_i64_alloc(r4s_i64_bits(a) | r4s_i64_bits(b));
}

int32_t r4_i64_xor(int32_t a, int32_t b) {
    return r4s_i64_alloc(r4s_i64_bits(a) ^ r4s_i64_bits(b));
}

int32_t r4_i64_shl(int32_t a, int32_t n) {
    uint64_t ua = r4s_i64_bits(a);
    if (n < 0 || n >= 64) r4s_trap_safety();
    return r4s_i64_alloc(ua << (uint32_t)n);
}

int32_t r4_i64_shr(int32_t a, int32_t n) {
    uint64_t ua = r4s_i64_bits(a);
    if (n < 0 || n >= 64) r4s_trap_safety();
    return r4s_i64_alloc(ua >> (uint32_t)n);
}

int32_t r4_i64_sar(int32_t a, int32_t n) {
    uint64_t ua = r4s_i64_bits(a);
    if (n < 0 || n >= 64) r4s_trap_safety();
    if (n == 0) return r4s_i64_alloc(ua);
    uint64_t s = (uint32_t)n;
    uint64_t ur = ua >> s;
    if ((ua >> 63) != 0ULL) {
        ur |= (~0ULL) << (64U - s);
    }
    return r4s_i64_alloc(ur);
}

int32_t r4_i64_to_hex(int32_t h, int32_t out_h) {
    static const char HEX[] = "0123456789abcdef";
    uint64_t u = r4s_i64_bits(h);
    (void)r4s_check_buf_span(out_h, 0, 16);
    uint8_t buf[16];
    for (int i = 0; i < 16; i++) {
        uint32_t shift = (uint32_t)((15 - i) * 4);
        buf[i] = (uint8_t)HEX[(u >> shift) & 0xFU];
    }
    r4s_copy_to_handle(out_h, 0, buf, 16);
    return 16;
}

int32_t r4_i64_free(int32_t h) {
    uint32_t idx = 0U;
    R4SI64Slot *s = r4s_i64_resolve(h, &idx);
    s->val = 0ULL;
    s->alive = 0U;
    if (s->gen < R4S_GEN_MAX) {
        s->gen = (uint16_t)(s->gen + 1U);
        s->next_free = g_i64_free_head;
        g_i64_free_head = idx;
    } else {
        s->gen = 0U;
        s->next_free = R4S_INVALID_IDX;
    }
    return 0;
}

/* ============================================================================
 * 3. IEEE-754 f32 / f16 / bf16 & Normalized Orthogonal FWHT256
 * ============================================================================
 */

static float r4s_bits_to_f32(int32_t b) {
    uint32_t u = (uint32_t)b;
    float f = 0.0f;
    memcpy(&f, &u, sizeof(f));
    return f;
}

static int32_t r4s_f32_to_bits(float f) {
    uint32_t u = 0U;
    memcpy(&u, &f, sizeof(u));
    return (int32_t)u;
}

/* Libm-free exact IEEE-754 binary32 restoring sqrt for non-x64/non-ARM64 targets. */
#if !(defined(__x86_64__) || defined(_M_X64) || defined(__aarch64__))
static float r4s_f32_sw_sqrt(float x) {
    uint32_t bits = 0U;
    memcpy(&bits, &x, sizeof(bits));
    uint32_t sign = bits >> 31;
    int32_t exp = (int32_t)((bits >> 23) & 0xFFU);
    uint32_t mant = bits & 0x7FFFFFU;
    if (exp == 0xFF) {
        if (mant != 0U) {
            uint32_t qbits = bits | 0x00400000U;
            float r = 0.0f;
            memcpy(&r, &qbits, sizeof(r));
            return r;
        }
        if (sign != 0U) {
            uint32_t qnan = 0x7FC00000U;
            float r = 0.0f;
            memcpy(&r, &qnan, sizeof(r));
            return r;
        }
        return x;
    }
    if (exp == 0 && mant == 0U) return x;
    if (sign != 0U) {
        uint32_t qnan = 0x7FC00000U;
        float r = 0.0f;
        memcpy(&r, &qnan, sizeof(r));
        return r;
    }
    if (exp == 0) {
        while ((mant & (1U << 23)) == 0U) {
            mant <<= 1;
            exp--;
        }
        exp++;
    } else {
        mant |= (1U << 23);
    }
    int32_t unb = exp - 127;
    if ((unb & 1) != 0) {
        mant <<= 1;
        unb--;
    }
    int32_t out_exp = (unb / 2) + 127;
    uint64_t n = (uint64_t)mant << 25;
    uint64_t rem = 0ULL;
    uint64_t root = 0ULL;
    for (int i = 24; i >= 0; i--) {
        rem = (rem << 2) | ((n >> ((uint32_t)i * 2U)) & 3ULL);
        uint64_t trial = (root << 2) | 1ULL;
        if (rem >= trial) {
            rem -= trial;
            root = (root << 1) | 1ULL;
        } else {
            root <<= 1;
        }
    }
    uint64_t round_bit = root & 1ULL;
    root >>= 1;
    if (round_bit && (rem != 0ULL || (root & 1ULL))) {
        root++;
        if (root == (1ULL << 24)) {
            root >>= 1;
            out_exp++;
        }
    }
    uint32_t out_bits = ((uint32_t)out_exp << 23) | (uint32_t)(root & 0x7FFFFFU);
    float r = 0.0f;
    memcpy(&r, &out_bits, sizeof(r));
    return r;
}
#endif

static float r4s_f32_hw_sqrt(float x) {
#if defined(_M_X64) && defined(_MSC_VER)
    __m128 v = _mm_set_ss(x);
    return _mm_cvtss_f32(_mm_sqrt_ss(v));
#elif defined(__x86_64__) || defined(_M_X64)
    float r = 0.0f;
    __asm__("sqrtss %1, %0" : "=x"(r) : "x"(x));
    return r;
#elif defined(__aarch64__) && (defined(__GNUC__) || defined(__clang__))
    float r = 0.0f;
    __asm__("fsqrt %s0, %s1" : "=w"(r) : "w"(x));
    return r;
#else
    return r4s_f32_sw_sqrt(x);
#endif
}

int32_t r4_f32_add_bits(int32_t a, int32_t b) {
    return r4s_f32_to_bits(r4s_bits_to_f32(a) + r4s_bits_to_f32(b));
}

int32_t r4_f32_sub_bits(int32_t a, int32_t b) {
    return r4s_f32_to_bits(r4s_bits_to_f32(a) - r4s_bits_to_f32(b));
}

int32_t r4_f32_mul_bits(int32_t a, int32_t b) {
    return r4s_f32_to_bits(r4s_bits_to_f32(a) * r4s_bits_to_f32(b));
}

int32_t r4_f32_div_bits(int32_t a, int32_t b) {
    return r4s_f32_to_bits(r4s_bits_to_f32(a) / r4s_bits_to_f32(b));
}

int32_t r4_f32_sqrt_bits(int32_t a) {
    return r4s_f32_to_bits(r4s_f32_hw_sqrt(r4s_bits_to_f32(a)));
}

int32_t r4_f16_to_f32_bits(int32_t u16) {
    uint32_t h = (uint32_t)u16 & 0xFFFFU;
    uint32_t sign = (h >> 15) & 1U;
    uint32_t exp = (h >> 10) & 0x1FU;
    uint32_t mant = h & 0x3FFU;
    uint32_t out = 0U;
    if (exp == 0U) {
        if (mant == 0U) {
            out = sign << 31;
        } else {
            int32_t e = -14;
            while ((mant & 0x400U) == 0U) {
                mant <<= 1;
                e--;
            }
            mant &= 0x3FFU;
            out = (sign << 31) | ((uint32_t)(e + 127) << 23) | (mant << 13);
        }
    } else if (exp == 0x1FU) {
        if (mant == 0U) {
            out = (sign << 31) | 0x7F800000U;
        } else {
            out = (sign << 31) | 0x7FC00000U | (mant << 13);
        }
    } else {
        out = (sign << 31) | ((exp + 112U) << 23) | (mant << 13);
    }
    return (int32_t)out;
}

int32_t r4_bf16_to_f32_bits(int32_t u16) {
    return (int32_t)(((uint32_t)u16 & 0xFFFFU) << 16);
}

int32_t r4_f32_to_bf16_bits(int32_t f32_bits) {
    uint32_t u = (uint32_t)f32_bits;
    uint32_t exp = (u >> 23) & 0xFFU;
    uint32_t mant = u & 0x7FFFFFU;
    if (exp == 0xFFU && mant != 0U) {
        return (int32_t)(((u >> 16) | 0x0040U) & 0xFFFFU);
    }
    uint32_t lsb = (u >> 16) & 1U;
    uint32_t bias = 0x7FFFU + lsb;
    return (int32_t)((u + bias) >> 16);
}

static void r4s_check_f32_span(int32_t buf_h, int32_t elem_off, int32_t elem_count) {
    if (elem_off < 0 || elem_count < 0) r4s_trap_safety();
    int32_t buf_bytes = r4_len(buf_h);
    if (buf_bytes < 0) r4s_trap_safety();
    uint64_t need_bytes = ((uint64_t)(uint32_t)elem_off + (uint64_t)(uint32_t)elem_count) * 4ULL;
    if (need_bytes > (uint64_t)(uint32_t)buf_bytes) r4s_trap_safety();
}

int32_t r4_f32_dot(int32_t a_h, int32_t a_off, int32_t b_h, int32_t b_off, int32_t count) {
    r4s_check_f32_span(a_h, a_off, count);
    r4s_check_f32_span(b_h, b_off, count);
    double acc = 0.0;
    for (int32_t i = 0; i < count; i++) {
        float va = r4s_bits_to_f32(r4_get32(a_h, a_off + i));
        float vb = r4s_bits_to_f32(r4_get32(b_h, b_off + i));
        acc += (double)va * (double)vb;
    }
    return r4s_f32_to_bits((float)acc);
}

int32_t r4_f32_axpy(int32_t alpha_bits, int32_t x_h, int32_t x_off, int32_t y_h, int32_t y_off, int32_t count) {
    r4s_check_f32_span(x_h, x_off, count);
    r4s_check_f32_span(y_h, y_off, count);
    float alpha = r4s_bits_to_f32(alpha_bits);
    for (int32_t i = 0; i < count; i++) {
        float vx = r4s_bits_to_f32(r4_get32(x_h, x_off + i));
        float vy = r4s_bits_to_f32(r4_get32(y_h, y_off + i));
        (void)r4_set32(y_h, y_off + i, r4s_f32_to_bits(alpha * vx + vy));
    }
    return 0;
}

int32_t r4_f32_fwht256(int32_t buf_h, int32_t off) {
    r4s_check_f32_span(buf_h, off, 256);
    double tmp[256];
    for (int i = 0; i < 256; i++) {
        tmp[i] = (double)r4s_bits_to_f32(r4_get32(buf_h, off + i));
    }
    for (int len = 1; len < 256; len <<= 1) {
        int step = len << 1;
        for (int i = 0; i < 256; i += step) {
            for (int j = 0; j < len; j++) {
                double u = tmp[i + j];
                double v = tmp[i + j + len];
                tmp[i + j] = u + v;
                tmp[i + j + len] = u - v;
            }
        }
    }
    /* 1 / sqrt(256) = 1 / 16 = 0.0625 (exact binary floating-point scale). */
    for (int i = 0; i < 256; i++) {
        (void)r4_set32(buf_h, off + i, r4s_f32_to_bits((float)(tmp[i] * 0.0625)));
    }
    return 0;
}

/* ============================================================================
 * 3b. Wrapping Unsigned 32-Bit Helpers (r4_u32_*)
 * ============================================================================
 */

int32_t r4_u32_add_wrap(int32_t a, int32_t b) {
    return (int32_t)((uint32_t)a + (uint32_t)b);
}

int32_t r4_u32_sub_wrap(int32_t a, int32_t b) {
    return (int32_t)((uint32_t)a - (uint32_t)b);
}

int32_t r4_u32_mul_wrap(int32_t a, int32_t b) {
    return (int32_t)((uint32_t)a * (uint32_t)b);
}

int32_t r4_u32_rotl(int32_t v, int32_t n) {
    uint32_t u = (uint32_t)v;
    uint32_t s = (uint32_t)n & 31U;
    return (int32_t)((s == 0U) ? u : ((u << s) | (u >> (32U - s))));
}

int32_t r4_u32_rotr(int32_t v, int32_t n) {
    uint32_t u = (uint32_t)v;
    uint32_t s = (uint32_t)n & 31U;
    return (int32_t)((s == 0U) ? u : ((u >> s) | (u << (32U - s))));
}

/* ============================================================================
 * 3c. Pure-C11 Libm-Free IEEE-754 f32 Conversions, Compare & Transcendentals
 * ============================================================================
 */

static double r4s_bits_to_f64(uint64_t b) {
    double d = 0.0;
    memcpy(&d, &b, sizeof(d));
    return d;
}

static uint64_t r4s_f64_to_bits(double d) {
    uint64_t b = 0ULL;
    memcpy(&b, &d, sizeof(b));
    return b;
}

static int r4s_f32_isnan_bits(uint32_t u) {
    return ((u & 0x7F800000U) == 0x7F800000U) && ((u & 0x007FFFFFU) != 0U);
}

static int r4s_f64_isnan(double x) {
    uint64_t b = r4s_f64_to_bits(x);
    return ((b & 0x7FF0000000000000ULL) == 0x7FF0000000000000ULL) &&
           ((b & 0x000FFFFFFFFFFFFFULL) != 0ULL);
}

static int r4s_f64_isinf(double x) {
    uint64_t b = r4s_f64_to_bits(x);
    return (b & 0x7FFFFFFFFFFFFFFFULL) == 0x7FF0000000000000ULL;
}

static int r4s_f64_isfinite(double x) {
    uint64_t b = r4s_f64_to_bits(x);
    return (b & 0x7FF0000000000000ULL) != 0x7FF0000000000000ULL;
}

static double r4s_ldexp_d(double m, int32_t e) {
    uint64_t b = r4s_f64_to_bits(m);
    uint64_t sign = b & 0x8000000000000000ULL;
    uint64_t mag = b & 0x7FFFFFFFFFFFFFFFULL;
    if (mag == 0ULL || mag >= 0x7FF0000000000000ULL) return m;
    int32_t exp = (int32_t)((mag >> 52) & 0x7FFU);
    if (exp == 0) {
        /* Normalize subnormal input by multiplying by 2^54. */
        double scaled = m * 18014398509481984.0;
        b = r4s_f64_to_bits(scaled);
        mag = b & 0x7FFFFFFFFFFFFFFFULL;
        exp = (int32_t)((mag >> 52) & 0x7FFU) - 54;
    }
    int64_t unb = (int64_t)(exp - 1023) + (int64_t)e;
    if (unb > 1023) {
        return r4s_bits_to_f64(sign | 0x7FF0000000000000ULL);
    }
    if (unb >= -1022) {
        uint64_t out = sign | ((uint64_t)(unb + 1023) << 52) | (mag & 0x000FFFFFFFFFFFFFULL);
        return r4s_bits_to_f64(out);
    }
    if (unb >= -1076) {
        /* Shift into normal range and scale by 2^-54 for exact IEEE-754 rounding. */
        uint64_t out = sign | ((uint64_t)(unb + 54 + 1023) << 52) | (mag & 0x000FFFFFFFFFFFFFULL);
        return r4s_bits_to_f64(out) * 5.5511151231257827e-17;
    }
    return r4s_bits_to_f64(sign);
}

static double r4s_f64_sqrt(double x) {
    if (r4s_f64_isnan(x) || x < 0.0) {
        return r4s_bits_to_f64(0x7FF8000000000000ULL);
    }
    if (x == 0.0 || r4s_f64_isinf(x)) return x;
    uint64_t b = r4s_f64_to_bits(x);
    int32_t exp = (int32_t)((b >> 52) & 0x7FFU);
    if (exp == 0) {
        b = r4s_f64_to_bits(x * 18014398509481984.0);
        exp = (int32_t)((b >> 52) & 0x7FFU) - 54;
    }
    int32_t unb = exp - 1023;
    int32_t half_exp = (unb >= 0) ? (unb / 2) : ((unb - 1) / 2);
    int32_t rem_exp = unb - 2 * half_exp;
    uint64_t mbits = ((uint64_t)(1023 + rem_exp) << 52) | (b & 0x000FFFFFFFFFFFFFULL);
    double m = r4s_bits_to_f64(mbits);
    double r = (double)r4s_f32_hw_sqrt((float)m);
    r = 0.5 * (r + m / r);
    r = 0.5 * (r + m / r);
    return r4s_ldexp_d(r, half_exp);
}

static const double R4S_LN2_HI  = 0.6931471806019545;
static const double R4S_LN2_LO  = -4.2009150726810846e-11;
static const double R4S_INV_LN2 = 1.4426950408889634;
static const double R4S_SQRT2   = 1.4142135623730951;
static const double R4S_PI2_FULL = 1.57079632679489661923;
static const double R4S_INV_PI2  = 0.6366197723675814;
/* 26-bit exact Cody-Waite split of pi/2 (exact multiply for |k| < 2^26). */
static const double R4S_PI2_1 = 1.5707963407039642;
static const double R4S_PI2_2 = -1.3909067675399456e-08;
static const double R4S_PI2_3 = 6.123233932053594e-17;
static const double R4S_PI2_4 = 6.36831716351095e-25;

static double r4s_exp_d(double x) {
    if (r4s_f64_isnan(x)) return x;
    if (x > 709.782712893384) return r4s_bits_to_f64(0x7FF0000000000000ULL);
    if (x < -745.1332191019412) return 0.0;
    double kf = x * R4S_INV_LN2;
    int32_t k = (int32_t)(kf >= 0.0 ? (kf + 0.5) : (kf - 0.5));
    double kd = (double)k;
    double r = (x - kd * R4S_LN2_HI) - kd * R4S_LN2_LO;
    /* Degree-13 Taylor Horner evaluation on |r| <= ln(2)/2 (< 4e-18 trunc error). */
    double p = 1.0 / 6227020800.0;
    p = p * r + 1.0 / 479001600.0;
    p = p * r + 1.0 / 39916800.0;
    p = p * r + 1.0 / 3628800.0;
    p = p * r + 1.0 / 362880.0;
    p = p * r + 1.0 / 40320.0;
    p = p * r + 1.0 / 5040.0;
    p = p * r + 1.0 / 720.0;
    p = p * r + 1.0 / 120.0;
    p = p * r + 1.0 / 24.0;
    p = p * r + 1.0 / 6.0;
    p = p * r + 0.5;
    p = p * r + 1.0;
    p = p * r + 1.0;
    return r4s_ldexp_d(p, k);
}

static double r4s_log_d(double x) {
    if (r4s_f64_isnan(x) || x < 0.0) return r4s_bits_to_f64(0x7FF8000000000000ULL);
    if (x == 0.0) return r4s_bits_to_f64(0xFFF0000000000000ULL);
    if (r4s_f64_isinf(x)) return x;
    if (x == 1.0) return 0.0;
    uint64_t b = r4s_f64_to_bits(x);
    int32_t exp = (int32_t)((b >> 52) & 0x7FFU);
    if (exp == 0) {
        b = r4s_f64_to_bits(x * 18014398509481984.0);
        exp = (int32_t)((b >> 52) & 0x7FFU) - 54;
    }
    int32_t e = exp - 1023;
    double m = r4s_bits_to_f64((0x3FFULL << 52) | (b & 0x000FFFFFFFFFFFFFULL));
    if (m > R4S_SQRT2) {
        m *= 0.5;
        e += 1;
    }
    double t = (m - 1.0) / (m + 1.0);
    double s = t * t;
    double poly = 1.0 / 21.0;
    poly = poly * s + 1.0 / 19.0;
    poly = poly * s + 1.0 / 17.0;
    poly = poly * s + 1.0 / 15.0;
    poly = poly * s + 1.0 / 13.0;
    poly = poly * s + 1.0 / 11.0;
    poly = poly * s + 1.0 / 9.0;
    poly = poly * s + 1.0 / 7.0;
    poly = poly * s + 1.0 / 5.0;
    poly = poly * s + 1.0 / 3.0;
    double ln_m = 2.0 * t * (1.0 + s * poly);
    double ed = (double)e;
    return ed * R4S_LN2_HI + (ed * R4S_LN2_LO + ln_m);
}

static double r4s_sin_kernel(double r) {
    double s = r * r;
    double p = 1.0 - s * (1.0 / 272.0);
    p = 1.0 - s * (p * (1.0 / 210.0));
    p = 1.0 - s * (p * (1.0 / 156.0));
    p = 1.0 - s * (p * (1.0 / 110.0));
    p = 1.0 - s * (p * (1.0 / 72.0));
    p = 1.0 - s * (p * (1.0 / 42.0));
    p = 1.0 - s * (p * (1.0 / 20.0));
    p = 1.0 - s * (p * (1.0 / 6.0));
    return r * p;
}

static double r4s_cos_kernel(double r) {
    double s = r * r;
    double p = 1.0 - s * (1.0 / 240.0);
    p = 1.0 - s * (p * (1.0 / 182.0));
    p = 1.0 - s * (p * (1.0 / 132.0));
    p = 1.0 - s * (p * (1.0 / 90.0));
    p = 1.0 - s * (p * (1.0 / 56.0));
    p = 1.0 - s * (p * (1.0 / 30.0));
    p = 1.0 - s * (p * (1.0 / 12.0));
    return 1.0 - s * (p * 0.5);
}

static uint32_t r4s_ph_word(const uint32_t w[8], uint32_t idx) {
    return (idx < 8U) ? w[idx] : 0U;
}

static double r4s_sincos_f32_impl(int32_t x_bits, int is_cos) {
    uint32_t u = (uint32_t)x_bits;
    uint32_t sign = u >> 31;
    uint32_t mag = u & 0x7FFFFFFFU;
    if ((mag & 0x7F800000U) == 0x7F800000U) {
        return r4s_bits_to_f64(0x7FF8000000000000ULL);
    }
    if (mag == 0U) {
        return is_cos ? 1.0 : (double)r4s_bits_to_f32(x_bits);
    }
    float af = r4s_bits_to_f32((int32_t)mag);
    double ax = (double)af;
    int32_t q = 0;
    double r = 0.0;
    if (ax <= 67108864.0) {
        double kf = ax * R4S_INV_PI2 + 0.5;
        uint32_t k = (uint32_t)kf;
        double kd = (double)k;
        r = (((ax - kd * R4S_PI2_1) - kd * R4S_PI2_2) - kd * R4S_PI2_3) - kd * R4S_PI2_4;
        q = (int32_t)(k & 3U);
    } else {
        /* 224-bit (7 x u32) fixed-point 2/pi reduction exact across all finite f32. */
        static const uint32_t INV_PI2_W[7] = {
            0xA2F9836EU, 0x4E441529U, 0xFC2757D1U, 0xF534DDC0U,
            0xDB629599U, 0x3C439041U, 0xFE5163ABU
        };
        int32_t exp = (int32_t)((mag >> 23) & 0xFFU) - 127;
        uint32_t m24 = (mag & 0x7FFFFFU) | 0x800000U;
        uint32_t prod[8];
        uint64_t carry = 0ULL;
        for (int i = 0; i < 7; i++) {
            uint64_t v = (uint64_t)m24 * (uint64_t)INV_PI2_W[6 - i] + carry;
            prod[i] = (uint32_t)(v & 0xFFFFFFFFULL);
            carry = v >> 32;
        }
        prod[7] = (uint32_t)carry;
        uint32_t shift = (uint32_t)(183 - exp);
        uint32_t wsh = shift >> 5;
        uint32_t bsh = shift & 31U;
        uint32_t w0 = r4s_ph_word(prod, wsh);
        uint32_t w1 = r4s_ph_word(prod, wsh + 1U);
        uint32_t w2 = r4s_ph_word(prod, wsh + 2U);
        uint32_t w3 = r4s_ph_word(prod, wsh + 3U);
        uint32_t lo = (bsh == 0U) ? w0 : ((w0 >> bsh) | (w1 << (32U - bsh)));
        uint32_t hi = (bsh == 0U) ? w1 : ((w1 >> bsh) | (w2 << (32U - bsh)));
        uint32_t top = (bsh == 0U) ? w2 : ((w2 >> bsh) | (w3 << (32U - bsh)));
        uint64_t frac64 = ((uint64_t)hi << 32) | (uint64_t)lo;
        double frac = (double)frac64 * 5.42101086242752217e-20;
        q = (int32_t)(top & 3U);
        if (frac >= 0.5) {
            frac -= 1.0;
            q = (q + 1) & 3;
        }
        r = frac * R4S_PI2_FULL;
    }
    double val = 0.0;
    int32_t eff_q = is_cos ? ((q + 1) & 3) : q;
    if (eff_q == 0) val = r4s_sin_kernel(r);
    else if (eff_q == 1) val = r4s_cos_kernel(r);
    else if (eff_q == 2) val = -r4s_sin_kernel(r);
    else val = -r4s_cos_kernel(r);
    if (!is_cos && sign != 0U) val = -val;
    return val;
}

int32_t r4_f32_to_f16_bits(int32_t f32_bits) {
    uint32_t u = (uint32_t)f32_bits;
    uint32_t sign = (u >> 16) & 0x8000U;
    int32_t exp = (int32_t)((u >> 23) & 0xFFU);
    uint32_t mant = u & 0x7FFFFFU;
    if (exp == 0xFF) {
        if (mant != 0U) {
            return (int32_t)(sign | 0x7E00U | ((mant >> 13) & 0x01FFU));
        }
        return (int32_t)(sign | 0x7C00U);
    }
    int32_t e = exp - 127;
    if (e > 15) {
        return (int32_t)(sign | 0x7C00U);
    }
    if (e >= -14) {
        uint32_t half_exp = (uint32_t)(e + 15);
        uint32_t half_mant = mant >> 13;
        uint32_t rem = mant & 0x1FFFU;
        if (rem > 0x1000U || (rem == 0x1000U && (half_mant & 1U) != 0U)) {
            half_mant++;
            if (half_mant == 0x400U) {
                half_mant = 0U;
                half_exp++;
                if (half_exp >= 0x1FU) {
                    return (int32_t)(sign | 0x7C00U);
                }
            }
        }
        return (int32_t)(sign | (half_exp << 10) | half_mant);
    }
    if (e >= -25) {
        uint32_t m = mant | 0x00800000U;
        uint32_t shift = (uint32_t)(-1 - e);
        uint32_t half_mant = m >> shift;
        uint32_t mask = (1U << shift) - 1U;
        uint32_t rem = m & mask;
        uint32_t half = 1U << (shift - 1U);
        if (rem > half || (rem == half && (half_mant & 1U) != 0U)) {
            half_mant++;
        }
        return (int32_t)(sign | half_mant);
    }
    return (int32_t)sign;
}

int32_t r4_f32_from_i32_bits(int32_t v) {
    return r4s_f32_to_bits((float)v);
}

int32_t r4_f32_to_i32_bits(int32_t f32_bits) {
    if (r4s_f32_isnan_bits((uint32_t)f32_bits)) return 0;
    double d = (double)r4s_bits_to_f32(f32_bits);
    if (d >= 2147483647.0) return INT32_MAX;
    if (d <= -2147483648.0) return INT32_MIN;
    return (int32_t)d;
}

/* Returns -1 if a < b, 0 if a == b (including -0 == +0), 1 if a > b, -2 if either is NaN. */
int32_t r4_f32_cmp_bits(int32_t a, int32_t b) {
    if (r4s_f32_isnan_bits((uint32_t)a) || r4s_f32_isnan_bits((uint32_t)b)) return -2;
    float fa = r4s_bits_to_f32(a);
    float fb = r4s_bits_to_f32(b);
    if (fa < fb) return -1;
    if (fa > fb) return 1;
    return 0;
}

int32_t r4_f32_exp_bits(int32_t x) {
    if (r4s_f32_isnan_bits((uint32_t)x)) return (int32_t)0x7FC00000U;
    double dx = (double)r4s_bits_to_f32(x);
    return r4s_f32_to_bits((float)r4s_exp_d(dx));
}

int32_t r4_f32_log_bits(int32_t x) {
    if (r4s_f32_isnan_bits((uint32_t)x)) return (int32_t)0x7FC00000U;
    double dx = (double)r4s_bits_to_f32(x);
    return r4s_f32_to_bits((float)r4s_log_d(dx));
}

int32_t r4_f32_sin_bits(int32_t x) {
    return r4s_f32_to_bits((float)r4s_sincos_f32_impl(x, 0));
}

int32_t r4_f32_cos_bits(int32_t x) {
    return r4s_f32_to_bits((float)r4s_sincos_f32_impl(x, 1));
}

int32_t r4_f32_tanh_bits(int32_t x) {
    if (r4s_f32_isnan_bits((uint32_t)x)) return (int32_t)0x7FC00000U;
    float fx = r4s_bits_to_f32(x);
    double dx = (double)fx;
    int neg = (dx < 0.0) ? 1 : 0;
    double ax = neg ? -dx : dx;
    if (ax >= 10.0) return r4s_f32_to_bits(neg ? -1.0f : 1.0f);
    if (ax < 1.0e-4) return x;
    double res = 0.0;
    if (ax < 0.1) {
        double s = ax * ax;
        double poly = -1382.0 / 155925.0;
        poly = poly * s + 62.0 / 2835.0;
        poly = poly * s - 17.0 / 315.0;
        poly = poly * s + 2.0 / 15.0;
        poly = poly * s - 1.0 / 3.0;
        res = ax * (1.0 + s * poly);
    } else {
        double e2 = r4s_exp_d(2.0 * ax);
        res = (e2 - 1.0) / (e2 + 1.0);
    }
    return r4s_f32_to_bits((float)(neg ? -res : res));
}

static int r4s_f32_classify_int(double db, int *out_is_odd) {
    if (!r4s_f64_isfinite(db)) {
        *out_is_odd = 0;
        return 0;
    }
    double ab = (db < 0.0) ? -db : db;
    /* All finite float32 values with |b| >= 2^24 are even integers. */
    if (ab >= 16777216.0) {
        *out_is_odd = 0;
        return 1;
    }
    int32_t ib = (int32_t)db;
    if ((double)ib != db) {
        *out_is_odd = 0;
        return 0;
    }
    *out_is_odd = ((ib & 1) != 0) ? 1 : 0;
    return 1;
}

int32_t r4_f32_pow_bits(int32_t a, int32_t b) {
    uint32_t ua = (uint32_t)a;
    uint32_t ub = (uint32_t)b;
    /* IEEE-754: pow(x, +/-0) == 1 and pow(1, y) == 1. */
    if ((ub & 0x7FFFFFFFU) == 0U) return r4s_f32_to_bits(1.0f);
    if (ua == 0x3F800000U) return r4s_f32_to_bits(1.0f);
    if (r4s_f32_isnan_bits(ua) || r4s_f32_isnan_bits(ub)) {
        return (int32_t)0x7FC00000U;
    }
    double da = (double)r4s_bits_to_f32(a);
    double db = (double)r4s_bits_to_f32(b);
    int b_is_odd = 0;
    int b_is_int = r4s_f32_classify_int(db, &b_is_odd);
    int a_neg = (ua >> 31) != 0U;
    if ((ua & 0x7FFFFFFFU) == 0U) {
        if (db < 0.0) {
            return (int32_t)((b_is_odd && a_neg) ? 0xFF800000U : 0x7F800000U);
        }
        return (int32_t)((b_is_odd && a_neg) ? 0x80000000U : 0x00000000U);
    }
    if (r4s_f64_isinf(db)) {
        double abs_a = (da < 0.0) ? -da : da;
        if (abs_a == 1.0) return r4s_f32_to_bits(1.0f);
        if (db > 0.0) return r4s_f32_to_bits(abs_a > 1.0 ? (float)r4s_bits_to_f64(0x7FF0000000000000ULL) : 0.0f);
        return r4s_f32_to_bits(abs_a > 1.0 ? 0.0f : (float)r4s_bits_to_f64(0x7FF0000000000000ULL));
    }
    if (r4s_f64_isinf(da)) {
        if (da > 0.0) {
            return (int32_t)(db > 0.0 ? 0x7F800000U : 0x00000000U);
        }
        if (db > 0.0) return (int32_t)(b_is_odd ? 0xFF800000U : 0x7F800000U);
        return (int32_t)(b_is_odd ? 0x80000000U : 0x00000000U);
    }
    if (a_neg && !b_is_int) {
        return (int32_t)0x7FC00000U;
    }
    double abs_a = (da < 0.0) ? -da : da;
    double res = r4s_exp_d(db * r4s_log_d(abs_a));
    if (a_neg && b_is_odd) res = -res;
    return r4s_f32_to_bits((float)res);
}

/* ============================================================================
 * 3d. Tensor & Quantized Hot Kernels (RMSNorm, Softmax, Q8_0, Q4_0, Q4_K, Q6_K, AQ2_0)
 * ============================================================================
 */

static void r4s_check_q_span(int32_t q_h, int32_t q_off, int32_t x_h, int32_t x_off, int32_t n_blocks, uint32_t blk_bytes, uint32_t blk_elems) {
    if (q_off < 0 || x_off < 0 || n_blocks < 0) r4s_trap_safety();
    int32_t q_len = r4_len(q_h);
    int32_t x_len = r4_len(x_h);
    if (q_len < 0 || x_len < 0) r4s_trap_safety();
    uint64_t q_need = (uint64_t)(uint32_t)q_off + (uint64_t)(uint32_t)n_blocks * (uint64_t)blk_bytes;
    uint64_t x_need = ((uint64_t)(uint32_t)x_off + (uint64_t)(uint32_t)n_blocks * (uint64_t)blk_elems) * 4ULL;
    if (q_need > (uint64_t)(uint32_t)q_len || x_need > (uint64_t)(uint32_t)x_len) r4s_trap_safety();
}

static uint16_t r4s_u16_le(const uint8_t *p) {
    return (uint16_t)((uint32_t)p[0] | ((uint32_t)p[1] << 8));
}

static void r4s_q4k_scale_min(const uint8_t *scales, int j, uint8_t *out_sc, uint8_t *out_m) {
    if (j < 4) {
        *out_sc = (uint8_t)(scales[j] & 63U);
        *out_m = (uint8_t)(scales[j + 4] & 63U);
    } else {
        *out_sc = (uint8_t)(((uint32_t)scales[j + 4] & 0x0FU) | (((uint32_t)scales[j - 4] >> 6) << 4));
        *out_m = (uint8_t)(((uint32_t)scales[j + 4] >> 4) | (((uint32_t)scales[j] >> 6) << 4));
    }
}

int32_t r4_f32_rmsnorm(int32_t out_h, int32_t x_h, int32_t w_h, int32_t n, int32_t eps_bits) {
    r4s_check_f32_span(out_h, 0, n);
    r4s_check_f32_span(x_h, 0, n);
    r4s_check_f32_span(w_h, 0, n);
    if (n == 0) return 0;
    double ss = 0.0;
    for (int32_t i = 0; i < n; i++) {
        double v = (double)r4s_bits_to_f32(r4_get32(x_h, i));
        ss += v * v;
    }
    double eps = (double)r4s_bits_to_f32(eps_bits);
    double inv = 1.0 / r4s_f64_sqrt(ss / (double)n + eps);
    for (int32_t i = 0; i < n; i++) {
        double vx = (double)r4s_bits_to_f32(r4_get32(x_h, i));
        double vw = (double)r4s_bits_to_f32(r4_get32(w_h, i));
        (void)r4_set32(out_h, i, r4s_f32_to_bits((float)(vx * inv * vw)));
    }
    return 0;
}

int32_t r4_f32_softmax(int32_t buf_h, int32_t off, int32_t n) {
    r4s_check_f32_span(buf_h, off, n);
    if (n == 0) return 0;
    double stack_tmp[256];
    double *tmp = stack_tmp;
    if (n > 256) {
        tmp = (double *)malloc((size_t)(uint32_t)n * sizeof(double));
        if (!tmp) r4s_trap_fatal();
    }
    double max_val = (double)r4s_bits_to_f32(r4_get32(buf_h, off));
    for (int32_t i = 1; i < n; i++) {
        double v = (double)r4s_bits_to_f32(r4_get32(buf_h, off + i));
        if (r4s_f64_isnan(v)) {
            max_val = v;
            break;
        }
        if (v > max_val) max_val = v;
    }
    double sum = 0.0;
    for (int32_t i = 0; i < n; i++) {
        double v = (double)r4s_bits_to_f32(r4_get32(buf_h, off + i));
        double e = 0.0;
        if (r4s_f64_isnan(max_val) || r4s_f64_isnan(v)) {
            e = r4s_bits_to_f64(0x7FF8000000000000ULL);
        } else if (v == max_val) {
            e = 1.0;
        } else {
            e = r4s_exp_d(v - max_val);
        }
        tmp[i] = e;
        sum += e;
    }
    for (int32_t i = 0; i < n; i++) {
        (void)r4_set32(buf_h, off + i, r4s_f32_to_bits((float)(tmp[i] / sum)));
    }
    if (tmp != stack_tmp) free(tmp);
    return 0;
}

int32_t r4_q8_0_dot(int32_t q_h, int32_t q_off, int32_t x_h, int32_t x_off, int32_t n_blocks) {
    r4s_check_q_span(q_h, q_off, x_h, x_off, n_blocks, 34U, 32U);
    if (n_blocks == 0) return 0;
    double acc = 0.0;
    uint8_t blk[34];
    for (int32_t b = 0; b < n_blocks; b++) {
        r4s_copy_from_handle(blk, q_h, q_off + b * 34, 34);
        double d = (double)r4s_bits_to_f32(r4_f16_to_f32_bits((int32_t)r4s_u16_le(blk)));
        int32_t xb = x_off + b * 32;
        double blk_sum = 0.0;
        for (int32_t i = 0; i < 32; i++) {
            int8_t qi = (int8_t)blk[2 + i];
            double xi = (double)r4s_bits_to_f32(r4_get32(x_h, xb + i));
            blk_sum += (double)qi * xi;
        }
        acc += blk_sum * d;
    }
    return r4s_f32_to_bits((float)acc);
}

int32_t r4_q4_0_dot(int32_t q_h, int32_t q_off, int32_t x_h, int32_t x_off, int32_t n_blocks) {
    r4s_check_q_span(q_h, q_off, x_h, x_off, n_blocks, 18U, 32U);
    if (n_blocks == 0) return 0;
    double acc = 0.0;
    uint8_t blk[18];
    for (int32_t b = 0; b < n_blocks; b++) {
        r4s_copy_from_handle(blk, q_h, q_off + b * 18, 18);
        double d = (double)r4s_bits_to_f32(r4_f16_to_f32_bits((int32_t)r4s_u16_le(blk)));
        int32_t xb = x_off + b * 32;
        double blk_sum = 0.0;
        for (int32_t i = 0; i < 16; i++) {
            uint8_t byte = blk[2 + i];
            int32_t q0 = (int32_t)(byte & 0x0FU) - 8;
            int32_t q1 = (int32_t)(byte >> 4) - 8;
            double x0 = (double)r4s_bits_to_f32(r4_get32(x_h, xb + i));
            double x1 = (double)r4s_bits_to_f32(r4_get32(x_h, xb + i + 16));
            blk_sum += (double)q0 * x0 + (double)q1 * x1;
        }
        acc += blk_sum * d;
    }
    return r4s_f32_to_bits((float)acc);
}

int32_t r4_q4_k_dot(int32_t q_h, int32_t q_off, int32_t x_h, int32_t x_off, int32_t n_superblocks) {
    r4s_check_q_span(q_h, q_off, x_h, x_off, n_superblocks, 144U, 256U);
    if (n_superblocks == 0) return 0;
    double acc = 0.0;
    uint8_t blk[144];
    for (int32_t b = 0; b < n_superblocks; b++) {
        r4s_copy_from_handle(blk, q_h, q_off + b * 144, 144);
        double d = (double)r4s_bits_to_f32(r4_f16_to_f32_bits((int32_t)r4s_u16_le(blk)));
        double dmin = (double)r4s_bits_to_f32(r4_f16_to_f32_bits((int32_t)r4s_u16_le(blk + 2)));
        const uint8_t *scales = blk + 4;
        const uint8_t *qs = blk + 16;
        int32_t xb = x_off + b * 256;
        int is = 0;
        for (int32_t j = 0; j < 256; j += 64) {
            uint8_t sc1 = 0U, m1 = 0U, sc2 = 0U, m2 = 0U;
            r4s_q4k_scale_min(scales, is, &sc1, &m1);
            r4s_q4k_scale_min(scales, is + 1, &sc2, &m2);
            double d1 = d * (double)sc1;
            double min1 = dmin * (double)m1;
            double d2 = d * (double)sc2;
            double min2 = dmin * (double)m2;
            const uint8_t *qp = qs + (j >> 1);
            for (int32_t l = 0; l < 32; l++) {
                double w0 = d1 * (double)(qp[l] & 0x0FU) - min1;
                double w1 = d2 * (double)(qp[l] >> 4) - min2;
                double x0 = (double)r4s_bits_to_f32(r4_get32(x_h, xb + j + l));
                double x1 = (double)r4s_bits_to_f32(r4_get32(x_h, xb + j + 32 + l));
                acc += w0 * x0 + w1 * x1;
            }
            is += 2;
        }
    }
    return r4s_f32_to_bits((float)acc);
}

int32_t r4_q6_k_dot(int32_t q_h, int32_t q_off, int32_t x_h, int32_t x_off, int32_t n_superblocks) {
    r4s_check_q_span(q_h, q_off, x_h, x_off, n_superblocks, 210U, 256U);
    if (n_superblocks == 0) return 0;
    double acc = 0.0;
    uint8_t blk[210];
    for (int32_t b = 0; b < n_superblocks; b++) {
        r4s_copy_from_handle(blk, q_h, q_off + b * 210, 210);
        const uint8_t *ql = blk;
        const uint8_t *qh = blk + 128;
        const uint8_t *sc = blk + 192;
        double d = (double)r4s_bits_to_f32(r4_f16_to_f32_bits((int32_t)r4s_u16_le(blk + 208)));
        int32_t xb = x_off + b * 256;
        for (int32_t n128 = 0; n128 < 2; n128++) {
            const uint8_t *qlp = ql + n128 * 64;
            const uint8_t *qhp = qh + n128 * 32;
            const uint8_t *scp = sc + n128 * 8;
            int32_t xp = xb + n128 * 128;
            double sub_sum = 0.0;
            for (int32_t l = 0; l < 32; l++) {
                int32_t is = l >> 4;
                int32_t q1 = (int32_t)((qlp[l] & 0x0FU) | (((qhp[l] >> 0) & 3U) << 4)) - 32;
                int32_t q2 = (int32_t)((qlp[l + 32] & 0x0FU) | (((qhp[l] >> 2) & 3U) << 4)) - 32;
                int32_t q3 = (int32_t)((qlp[l] >> 4) | (((qhp[l] >> 4) & 3U) << 4)) - 32;
                int32_t q4 = (int32_t)((qlp[l + 32] >> 4) | (((qhp[l] >> 6) & 3U) << 4)) - 32;
                double s0 = (double)(int8_t)scp[is + 0];
                double s1 = (double)(int8_t)scp[is + 2];
                double s2 = (double)(int8_t)scp[is + 4];
                double s3 = (double)(int8_t)scp[is + 6];
                double x0 = (double)r4s_bits_to_f32(r4_get32(x_h, xp + l));
                double x1 = (double)r4s_bits_to_f32(r4_get32(x_h, xp + l + 32));
                double x2 = (double)r4s_bits_to_f32(r4_get32(x_h, xp + l + 64));
                double x3 = (double)r4s_bits_to_f32(r4_get32(x_h, xp + l + 96));
                sub_sum += s0 * (double)q1 * x0 + s1 * (double)q2 * x1 +
                           s2 * (double)q3 * x2 + s3 * (double)q4 * x3;
            }
            acc += d * sub_sum;
        }
    }
    return r4s_f32_to_bits((float)acc);
}

int32_t r4_aq2_0_dot(int32_t q_h, int32_t q_off, int32_t x_h, int32_t x_off, int32_t n_blocks) {
    r4s_check_q_span(q_h, q_off, x_h, x_off, n_blocks, 12U, 32U);
    if (n_blocks == 0) return 0;
    double acc = 0.0;
    uint8_t blk[12];
    for (int32_t b = 0; b < n_blocks; b++) {
        r4s_copy_from_handle(blk, q_h, q_off + b * 12, 12);
        double s = (double)r4s_bits_to_f32(r4_f16_to_f32_bits((int32_t)r4s_u16_le(blk)));
        double m = (double)r4s_bits_to_f32(r4_f16_to_f32_bits((int32_t)r4s_u16_le(blk + 2)));
        const uint8_t *qs = blk + 4;
        int32_t xb = x_off + b * 32;
        for (int32_t i = 0; i < 32; i++) {
            uint32_t qv = ((uint32_t)qs[i >> 2] >> ((uint32_t)(i & 3) * 2U)) & 3U;
            double w = (double)qv * s + m;
            double xi = (double)r4s_bits_to_f32(r4_get32(x_h, xb + i));
            acc += w * xi;
        }
    }
    return r4s_f32_to_bits((float)acc);
}

/* ============================================================================
 * 4. Zero-Copy Read-Only mmap (r4_mmap_*)
 * ============================================================================
 */

typedef struct {
    const uint8_t *base;
    uint64_t       size;
#if defined(_WIN32)
    HANDLE         file_h;
    HANDLE         map_h;
#endif
    uint32_t       next_free;
    uint16_t       gen;
    uint8_t        alive;
    uint8_t        pad;
} R4SMmapSlot;

static R4SMmapSlot *g_mmap_slots = NULL;
static uint32_t     g_mmap_next = 0U;
static uint32_t     g_mmap_free_head = R4S_INVALID_IDX;

static uint32_t r4s_mmap_alloc_slot(uint16_t *out_gen) {
    if (!g_mmap_slots) {
        g_mmap_slots = (R4SMmapSlot *)calloc((size_t)R4S_MMAP_MAX_COUNT, sizeof(R4SMmapSlot));
        if (!g_mmap_slots) r4s_trap_fatal();
    }
    uint32_t idx;
    uint16_t gen;
    if (g_mmap_free_head != R4S_INVALID_IDX) {
        idx = g_mmap_free_head;
        g_mmap_free_head = g_mmap_slots[idx].next_free;
        gen = g_mmap_slots[idx].gen;
    } else if (g_mmap_next < R4S_MMAP_MAX_COUNT) {
        idx = g_mmap_next++;
        gen = 1U;
    } else {
        r4s_trap_fatal();
    }
    *out_gen = gen;
    return idx;
}

static R4SMmapSlot *r4s_mmap_resolve(int32_t m, uint32_t *out_idx) {
    uint16_t gen = 0U;
    uint32_t idx = r4s_decode_handle(m, R4S_MMAP_SLOT_BASE, R4S_MMAP_MAX_COUNT, &gen);
    if (!g_mmap_slots) r4s_trap_safety();
    R4SMmapSlot *s = &g_mmap_slots[idx];
    if (!s->alive || s->gen != gen) r4s_trap_safety();
    if (out_idx) *out_idx = idx;
    return s;
}

int32_t r4_mmap_open_ro(int32_t path_h) {
    char *path = r4s_handle_to_cstr(path_h);
    if (!path) return -1;

    const uint8_t *base = NULL;
    uint64_t fsize = 0ULL;

#if defined(_WIN32)
    HANDLE fh = INVALID_HANDLE_VALUE;
    HANDLE mh = NULL;
    wchar_t *wpath = r4s_utf8_to_wide(path);
    free(path);
    if (!wpath) return -1;
    fh = CreateFileW(
        wpath,
        GENERIC_READ,
        FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
        NULL,
        OPEN_EXISTING,
        FILE_ATTRIBUTE_NORMAL,
        NULL
    );
    free(wpath);
    if (fh == INVALID_HANDLE_VALUE) return -1;
    DWORD ftype = GetFileType(fh);
    if (ftype != FILE_TYPE_DISK) {
        (void)CloseHandle(fh);
        return -1;
    }
    LARGE_INTEGER li;
    if (!GetFileSizeEx(fh, &li) || li.QuadPart < 0) {
        (void)CloseHandle(fh);
        return -1;
    }
    fsize = (uint64_t)li.QuadPart;
    if (fsize > 0ULL) {
        mh = CreateFileMappingW(fh, NULL, PAGE_READONLY, 0U, 0U, NULL);
        if (!mh) {
            (void)CloseHandle(fh);
            return -1;
        }
        void *view = MapViewOfFile(mh, FILE_MAP_READ, 0U, 0U, 0U);
        if (!view) {
            (void)CloseHandle(mh);
            (void)CloseHandle(fh);
            return -1;
        }
        base = (const uint8_t *)view;
    } else {
        (void)CloseHandle(fh);
        fh = INVALID_HANDLE_VALUE;
    }
#else
    int fd = open(path, O_RDONLY | O_CLOEXEC);
    free(path);
    if (fd < 0) return -1;
    struct stat st;
    if (fstat(fd, &st) != 0 || !S_ISREG(st.st_mode) || st.st_size < 0) {
        (void)close(fd);
        return -1;
    }
    fsize = (uint64_t)st.st_size;
    if (fsize > 0ULL) {
        if (fsize > (uint64_t)SIZE_MAX) {
            (void)close(fd);
            return -1;
        }
        void *view = mmap(NULL, (size_t)fsize, PROT_READ, MAP_PRIVATE, fd, 0);
        if (view == MAP_FAILED) {
            (void)close(fd);
            return -1;
        }
        base = (const uint8_t *)view;
    }
    (void)close(fd);
#endif

    uint16_t gen = 0U;
    uint32_t idx = r4s_mmap_alloc_slot(&gen);
    R4SMmapSlot *s = &g_mmap_slots[idx];
    s->base = base;
    s->size = fsize;
#if defined(_WIN32)
    s->file_h = fh;
    s->map_h = mh;
#endif
    s->next_free = R4S_INVALID_IDX;
    s->gen = gen;
    s->alive = 1U;
    return r4s_make_handle(R4S_MMAP_SLOT_BASE, idx, gen);
}

int32_t r4_mmap_size_lo(int32_t m) {
    R4SMmapSlot *s = r4s_mmap_resolve(m, NULL);
    return (int32_t)(uint32_t)(s->size & 0xFFFFFFFFULL);
}

int32_t r4_mmap_size_hi(int32_t m) {
    R4SMmapSlot *s = r4s_mmap_resolve(m, NULL);
    return (int32_t)(uint32_t)(s->size >> 32);
}

int32_t r4_mmap_read(int32_t m, int32_t off_lo, int32_t off_hi, int32_t dst_h, int32_t dst_off, int32_t len) {
    R4SMmapSlot *s = r4s_mmap_resolve(m, NULL);
    (void)r4s_check_buf_span(dst_h, dst_off, len);
    uint64_t off = r4s_u64_pair(off_lo, off_hi);
    if (off > s->size || (uint64_t)(uint32_t)len > s->size - off) r4s_trap_safety();
    if (len > 0) {
        r4s_copy_to_handle(dst_h, dst_off, s->base + (size_t)off, len);
    }
    return len;
}

int32_t r4_mmap_get8(int32_t m, int32_t off_lo, int32_t off_hi) {
    R4SMmapSlot *s = r4s_mmap_resolve(m, NULL);
    uint64_t off = r4s_u64_pair(off_lo, off_hi);
    if (off >= s->size) r4s_trap_safety();
    return (int32_t)s->base[(size_t)off];
}

int32_t r4_mmap_get32(int32_t m, int32_t off_lo, int32_t off_hi) {
    R4SMmapSlot *s = r4s_mmap_resolve(m, NULL);
    uint64_t off = r4s_u64_pair(off_lo, off_hi);
    if (off > s->size || 4ULL > s->size - off) r4s_trap_safety();
    const uint8_t *p = s->base + (size_t)off;
    uint32_t v = (uint32_t)p[0]
               | ((uint32_t)p[1] << 8)
               | ((uint32_t)p[2] << 16)
               | ((uint32_t)p[3] << 24);
    return (int32_t)v;
}

int32_t r4_mmap_close(int32_t m) {
    uint32_t idx = 0U;
    R4SMmapSlot *s = r4s_mmap_resolve(m, &idx);
#if defined(_WIN32)
    if (s->base) {
        (void)UnmapViewOfFile(s->base);
    }
    if (s->map_h) {
        (void)CloseHandle(s->map_h);
    }
    if (s->file_h != INVALID_HANDLE_VALUE) {
        (void)CloseHandle(s->file_h);
    }
    s->file_h = INVALID_HANDLE_VALUE;
    s->map_h = NULL;
#else
    if (s->base && s->size > 0ULL) {
        (void)munmap((void *)(uintptr_t)s->base, (size_t)s->size);
    }
#endif
    s->base = NULL;
    s->size = 0ULL;
    s->alive = 0U;
    if (s->gen < R4S_GEN_MAX) {
        s->gen = (uint16_t)(s->gen + 1U);
        s->next_free = g_mmap_free_head;
        g_mmap_free_head = idx;
    } else {
        s->gen = 0U;
        s->next_free = R4S_INVALID_IDX;
    }
    return 0;
}

/* ============================================================================
 * 5. Positional File I/O (r4_fd_*: pread/pwrite or Win32 OVERLAPPED)
 * ============================================================================
 */

typedef struct {
#if defined(_WIN32)
    HANDLE   handle;
#else
    int      fd;
#endif
    uint32_t next_free;
    uint16_t gen;
    uint8_t  alive;
    uint8_t  writable;
} R4SFdSlot;

static R4SFdSlot *g_fd_slots = NULL;
static uint32_t   g_fd_next = 0U;
static uint32_t   g_fd_free_head = R4S_INVALID_IDX;

static uint32_t r4s_fd_alloc_slot(uint16_t *out_gen) {
    if (!g_fd_slots) {
        g_fd_slots = (R4SFdSlot *)calloc((size_t)R4S_FD_MAX_COUNT, sizeof(R4SFdSlot));
        if (!g_fd_slots) r4s_trap_fatal();
    }
    uint32_t idx;
    uint16_t gen;
    if (g_fd_free_head != R4S_INVALID_IDX) {
        idx = g_fd_free_head;
        g_fd_free_head = g_fd_slots[idx].next_free;
        gen = g_fd_slots[idx].gen;
    } else if (g_fd_next < R4S_FD_MAX_COUNT) {
        idx = g_fd_next++;
        gen = 1U;
    } else {
        r4s_trap_fatal();
    }
    *out_gen = gen;
    return idx;
}

static R4SFdSlot *r4s_fd_resolve(int32_t fd_h, uint32_t *out_idx) {
    uint16_t gen = 0U;
    uint32_t idx = r4s_decode_handle(fd_h, R4S_FD_SLOT_BASE, R4S_FD_MAX_COUNT, &gen);
    if (!g_fd_slots) r4s_trap_safety();
    R4SFdSlot *s = &g_fd_slots[idx];
    if (!s->alive || s->gen != gen) r4s_trap_safety();
    if (out_idx) *out_idx = idx;
    return s;
}

static uint64_t r4s_fd_query_size(const R4SFdSlot *s) {
#if defined(_WIN32)
    LARGE_INTEGER li;
    if (!GetFileSizeEx(s->handle, &li) || li.QuadPart < 0) r4s_trap_fatal();
    return (uint64_t)li.QuadPart;
#else
    struct stat st;
    if (fstat(s->fd, &st) != 0 || st.st_size < 0) r4s_trap_fatal();
    return (uint64_t)st.st_size;
#endif
}

int32_t r4_fd_open(int32_t path_h, int32_t mode) {
    if (mode != 0 && mode != 1) r4s_trap_safety();
    char *path = r4s_handle_to_cstr(path_h);
    if (!path) return -1;

#if defined(_WIN32)
    wchar_t *wpath = r4s_utf8_to_wide(path);
    free(path);
    if (!wpath) return -1;
    DWORD access = (mode == 1) ? (GENERIC_READ | GENERIC_WRITE) : GENERIC_READ;
    DWORD disp = (mode == 1) ? OPEN_ALWAYS : OPEN_EXISTING;
    HANDLE fh = CreateFileW(
        wpath,
        access,
        FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
        NULL,
        disp,
        FILE_ATTRIBUTE_NORMAL,
        NULL
    );
    free(wpath);
    if (fh == INVALID_HANDLE_VALUE) return -1;
    if (GetFileType(fh) != FILE_TYPE_DISK) {
        (void)CloseHandle(fh);
        return -1;
    }
#else
    int flags = (mode == 1) ? (O_RDWR | O_CREAT | O_CLOEXEC) : (O_RDONLY | O_CLOEXEC);
    int os_fd = open(path, flags, 0644);
    free(path);
    if (os_fd < 0) return -1;
    struct stat st;
    if (fstat(os_fd, &st) != 0 || !S_ISREG(st.st_mode)) {
        (void)close(os_fd);
        return -1;
    }
#endif

    uint16_t gen = 0U;
    uint32_t idx = r4s_fd_alloc_slot(&gen);
    R4SFdSlot *s = &g_fd_slots[idx];
#if defined(_WIN32)
    s->handle = fh;
#else
    s->fd = os_fd;
#endif
    s->next_free = R4S_INVALID_IDX;
    s->gen = gen;
    s->alive = 1U;
    s->writable = (uint8_t)mode;
    return r4s_make_handle(R4S_FD_SLOT_BASE, idx, gen);
}

int32_t r4_fd_size_lo(int32_t fd_h) {
    R4SFdSlot *s = r4s_fd_resolve(fd_h, NULL);
    uint64_t sz = r4s_fd_query_size(s);
    return (int32_t)(uint32_t)(sz & 0xFFFFFFFFULL);
}

int32_t r4_fd_size_hi(int32_t fd_h) {
    R4SFdSlot *s = r4s_fd_resolve(fd_h, NULL);
    uint64_t sz = r4s_fd_query_size(s);
    return (int32_t)(uint32_t)(sz >> 32);
}

int32_t r4_fd_pread(int32_t fd_h, int32_t off_lo, int32_t off_hi, int32_t dst_h, int32_t dst_off, int32_t len) {
    R4SFdSlot *s = r4s_fd_resolve(fd_h, NULL);
    (void)r4s_check_buf_span(dst_h, dst_off, len);
    uint64_t off = r4s_u64_pair(off_lo, off_hi);
    if (off > (uint64_t)INT64_MAX || (uint64_t)(uint32_t)len > (uint64_t)INT64_MAX - off) {
        r4s_trap_safety();
    }
    if (len == 0) return 0;

    size_t cap = (len < R4S_IO_CHUNK_BYTES) ? (size_t)(uint32_t)len : (size_t)R4S_IO_CHUNK_BYTES;
    uint8_t *buf = (uint8_t *)malloc(cap);
    if (!buf) r4s_trap_fatal();

    int32_t total = 0;
    while (total < len) {
        int32_t remain = len - total;
        int32_t want = (remain < (int32_t)cap) ? remain : (int32_t)cap;
        uint64_t cur_off = off + (uint64_t)(uint32_t)total;
#if defined(_WIN32)
        OVERLAPPED ov;
        memset(&ov, 0, sizeof(ov));
        ov.Offset = (DWORD)(cur_off & 0xFFFFFFFFULL);
        ov.OffsetHigh = (DWORD)(cur_off >> 32);
        DWORD got = 0U;
        if (!ReadFile(s->handle, buf, (DWORD)(uint32_t)want, &got, &ov)) {
            DWORD err = GetLastError();
            if (err == ERROR_HANDLE_EOF) {
                got = 0U;
            } else {
                free(buf);
                return -1;
            }
        }
        if (got == 0U) break;
        r4s_copy_to_handle(dst_h, dst_off + total, buf, (int32_t)got);
        total += (int32_t)got;
#else
        ssize_t got;
        do {
            got = pread(s->fd, buf, (size_t)(uint32_t)want, (off_t)cur_off);
        } while (got < 0 && errno == EINTR);
        if (got < 0) {
            free(buf);
            return -1;
        }
        if (got == 0) break;
        r4s_copy_to_handle(dst_h, dst_off + total, buf, (int32_t)got);
        total += (int32_t)got;
#endif
    }

    free(buf);
    return total;
}

int32_t r4_fd_pwrite(int32_t fd_h, int32_t off_lo, int32_t off_hi, int32_t src_h, int32_t src_off, int32_t len) {
    R4SFdSlot *s = r4s_fd_resolve(fd_h, NULL);
    if (!s->writable) r4s_trap_safety();
    (void)r4s_check_buf_span(src_h, src_off, len);
    uint64_t off = r4s_u64_pair(off_lo, off_hi);
    if (off > (uint64_t)INT64_MAX || (uint64_t)(uint32_t)len > (uint64_t)INT64_MAX - off) {
        r4s_trap_safety();
    }
    if (len == 0) return 0;

    size_t cap = (len < R4S_IO_CHUNK_BYTES) ? (size_t)(uint32_t)len : (size_t)R4S_IO_CHUNK_BYTES;
    uint8_t *buf = (uint8_t *)malloc(cap);
    if (!buf) r4s_trap_fatal();

    int32_t total = 0;
    while (total < len) {
        int32_t remain = len - total;
        int32_t want = (remain < (int32_t)cap) ? remain : (int32_t)cap;
        uint64_t cur_off = off + (uint64_t)(uint32_t)total;
        r4s_copy_from_handle(buf, src_h, src_off + total, want);
#if defined(_WIN32)
        OVERLAPPED ov;
        memset(&ov, 0, sizeof(ov));
        ov.Offset = (DWORD)(cur_off & 0xFFFFFFFFULL);
        ov.OffsetHigh = (DWORD)(cur_off >> 32);
        DWORD put = 0U;
        if (!WriteFile(s->handle, buf, (DWORD)(uint32_t)want, &put, &ov)) {
            free(buf);
            return -1;
        }
        if (put == 0U) {
            free(buf);
            return -1;
        }
        total += (int32_t)put;
#else
        ssize_t put;
        do {
            put = pwrite(s->fd, buf, (size_t)(uint32_t)want, (off_t)cur_off);
        } while (put < 0 && errno == EINTR);
        if (put <= 0) {
            free(buf);
            return -1;
        }
        total += (int32_t)put;
#endif
    }

    free(buf);
    return total;
}

int32_t r4_fd_close(int32_t fd_h) {
    uint32_t idx = 0U;
    R4SFdSlot *s = r4s_fd_resolve(fd_h, &idx);
#if defined(_WIN32)
    (void)CloseHandle(s->handle);
    s->handle = INVALID_HANDLE_VALUE;
#else
    (void)close(s->fd);
    s->fd = -1;
#endif
    s->alive = 0U;
    s->writable = 0U;
    if (s->gen < R4S_GEN_MAX) {
        s->gen = (uint16_t)(s->gen + 1U);
        s->next_free = g_fd_free_head;
        g_fd_free_head = idx;
    } else {
        s->gen = 0U;
        s->next_free = R4S_INVALID_IDX;
    }
    return 0;
}

/* ============================================================================
 * 6. Opt-In Large Virtual Arena (r4_arena_*, >128 MiB up to 1 GiB cap)
 * ============================================================================
 */

typedef struct {
    uint8_t *base;
    uint64_t size;
    uint32_t next_free;
    uint16_t gen;
    uint8_t  alive;
    uint8_t  pad;
} R4SArenaSlot;

static R4SArenaSlot *g_arena_slots = NULL;
static uint32_t      g_arena_next = 0U;
static uint32_t      g_arena_free_head = R4S_INVALID_IDX;

static uint32_t r4s_arena_alloc_slot(uint16_t *out_gen) {
    if (!g_arena_slots) {
        g_arena_slots = (R4SArenaSlot *)calloc((size_t)R4S_ARENA_MAX_COUNT, sizeof(R4SArenaSlot));
        if (!g_arena_slots) r4s_trap_fatal();
    }
    uint32_t idx;
    uint16_t gen;
    if (g_arena_free_head != R4S_INVALID_IDX) {
        idx = g_arena_free_head;
        g_arena_free_head = g_arena_slots[idx].next_free;
        gen = g_arena_slots[idx].gen;
    } else if (g_arena_next < R4S_ARENA_MAX_COUNT) {
        idx = g_arena_next++;
        gen = 1U;
    } else {
        r4s_trap_fatal();
    }
    *out_gen = gen;
    return idx;
}

static R4SArenaSlot *r4s_arena_resolve(int32_t a, uint32_t *out_idx) {
    uint16_t gen = 0U;
    uint32_t idx = r4s_decode_handle(a, R4S_ARENA_SLOT_BASE, R4S_ARENA_MAX_COUNT, &gen);
    if (!g_arena_slots) r4s_trap_safety();
    R4SArenaSlot *s = &g_arena_slots[idx];
    if (!s->alive || s->gen != gen) r4s_trap_safety();
    if (out_idx) *out_idx = idx;
    return s;
}

int32_t r4_arena_new(int32_t size_mb) {
    if (size_mb <= 0 || size_mb > R4S_MAX_ARENA_MB) r4s_trap_safety();
    uint64_t bytes = (uint64_t)(uint32_t)size_mb * (1024ULL * 1024ULL);
    if (bytes > (uint64_t)SIZE_MAX) r4s_trap_fatal();

    uint8_t *base = NULL;
#if defined(_WIN32)
    void *mem = VirtualAlloc(NULL, (SIZE_T)bytes, MEM_RESERVE | MEM_COMMIT, PAGE_READWRITE);
    if (!mem) r4s_trap_fatal();
    base = (uint8_t *)mem;
#else
    void *mem = mmap(NULL, (size_t)bytes, PROT_READ | PROT_WRITE, MAP_PRIVATE | R4S_MAP_ANON, -1, 0);
    if (mem == MAP_FAILED) r4s_trap_fatal();
    base = (uint8_t *)mem;
#endif

    uint16_t gen = 0U;
    uint32_t idx = r4s_arena_alloc_slot(&gen);
    R4SArenaSlot *s = &g_arena_slots[idx];
    s->base = base;
    s->size = bytes;
    s->next_free = R4S_INVALID_IDX;
    s->gen = gen;
    s->alive = 1U;
    return r4s_make_handle(R4S_ARENA_SLOT_BASE, idx, gen);
}

int32_t r4_arena_size_lo(int32_t a) {
    R4SArenaSlot *s = r4s_arena_resolve(a, NULL);
    return (int32_t)(uint32_t)(s->size & 0xFFFFFFFFULL);
}

int32_t r4_arena_size_hi(int32_t a) {
    R4SArenaSlot *s = r4s_arena_resolve(a, NULL);
    return (int32_t)(uint32_t)(s->size >> 32);
}

int32_t r4_arena_read(int32_t a, int32_t off_lo, int32_t off_hi, int32_t dst_h, int32_t dst_off, int32_t len) {
    R4SArenaSlot *s = r4s_arena_resolve(a, NULL);
    (void)r4s_check_buf_span(dst_h, dst_off, len);
    uint64_t off = r4s_u64_pair(off_lo, off_hi);
    if (off > s->size || (uint64_t)(uint32_t)len > s->size - off) r4s_trap_safety();
    if (len > 0) {
        r4s_copy_to_handle(dst_h, dst_off, s->base + (size_t)off, len);
    }
    return len;
}

int32_t r4_arena_write(int32_t a, int32_t off_lo, int32_t off_hi, int32_t src_h, int32_t src_off, int32_t len) {
    R4SArenaSlot *s = r4s_arena_resolve(a, NULL);
    (void)r4s_check_buf_span(src_h, src_off, len);
    uint64_t off = r4s_u64_pair(off_lo, off_hi);
    if (off > s->size || (uint64_t)(uint32_t)len > s->size - off) r4s_trap_safety();
    if (len > 0) {
        r4s_copy_from_handle(s->base + (size_t)off, src_h, src_off, len);
    }
    return len;
}

int32_t r4_arena_free(int32_t a) {
    uint32_t idx = 0U;
    R4SArenaSlot *s = r4s_arena_resolve(a, &idx);
#if defined(_WIN32)
    (void)VirtualFree(s->base, 0U, MEM_RELEASE);
#else
    (void)munmap(s->base, (size_t)s->size);
#endif
    s->base = NULL;
    s->size = 0ULL;
    s->alive = 0U;
    if (s->gen < R4S_GEN_MAX) {
        s->gen = (uint16_t)(s->gen + 1U);
        s->next_free = g_arena_free_head;
        g_arena_free_head = idx;
    } else {
        s->gen = 0U;
        s->next_free = R4S_INVALID_IDX;
    }
    return 0;
}
