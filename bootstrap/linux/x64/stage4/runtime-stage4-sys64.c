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
 *   - r4_f32_dot, r4_f32_axpy, r4_f32_fwht256 use f32 element offsets & counts
 *     (matching r4_get32/r4_set32 in runtime-stage4.c; byte offset = idx * 4).
 *   - r4_mmap_*, r4_fd_*, r4_arena_* use 64-bit byte offsets (off_lo, off_hi)
 *     and byte lengths (dst_off/src_off/len).
 *
 * Deterministic trap codes:
 *   exit 2: invalid/0/negative/wrong-gen/wrong-kind handle, UAF, double-free,
 *           double-close, OOB index/offset/length, invalid shift/mode/size_mb,
 *           write on read-only fd handle.
 *   exit 3: signed i64 overflow, div0, rem0, INT64_MIN/-1, INT64_MIN%-1,
 *           handle-table exhaustion, or fatal OOM / OS size query failure.
 *
 * Exact 49 exported symbols:
 *   i64/u64 (19):
 *     r4_i64_new, r4_i64_from_i32, r4_i64_lo, r4_i64_hi,
 *     r4_i64_add, r4_i64_sub, r4_i64_mul, r4_i64_div, r4_i64_rem,
 *     r4_i64_cmp, r4_u64_cmp, r4_i64_and, r4_i64_or, r4_i64_xor,
 *     r4_i64_shl, r4_i64_shr, r4_i64_sar, r4_i64_to_hex, r4_i64_free
 *   f32/f16/bf16/fwht256 (11):
 *     r4_f32_add_bits, r4_f32_sub_bits, r4_f32_mul_bits, r4_f32_div_bits,
 *     r4_f32_sqrt_bits, r4_f16_to_f32_bits, r4_bf16_to_f32_bits,
 *     r4_f32_to_bf16_bits, r4_f32_dot, r4_f32_axpy, r4_f32_fwht256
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
