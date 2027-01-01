/*
 * Runelle 1.2 Stage-4 First-Class Scalar Companion Runtime (Pure C11, POSIX + Win32)
 *
 * Kept separate from runtime-stage4-sys64.c so sys64 preserves its exact
 * historical 71-symbol ABI contract.
 *
 * Exports exactly 50 pure-C11, zero-libm primitives:
 *   - f64 (35): r4_f64_new, r4_f64_from_i32, r4_f64_to_i32, r4_f64_from_u64,
 *               r4_f64_to_u64, r4_f64_lo, r4_f64_hi, r4_f64_free,
 *               r4_f64_from_f32_bits, r4_f64_to_f32_bits,
 *               r4_f64_add, r4_f64_sub, r4_f64_mul, r4_f64_div, r4_f64_mod,
 *               r4_f64_neg, r4_f64_abs, r4_f64_floor, r4_f64_ceil, r4_f64_round,
 *               r4_f64_sqrt, r4_f64_exp, r4_f64_log, r4_f64_pow,
 *               r4_f64_sin, r4_f64_cos, r4_f64_cmp, r4_f64_eq, r4_f64_lt,
 *               r4_f64_lte, r4_f64_gt, r4_f64_gte, r4_f64_parse,
 *               r4_f64_format, r4_f64_to_fixed
 *   - u64 (6):  r4_u64_add_wrap, r4_u64_sub_wrap, r4_u64_mul_wrap,
 *               r4_u64_from_u32, r4_u64_parse, r4_u64_format
 *   - f32 (9):  r4_f32_parse_bits, r4_f32_format_bits, r4_f32_neg_bits,
 *               r4_f32_abs_bits, r4_f32_floor_bits, r4_f32_ceil_bits,
 *               r4_f32_round_bits, r4_f32_from_u64_bits, r4_f32_to_u64
 *
 * Uses only public r4_alloc/r4_len/r4_get8/r4_set8/r4_abort from runtime-stage4.c
 * and public r4_i64_new/r4_i64_lo/r4_i64_hi from runtime-stage4-sys64.c.
 */

#if defined(_WIN32)
#ifndef _CRT_SECURE_NO_WARNINGS
#define _CRT_SECURE_NO_WARNINGS
#endif
#endif

#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

extern int32_t r4_alloc(int32_t bytes);
extern int32_t r4_len(int32_t h);
extern int32_t r4_get8(int32_t h, int32_t idx);
extern int32_t r4_set8(int32_t h, int32_t idx, int32_t v);
extern void runelle_abort(int32_t code);

extern int32_t r4_i64_new(int32_t lo, int32_t hi);
extern int32_t r4_i64_lo(int32_t h);
extern int32_t r4_i64_hi(int32_t h);

#define R4SC_SLOT_MASK      0x0001FFFFU
#define R4SC_GEN_SHIFT      17U
#define R4SC_GEN_MAX        0x3FFFU
#define R4SC_INVALID_IDX    0xFFFFFFFFU
#define R4SC_F64_SLOT_BASE  83073U
#define R4SC_F64_MAX_COUNT  32768U

typedef struct {
    double   val;
    uint32_t next_free;
    uint16_t gen;
    uint8_t  alive;
    uint8_t  pad;
} R4ScF64Slot;

static R4ScF64Slot *g_f64_slots = NULL;
static uint32_t     g_f64_next = 0U;
static uint32_t     g_f64_free_head = R4SC_INVALID_IDX;

static void r4sc_trap_safety(void) {
    runelle_abort(2);
    exit(2);
}

static void r4sc_trap_fatal(void) {
    runelle_abort(2);
    exit(2);
}

static int32_t r4sc_make_handle(uint32_t base, uint32_t idx, uint16_t gen) {
    uint32_t slot = base + idx;
    uint32_t h = slot | ((uint32_t)gen << R4SC_GEN_SHIFT);
    return (int32_t)h;
}

static uint32_t r4sc_decode_handle(int32_t h, uint32_t base, uint32_t count, uint16_t *out_gen) {
    if (h <= 0) r4sc_trap_safety();
    uint32_t u = (uint32_t)h;
    uint32_t slot = u & R4SC_SLOT_MASK;
    uint16_t gen = (uint16_t)(u >> R4SC_GEN_SHIFT);
    if (gen == 0U || gen > R4SC_GEN_MAX) r4sc_trap_safety();
    if (slot < base || slot - base >= count) r4sc_trap_safety();
    *out_gen = gen;
    return slot - base;
}

static uint64_t r4sc_u64_pair(int32_t lo, int32_t hi) {
    return (uint64_t)(uint32_t)lo | ((uint64_t)(uint32_t)hi << 32);
}

static uint64_t r4sc_u64_bits(int32_t h) {
    return r4sc_u64_pair(r4_i64_lo(h), r4_i64_hi(h));
}

static int32_t r4sc_u64_alloc(uint64_t u) {
    return r4_i64_new((int32_t)(uint32_t)(u & 0xFFFFFFFFULL), (int32_t)(uint32_t)(u >> 32));
}

static double r4sc_f64_from_bits(uint64_t u) {
    double d = 0.0;
    memcpy(&d, &u, sizeof(d));
    return d;
}

static uint64_t r4sc_f64_to_bits(double d) {
    uint64_t u = 0ULL;
    memcpy(&u, &d, sizeof(u));
    return u;
}

static int r4sc_f64_is_nan(double x) {
    return (r4sc_f64_to_bits(x) & 0x7FFFFFFFFFFFFFFFULL) > 0x7FF0000000000000ULL;
}

static int r4sc_f64_is_inf(double x) {
    return (r4sc_f64_to_bits(x) & 0x7FFFFFFFFFFFFFFFULL) == 0x7FF0000000000000ULL;
}

static double r4sc_f64_nan(void) {
    return r4sc_f64_from_bits(0x7FF8000000000000ULL);
}

static double r4sc_f64_inf(int neg) {
    return r4sc_f64_from_bits(neg ? 0xFFF0000000000000ULL : 0x7FF0000000000000ULL);
}

static double r4sc_f64_abs_v(double x) {
    return r4sc_f64_from_bits(r4sc_f64_to_bits(x) & 0x7FFFFFFFFFFFFFFFULL);
}

static double r4sc_f64_floor_v(double x) {
    if (r4sc_f64_is_nan(x) || r4sc_f64_is_inf(x)) return x;
    if (x >= 4503599627370496.0 || x <= -4503599627370496.0) return x;
    int64_t t = (int64_t)x;
    double d = (double)t;
    return (d > x) ? (d - 1.0) : d;
}

static double r4sc_f64_ceil_v(double x) {
    if (r4sc_f64_is_nan(x) || r4sc_f64_is_inf(x)) return x;
    if (x >= 4503599627370496.0 || x <= -4503599627370496.0) return x;
    int64_t t = (int64_t)x;
    double d = (double)t;
    return (d < x) ? (d + 1.0) : d;
}

static double r4sc_f64_round_v(double x) {
    if (r4sc_f64_is_nan(x) || r4sc_f64_is_inf(x)) return x;
    if (x >= 4503599627370496.0 || x <= -4503599627370496.0) return x;
    double r = r4sc_f64_floor_v(x + 0.5);
    return (r == 0.0) ? 0.0 : r;
}

static double r4sc_f64_sqrt_v(double x) {
    if (r4sc_f64_is_nan(x) || x < 0.0) return r4sc_f64_nan();
    if (x == 0.0 || r4sc_f64_is_inf(x)) return x;
    uint64_t u = r4sc_f64_to_bits(x);
    int exp = (int)((u >> 52) & 0x7FFULL) - 1023;
    uint64_t mant = u & 0xFFFFFFFFFFFFFULL;
    if (exp == -1023) {
        while ((mant & (1ULL << 52)) == 0ULL) {
            mant <<= 1;
            exp--;
        }
        mant &= 0xFFFFFFFFFFFFFULL;
        exp++;
    }
    int half = exp / 2;
    int rem = exp - half * 2;
    if (rem < 0) { rem += 2; half--; }
    double m = r4sc_f64_from_bits(((uint64_t)(1023 + rem) << 52) | mant);
    double y = (rem == 0) ? (0.5 * (1.0 + m)) : (0.75 * (1.0 + m * 0.5));
    for (int i = 0; i < 8; i++) {
        y = 0.5 * (y + m / y);
    }
    uint64_t yu = r4sc_f64_to_bits(y);
    int yexp = (int)((yu >> 52) & 0x7FFULL) + half;
    if (yexp <= 0) return 0.0;
    if (yexp >= 2047) return r4sc_f64_inf(0);
    return r4sc_f64_from_bits(((uint64_t)yexp << 52) | (yu & 0x800FFFFFFFFFFFFFULL));
}

static double r4sc_f64_ldexp_int(double x, int k) {
    if (x == 0.0 || r4sc_f64_is_nan(x) || r4sc_f64_is_inf(x)) return x;
    while (k > 1000) { x *= r4sc_f64_from_bits((uint64_t)(1023 + 1000) << 52); k -= 1000; }
    while (k < -1000) { x *= r4sc_f64_from_bits((uint64_t)(1023 - 1000) << 52); k += 1000; }
    return x * r4sc_f64_from_bits((uint64_t)(1023 + k) << 52);
}

static double r4sc_f64_mod_v(double a, double b) {
    if (r4sc_f64_is_nan(a) || r4sc_f64_is_nan(b) || r4sc_f64_is_inf(a) || b == 0.0) {
        return r4sc_f64_nan();
    }
    if (r4sc_f64_is_inf(b) || a == 0.0) return a;
    int neg = (r4sc_f64_to_bits(a) >> 63) != 0ULL;
    double x = r4sc_f64_abs_v(a);
    double y = r4sc_f64_abs_v(b);
    if (x < y) return a;
    double q = r4sc_f64_floor_v(x / y);
    if (q < 9007199254740992.0) {
        double r = x - q * y;
        while (r >= y) r -= y;
        while (r < 0.0) r += y;
        return neg ? -r : r;
    }
    int ey = (int)((r4sc_f64_to_bits(y) >> 52) & 0x7FFULL);
    while (x >= y) {
        int ex = (int)((r4sc_f64_to_bits(x) >> 52) & 0x7FFULL);
        int shift = ex - ey;
        double scaled = (shift > 1) ? r4sc_f64_ldexp_int(y, shift - 1) : y;
        while (scaled > x) scaled *= 0.5;
        if (scaled <= 0.0) break;
        x -= scaled;
    }
    return neg ? -x : x;
}

static double r4sc_f64_exp_v(double x) {
    static const double LN2 = 0.693147180559945309417232121458176568;
    static const double INV_LN2 = 1.442695040888963407359924681001892137;
    if (r4sc_f64_is_nan(x)) return x;
    if (x > 709.782712893384) return r4sc_f64_inf(0);
    if (x < -745.1332191019412) return 0.0;
    int k = (int)r4sc_f64_floor_v(x * INV_LN2 + 0.5);
    double r = x - (double)k * LN2;
    double term = 1.0;
    double sum = 1.0;
    for (int i = 1; i <= 20; i++) {
        term *= r / (double)i;
        sum += term;
    }
    return r4sc_f64_ldexp_int(sum, k);
}

static double r4sc_f64_log_v(double x) {
    static const double LN2 = 0.693147180559945309417232121458176568;
    static const double SQRT2 = 1.414213562373095048801688724209698079;
    if (r4sc_f64_is_nan(x) || x < 0.0) return r4sc_f64_nan();
    if (x == 0.0) return r4sc_f64_inf(1);
    if (r4sc_f64_is_inf(x)) return x;
    uint64_t u = r4sc_f64_to_bits(x);
    int e = (int)((u >> 52) & 0x7FFULL) - 1023;
    uint64_t mant = u & 0xFFFFFFFFFFFFFULL;
    if (e == -1023) {
        while ((mant & (1ULL << 52)) == 0ULL) {
            mant <<= 1;
            e--;
        }
        mant &= 0xFFFFFFFFFFFFFULL;
        e++;
    }
    double m = r4sc_f64_from_bits((1023ULL << 52) | mant);
    double f = (m - SQRT2) / (m + SQRT2);
    double f2 = f * f;
    double p = f;
    double s = f;
    for (int i = 3; i <= 29; i += 2) {
        p *= f2;
        s += p / (double)i;
    }
    return 2.0 * s + ((double)e + 0.5) * LN2;
}

static double r4sc_f64_pow_v(double a, double b) {
    if (b == 0.0) return 1.0;
    if (r4sc_f64_is_nan(a) || r4sc_f64_is_nan(b)) return r4sc_f64_nan();
    if (a == 1.0) return 1.0;
    if (r4sc_f64_floor_v(b) == b && r4sc_f64_abs_v(b) <= 1000000000.0) {
        int64_t e = (int64_t)b;
        int neg_e = e < 0;
        uint64_t ue = neg_e ? (uint64_t)(-e) : (uint64_t)e;
        double base = a;
        double acc = 1.0;
        while (ue > 0ULL) {
            if ((ue & 1ULL) != 0ULL) acc *= base;
            ue >>= 1;
            if (ue > 0ULL) base *= base;
        }
        return neg_e ? (1.0 / acc) : acc;
    }
    if (a == 0.0) return (b > 0.0) ? 0.0 : r4sc_f64_inf(0);
    if (a < 0.0) return r4sc_f64_nan();
    return r4sc_f64_exp_v(b * r4sc_f64_log_v(a));
}

static double r4sc_f64_sin_poly(double r) {
    double r2 = r * r;
    double term = r;
    double sum = r;
    for (int i = 1; i <= 11; i++) {
        term *= -r2 / (double)((2 * i) * (2 * i + 1));
        sum += term;
    }
    return sum;
}

static double r4sc_f64_cos_poly(double r) {
    double r2 = r * r;
    double term = 1.0;
    double sum = 1.0;
    for (int i = 1; i <= 11; i++) {
        term *= -r2 / (double)((2 * i - 1) * (2 * i));
        sum += term;
    }
    return sum;
}

static void r4sc_f64_sincos(double x, double *out_sin, double *out_cos) {
    static const double PI = 3.141592653589793238462643383279502884;
    static const double TWO_PI = 6.283185307179586476925286766559005768;
    static const double HALF_PI = 1.570796326794896619231321691639751442;
    if (r4sc_f64_is_nan(x) || r4sc_f64_is_inf(x)) {
        *out_sin = r4sc_f64_nan();
        *out_cos = r4sc_f64_nan();
        return;
    }
    double r = r4sc_f64_mod_v(x, TWO_PI);
    if (r > PI) r -= TWO_PI;
    if (r < -PI) r += TWO_PI;
    int sign_s = 1;
    int sign_c = 1;
    if (r > HALF_PI) { r = PI - r; sign_c = -1; }
    else if (r < -HALF_PI) { r = -PI - r; sign_c = -1; }
    if (r > HALF_PI * 0.5) {
        double t = HALF_PI - r;
        *out_sin = (double)sign_s * r4sc_f64_cos_poly(t);
        *out_cos = (double)sign_c * r4sc_f64_sin_poly(t);
    } else if (r < -HALF_PI * 0.5) {
        double t = HALF_PI + r;
        *out_sin = (double)(-sign_s) * r4sc_f64_cos_poly(t);
        *out_cos = (double)sign_c * r4sc_f64_sin_poly(t);
    } else {
        *out_sin = (double)sign_s * r4sc_f64_sin_poly(r);
        *out_cos = (double)sign_c * r4sc_f64_cos_poly(r);
    }
}

static char *r4sc_handle_to_cstr(int32_t h) {
    if (h <= 0) return NULL;
    int32_t len = r4_len(h);
    if (len < 0) return NULL;
    size_t n = (size_t)len;
    char *s = (char *)malloc(n + 1U);
    if (!s) r4sc_trap_fatal();
    for (int32_t i = 0; i < len; i++) {
        uint8_t b = (uint8_t)(r4_get8(h, i) & 0xFF);
        if (b == 0U) {
            free(s);
            return NULL;
        }
        s[i] = (char)b;
    }
    s[n] = '\0';
    return s;
}

static int32_t r4sc_make_str_handle(const char *s, size_t n) {
    int32_t h = r4_alloc((int32_t)n);
    for (size_t i = 0; i < n; i++) {
        (void)r4_set8(h, (int32_t)i, (int32_t)(uint8_t)s[i]);
    }
    return h;
}

static int32_t r4sc_f64_alloc(double v) {
    if (!g_f64_slots) {
        g_f64_slots = (R4ScF64Slot *)calloc((size_t)R4SC_F64_MAX_COUNT, sizeof(R4ScF64Slot));
        if (!g_f64_slots) r4sc_trap_fatal();
    }
    uint32_t idx = 0U;
    uint16_t gen = 0U;
    if (g_f64_free_head != R4SC_INVALID_IDX) {
        idx = g_f64_free_head;
        g_f64_free_head = g_f64_slots[idx].next_free;
        gen = g_f64_slots[idx].gen;
    } else if (g_f64_next < R4SC_F64_MAX_COUNT) {
        idx = g_f64_next++;
        gen = 1U;
    } else {
        r4sc_trap_fatal();
    }
    g_f64_slots[idx].val = v;
    g_f64_slots[idx].next_free = R4SC_INVALID_IDX;
    g_f64_slots[idx].gen = gen;
    g_f64_slots[idx].alive = 1U;
    return r4sc_make_handle(R4SC_F64_SLOT_BASE, idx, gen);
}

static R4ScF64Slot *r4sc_f64_resolve(int32_t h, uint32_t *out_idx) {
    uint16_t gen = 0U;
    uint32_t idx = r4sc_decode_handle(h, R4SC_F64_SLOT_BASE, R4SC_F64_MAX_COUNT, &gen);
    if (!g_f64_slots) r4sc_trap_safety();
    R4ScF64Slot *s = &g_f64_slots[idx];
    if (!s->alive || s->gen != gen) r4sc_trap_safety();
    if (out_idx) *out_idx = idx;
    return s;
}

static double r4sc_f64_get(int32_t h) {
    return r4sc_f64_resolve(h, NULL)->val;
}

static int32_t r4sc_f64_format_buf(double v, char *buf, size_t cap) {
    if (r4sc_f64_is_nan(v)) return snprintf(buf, cap, "NaN");
    if (r4sc_f64_is_inf(v)) return snprintf(buf, cap, (r4sc_f64_to_bits(v) >> 63) ? "-Infinity" : "Infinity");
    if (v == 0.0) return snprintf(buf, cap, "0");
    for (int prec = 15; prec <= 17; prec++) {
        int n = snprintf(buf, cap, "%.*g", prec, v);
        if (n > 0 && (size_t)n < cap) {
            char *endp = NULL;
            double back = strtod(buf, &endp);
            if (endp && *endp == '\0' && back == v) return n;
        }
    }
    return snprintf(buf, cap, "%.17g", v);
}

int32_t r4_f64_new(int32_t lo, int32_t hi) {
    return r4sc_f64_alloc(r4sc_f64_from_bits(r4sc_u64_pair(lo, hi)));
}
int32_t r4_f64_from_i32(int32_t v) { return r4sc_f64_alloc((double)v); }
int32_t r4_f64_to_i32(int32_t h) {
    double v = r4sc_f64_get(h);
    if (r4sc_f64_is_nan(v) || r4sc_f64_is_inf(v)) return 0;
    if (v >= 2147483647.0) return 2147483647;
    if (v <= -2147483648.0) return (int32_t)(-2147483647 - 1);
    return (int32_t)v;
}
int32_t r4_f64_lo(int32_t h) { return (int32_t)(uint32_t)(r4sc_f64_to_bits(r4sc_f64_get(h)) & 0xFFFFFFFFULL); }
int32_t r4_f64_hi(int32_t h) { return (int32_t)(uint32_t)(r4sc_f64_to_bits(r4sc_f64_get(h)) >> 32); }
int32_t r4_f64_free(int32_t h) {
    uint32_t idx = 0U;
    R4ScF64Slot *s = r4sc_f64_resolve(h, &idx);
    s->val = 0.0;
    s->alive = 0U;
    if (s->gen < R4SC_GEN_MAX) {
        s->gen = (uint16_t)(s->gen + 1U);
        s->next_free = g_f64_free_head;
        g_f64_free_head = idx;
    } else {
        s->gen = 0U;
        s->next_free = R4SC_INVALID_IDX;
    }
    return 0;
}
int32_t r4_f64_from_f32_bits(int32_t bits) {
    float f = 0.0f;
    uint32_t u = (uint32_t)bits;
    memcpy(&f, &u, sizeof(f));
    return r4sc_f64_alloc((double)f);
}
int32_t r4_f64_to_f32_bits(int32_t h) {
    float f = (float)r4sc_f64_get(h);
    uint32_t u = 0U;
    memcpy(&u, &f, sizeof(u));
    return (int32_t)u;
}
int32_t r4_f64_add(int32_t a, int32_t b) { return r4sc_f64_alloc(r4sc_f64_get(a) + r4sc_f64_get(b)); }
int32_t r4_f64_sub(int32_t a, int32_t b) { return r4sc_f64_alloc(r4sc_f64_get(a) - r4sc_f64_get(b)); }
int32_t r4_f64_mul(int32_t a, int32_t b) { return r4sc_f64_alloc(r4sc_f64_get(a) * r4sc_f64_get(b)); }
int32_t r4_f64_div(int32_t a, int32_t b) { return r4sc_f64_alloc(r4sc_f64_get(a) / r4sc_f64_get(b)); }
int32_t r4_f64_mod(int32_t a, int32_t b) { return r4sc_f64_alloc(r4sc_f64_mod_v(r4sc_f64_get(a), r4sc_f64_get(b))); }
int32_t r4_f64_neg(int32_t a) { return r4sc_f64_alloc(-r4sc_f64_get(a)); }
int32_t r4_f64_abs(int32_t a) { return r4sc_f64_alloc(r4sc_f64_abs_v(r4sc_f64_get(a))); }
int32_t r4_f64_floor(int32_t a) { return r4sc_f64_alloc(r4sc_f64_floor_v(r4sc_f64_get(a))); }
int32_t r4_f64_ceil(int32_t a) { return r4sc_f64_alloc(r4sc_f64_ceil_v(r4sc_f64_get(a))); }
int32_t r4_f64_round(int32_t a) { return r4sc_f64_alloc(r4sc_f64_round_v(r4sc_f64_get(a))); }
int32_t r4_f64_sqrt(int32_t a) { return r4sc_f64_alloc(r4sc_f64_sqrt_v(r4sc_f64_get(a))); }
int32_t r4_f64_exp(int32_t a) { return r4sc_f64_alloc(r4sc_f64_exp_v(r4sc_f64_get(a))); }
int32_t r4_f64_log(int32_t a) { return r4sc_f64_alloc(r4sc_f64_log_v(r4sc_f64_get(a))); }
int32_t r4_f64_pow(int32_t a, int32_t b) { return r4sc_f64_alloc(r4sc_f64_pow_v(r4sc_f64_get(a), r4sc_f64_get(b))); }
int32_t r4_f64_sin(int32_t a) {
    double s = 0.0, c = 0.0;
    r4sc_f64_sincos(r4sc_f64_get(a), &s, &c);
    return r4sc_f64_alloc(s);
}
int32_t r4_f64_cos(int32_t a) {
    double s = 0.0, c = 0.0;
    r4sc_f64_sincos(r4sc_f64_get(a), &s, &c);
    return r4sc_f64_alloc(c);
}
int32_t r4_f64_cmp(int32_t a, int32_t b) {
    double x = r4sc_f64_get(a);
    double y = r4sc_f64_get(b);
    if (r4sc_f64_is_nan(x) || r4sc_f64_is_nan(y)) return -2;
    if (x < y) return -1;
    if (x > y) return 1;
    return 0;
}
int32_t r4_f64_eq(int32_t a, int32_t b) { return r4_f64_cmp(a, b) == 0 ? 1 : 0; }
int32_t r4_f64_lt(int32_t a, int32_t b) { return r4_f64_cmp(a, b) == -1 ? 1 : 0; }
int32_t r4_f64_lte(int32_t a, int32_t b) { int32_t c = r4_f64_cmp(a, b); return (c == -1 || c == 0) ? 1 : 0; }
int32_t r4_f64_gt(int32_t a, int32_t b) { return r4_f64_cmp(a, b) == 1 ? 1 : 0; }
int32_t r4_f64_gte(int32_t a, int32_t b) { int32_t c = r4_f64_cmp(a, b); return (c == 1 || c == 0) ? 1 : 0; }

int32_t r4_f64_parse(int32_t str_h) {
    char *s = r4sc_handle_to_cstr(str_h);
    if (!s) return r4sc_f64_alloc(r4sc_f64_nan());
    size_t len = strlen(s);
    if (len > 3 && s[len - 3] == 'f' && (s[len - 2] == '6' || s[len - 2] == '3')) {
        s[len - 3] = '\0';
    }
    const char *p = s;
    while (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n') p++;
    double v = 0.0;
    if (strncmp(p, "NaN", 3) == 0) v = r4sc_f64_nan();
    else if (strncmp(p, "Infinity", 8) == 0) v = r4sc_f64_inf(0);
    else if (strncmp(p, "-Infinity", 9) == 0) v = r4sc_f64_inf(1);
    else {
        char *endp = NULL;
        v = strtod(p, &endp);
        if (endp == p) v = r4sc_f64_nan();
    }
    free(s);
    return r4sc_f64_alloc(v);
}

int32_t r4_f64_format(int32_t h) {
    char buf[64];
    int32_t n = r4sc_f64_format_buf(r4sc_f64_get(h), buf, sizeof(buf));
    if (n < 0) n = 0;
    return r4sc_make_str_handle(buf, (size_t)n);
}

int32_t r4_f64_to_fixed(int32_t h, int32_t digits) {
    double v = r4sc_f64_get(h);
    char buf[128];
    if (r4sc_f64_is_nan(v) || r4sc_f64_is_inf(v)) {
        int32_t n = r4sc_f64_format_buf(v, buf, sizeof(buf));
        return r4sc_make_str_handle(buf, (size_t)(n > 0 ? n : 0));
    }
    if (digits < 0) digits = 0;
    if (digits > 20) digits = 20;
    int n = snprintf(buf, sizeof(buf), "%.*f", digits, v);
    if (n < 0) n = 0;
    if ((size_t)n >= sizeof(buf)) n = (int)(sizeof(buf) - 1U);
    return r4sc_make_str_handle(buf, (size_t)n);
}

int32_t r4_u64_add_wrap(int32_t a, int32_t b) { return r4sc_u64_alloc(r4sc_u64_bits(a) + r4sc_u64_bits(b)); }
int32_t r4_u64_sub_wrap(int32_t a, int32_t b) { return r4sc_u64_alloc(r4sc_u64_bits(a) - r4sc_u64_bits(b)); }
int32_t r4_u64_mul_wrap(int32_t a, int32_t b) { return r4sc_u64_alloc(r4sc_u64_bits(a) * r4sc_u64_bits(b)); }
int32_t r4_u64_from_u32(int32_t v) { return r4sc_u64_alloc((uint64_t)(uint32_t)v); }
int32_t r4_u64_parse(int32_t str_h) {
    char *s = r4sc_handle_to_cstr(str_h);
    if (!s) return r4sc_u64_alloc(0ULL);
    size_t len = strlen(s);
    if (len > 3 && s[len - 3] == 'u' && s[len - 2] == '6' && s[len - 1] == '4') {
        s[len - 3] = '\0';
    }
    char *endp = NULL;
    unsigned long long u = strtoull(s, &endp, 0);
    free(s);
    return r4sc_u64_alloc((uint64_t)u);
}
int32_t r4_u64_format(int32_t h) {
    char buf[32];
    int n = snprintf(buf, sizeof(buf), "%llu", (unsigned long long)r4sc_u64_bits(h));
    if (n < 0) n = 0;
    return r4sc_make_str_handle(buf, (size_t)n);
}

int32_t r4_f32_parse_bits(int32_t str_h) {
    char *s = r4sc_handle_to_cstr(str_h);
    if (!s) return 0x7FC00000;
    size_t len = strlen(s);
    if (len > 3 && s[len - 3] == 'f' && s[len - 2] == '3' && s[len - 1] == '2') {
        s[len - 3] = '\0';
    }
    char *endp = NULL;
    float f = (float)strtod(s, &endp);
    free(s);
    uint32_t u = 0U;
    memcpy(&u, &f, sizeof(u));
    return (int32_t)u;
}
int32_t r4_f32_format_bits(int32_t bits) {
    float f = 0.0f;
    uint32_t u = (uint32_t)bits;
    memcpy(&f, &u, sizeof(f));
    char buf[64];
    int n = snprintf(buf, sizeof(buf), "%.9g", (double)f);
    if (n < 0) n = 0;
    return r4sc_make_str_handle(buf, (size_t)n);
}
int32_t r4_f32_neg_bits(int32_t bits) { return (int32_t)((uint32_t)bits ^ 0x80000000U); }
int32_t r4_f32_abs_bits(int32_t bits) { return (int32_t)((uint32_t)bits & 0x7FFFFFFFU); }
int32_t r4_f32_floor_bits(int32_t bits) {
    float f = 0.0f;
    uint32_t u = (uint32_t)bits;
    memcpy(&f, &u, sizeof(f));
    float r = (float)r4sc_f64_floor_v((double)f);
    memcpy(&u, &r, sizeof(u));
    return (int32_t)u;
}
int32_t r4_f32_ceil_bits(int32_t bits) {
    float f = 0.0f;
    uint32_t u = (uint32_t)bits;
    memcpy(&f, &u, sizeof(f));
    float r = (float)r4sc_f64_ceil_v((double)f);
    memcpy(&u, &r, sizeof(u));
    return (int32_t)u;
}
int32_t r4_f32_round_bits(int32_t bits) {
    float f = 0.0f;
    uint32_t u = (uint32_t)bits;
    memcpy(&f, &u, sizeof(f));
    float r = (float)r4sc_f64_round_v((double)f);
    memcpy(&u, &r, sizeof(u));
    return (int32_t)u;
}

int32_t r4_f64_from_u64(int32_t u64_h) {
    return r4sc_f64_alloc((double)r4sc_u64_bits(u64_h));
}

int32_t r4_f64_to_u64(int32_t f64_h) {
    double v = r4sc_f64_get(f64_h);
    if (r4sc_f64_is_nan(v) || v <= 0.0) return r4sc_u64_alloc(0ULL);
    if (v >= r4sc_f64_from_bits(0x43F0000000000000ULL)) return r4sc_u64_alloc(0xFFFFFFFFFFFFFFFFULL);
    return r4sc_u64_alloc((uint64_t)v);
}

int32_t r4_f32_from_u64_bits(int32_t u64_h) {
    float f = (float)r4sc_u64_bits(u64_h);
    uint32_t u = 0U;
    memcpy(&u, &f, sizeof(u));
    return (int32_t)u;
}

int32_t r4_f32_to_u64(int32_t f32_bits) {
    float f = 0.0f;
    uint32_t u = (uint32_t)f32_bits;
    memcpy(&f, &u, sizeof(f));
    if ((u & 0x7FFFFFFFU) > 0x7F800000U || f <= 0.0f) return r4sc_u64_alloc(0ULL);
    float lim = 0.0f;
    uint32_t lim_u = 0x5F800000U;
    memcpy(&lim, &lim_u, sizeof(lim));
    if (f >= lim) return r4sc_u64_alloc(0xFFFFFFFFFFFFFFFFULL);
    return r4sc_u64_alloc((uint64_t)f);
}
