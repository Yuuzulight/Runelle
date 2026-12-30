#define _POSIX_C_SOURCE 200809L
#include <limits.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/resource.h>
#include <time.h>

#define MAX_FUEL 10000U
#define MAX_REPEAT 10000
#define FAULT_OVERFLOW 2147483648LL
#define FAULT_DIVISION 2147483649LL
#define FAULT_LIMIT    2147483650LL
#define FAULT_BOUNDS   2147483651LL

#define UNLIKELY(x) __builtin_expect(!!(x), 0)

typedef struct {
  int64_t result;
  uint64_t remaining;
} observation;

typedef struct {
  uint32_t fuel;
  const uint8_t *frame;
  int32_t len;
  int fault;
  int64_t fault_code;
} ctx_t;

static inline int32_t fail(ctx_t *c, int64_t code) {
  c->fault = 1;
  c->fault_code = code;
  return 0;
}

static inline int charge(ctx_t *c, uint32_t n) {
  if (UNLIKELY(c->fuel < n)) {
    c->fuel = 0;
    fail(c, FAULT_LIMIT);
    return 0;
  }
  c->fuel -= n;
  return 1;
}

static inline int32_t c_add(ctx_t *c, int32_t a, int32_t b) {
  int32_t r = 0;
  if (UNLIKELY(__builtin_add_overflow(a, b, &r))) return fail(c, FAULT_OVERFLOW);
  return r;
}

static inline int32_t c_sub(ctx_t *c, int32_t a, int32_t b) {
  int32_t r = 0;
  if (UNLIKELY(__builtin_sub_overflow(a, b, &r))) return fail(c, FAULT_OVERFLOW);
  return r;
}

static inline int32_t c_mul(ctx_t *c, int32_t a, int32_t b) {
  int32_t r = 0;
  if (UNLIKELY(__builtin_mul_overflow(a, b, &r))) return fail(c, FAULT_OVERFLOW);
  return r;
}

static inline int32_t c_div(ctx_t *c, int32_t a, int32_t b) {
  if (UNLIKELY(b == 0)) return fail(c, FAULT_DIVISION);
  if (UNLIKELY(b == -1 && a == INT32_MIN)) return fail(c, FAULT_OVERFLOW);
  return a / b;
}

static inline int32_t c_byte(ctx_t *c, int32_t idx) {
  if (UNLIKELY(idx < 0 || idx >= c->len)) return fail(c, FAULT_BOUNDS);
  return (int32_t)c->frame[8 + idx];
}

/* ========================================================================
 * Workload 1: Equivalent checked C for stdlib/csv.runelle (12 frames)
 * Exact AST fuel accounting matching Runelle evaluator & module-bytes IR.
 * ======================================================================== */

static int32_t csv_init_fn(ctx_t *c) {
  return charge(c, 1) ? 0 : 0;
}

static int32_t csv_plain(ctx_t *c, int32_t s, int32_t b) {
  if (!charge(c, 4)) return 0;
  if (b == 44) return charge(c, 1) ? 0 : 0;
  if (!charge(c, 4)) return 0;
  if (b == 13) return charge(c, 1) ? 4 : 0;
  if (!charge(c, 4)) return 0;
  if (b == 34) {
    if (!charge(c, 4)) return 0;
    if (s == 0) return charge(c, 1) ? 2 : 0;
    return charge(c, 1) ? -1 : 0;
  }
  if (!charge(c, 4)) return 0;
  if (b < 32) return charge(c, 1) ? -1 : 0;
  if (!charge(c, 4)) return 0;
  if (b < 127) return charge(c, 1) ? 1 : 0;
  return charge(c, 1) ? -1 : 0;
}

static int32_t csv_quoted(ctx_t *c, int32_t b) {
  if (!charge(c, 4)) return 0;
  if (b == 34) return charge(c, 1) ? 3 : 0;
  if (!charge(c, 4)) return 0;
  if (b < 32) {
    if (!charge(c, 4)) return 0;
    if (b == 13) return charge(c, 1) ? 2 : 0;
    if (!charge(c, 4)) return 0;
    if (b == 10) return charge(c, 1) ? 2 : 0;
    return charge(c, 1) ? -1 : 0;
  }
  if (!charge(c, 4)) return 0;
  if (b < 127) return charge(c, 1) ? 2 : 0;
  return charge(c, 1) ? -1 : 0;
}

static int32_t csv_after_quote(ctx_t *c, int32_t b) {
  if (!charge(c, 4)) return 0;
  if (b == 34) return charge(c, 1) ? 2 : 0;
  if (!charge(c, 4)) return 0;
  if (b == 44) return charge(c, 1) ? 0 : 0;
  if (!charge(c, 4)) return 0;
  if (b == 13) return charge(c, 1) ? 4 : 0;
  return charge(c, 1) ? -1 : 0;
}

static int32_t csv_step_fn(ctx_t *c, int32_t s, int32_t b) {
  if (!charge(c, 4)) return 0;
  if (s < 0) return charge(c, 1) ? -1 : 0;
  if (!charge(c, 4)) return 0;
  if (s < 2) {
    if (!charge(c, 3)) return 0;
    return csv_plain(c, s, b);
  }
  if (!charge(c, 4)) return 0;
  if (s == 2) {
    if (!charge(c, 2)) return 0;
    return csv_quoted(c, b);
  }
  if (!charge(c, 4)) return 0;
  if (s == 3) {
    if (!charge(c, 2)) return 0;
    return csv_after_quote(c, b);
  }
  if (!charge(c, 4)) return 0;
  if (s == 4) {
    if (!charge(c, 4)) return 0;
    if (b == 10) return charge(c, 1) ? 0 : 0;
    return charge(c, 1) ? -1 : 0;
  }
  return charge(c, 1) ? -1 : 0;
}

static int32_t csv_finish_fn(ctx_t *c, int32_t s) {
  if (!charge(c, 4)) return 0;
  if (s == 0) return charge(c, 1) ? 1 : 0;
  if (!charge(c, 4)) return 0;
  if (s == 1) return charge(c, 1) ? 1 : 0;
  if (!charge(c, 3)) return 0;
  return s == 3 ? 1 : 0;
}

static int32_t csv_field_break_fn(ctx_t *c, int32_t s, int32_t b) {
  if (!charge(c, 4)) return 0;
  if (b == 44) {
    if (!charge(c, 4)) return 0;
    if (s == 0) return charge(c, 1) ? 1 : 0;
    if (!charge(c, 4)) return 0;
    if (s == 1) return charge(c, 1) ? 1 : 0;
    if (!charge(c, 3)) return 0;
    return s == 3 ? 1 : 0;
  }
  return charge(c, 1) ? 0 : 0;
}

static int32_t csv_record_break_fn(ctx_t *c, int32_t s, int32_t b) {
  if (!charge(c, 4)) return 0;
  if (s == 4) {
    if (!charge(c, 3)) return 0;
    return b == 10 ? 1 : 0;
  }
  return charge(c, 1) ? 0 : 0;
}

static int32_t csv_pack(ctx_t *c, int32_t st, int32_t breaks) {
  if (!charge(c, 4)) return 0;
  int32_t m = c_mul(c, st, 1000);
  if (c->fault) return 0;
  if (!charge(c, 1)) return 0;
  return c_add(c, m, breaks);
}

static int32_t csv_entry_step(ctx_t *c, int32_t acc, int32_t i) {
  if (!charge(c, 4)) return 0;
  if (acc < 0) return charge(c, 1) ? acc : 0;
  if (!charge(c, 6)) return 0;
  int32_t st1 = c_div(c, acc, 1000);
  if (c->fault) return 0;
  if (!charge(c, 3)) return 0;
  int32_t b1 = c_byte(c, i);
  if (c->fault) return 0;
  int32_t ns1 = csv_step_fn(c, st1, b1);
  if (c->fault) return 0;
  if (!charge(c, 1)) return 0;
  if (ns1 < 0) return charge(c, 1) ? -1 : 0;

  if (!charge(c, 5)) return 0;
  int32_t st2 = c_div(c, acc, 1000);
  if (c->fault) return 0;
  if (!charge(c, 3)) return 0;
  int32_t b2 = c_byte(c, i);
  if (c->fault) return 0;
  int32_t ns2 = csv_step_fn(c, st2, b2);
  if (c->fault) return 0;

  if (!charge(c, 7)) return 0;
  int32_t st3 = c_div(c, acc, 1000);
  if (c->fault) return 0;
  if (!charge(c, 1)) return 0;
  int32_t m3 = c_mul(c, st3, 1000);
  if (c->fault) return 0;
  int32_t rem3 = c_sub(c, acc, m3);
  if (c->fault) return 0;

  if (!charge(c, 5)) return 0;
  int32_t st4 = c_div(c, acc, 1000);
  if (c->fault) return 0;
  if (!charge(c, 3)) return 0;
  int32_t b4 = c_byte(c, i);
  if (c->fault) return 0;
  int32_t fb = csv_field_break_fn(c, st4, b4);
  if (c->fault) return 0;

  int32_t delta = 0;
  if (fb) {
    if (!charge(c, 1)) return 0;
    delta = 1;
  } else {
    if (!charge(c, 5)) return 0;
    int32_t st5 = c_div(c, acc, 1000);
    if (c->fault) return 0;
    if (!charge(c, 3)) return 0;
    int32_t b5 = c_byte(c, i);
    if (c->fault) return 0;
    int32_t rb = csv_record_break_fn(c, st5, b5);
    if (c->fault) return 0;
    if (!charge(c, 1)) return 0;
    delta = rb ? 10 : 0;
  }
  int32_t nb = c_add(c, rem3, delta);
  if (c->fault) return 0;
  return csv_pack(c, ns2, nb);
}

static int32_t csv_entry_finish(ctx_t *c, int32_t final_state) {
  if (!charge(c, 4)) return 0;
  if (final_state < 0) return charge(c, 1) ? -1 : 0;
  if (!charge(c, 5)) return 0;
  int32_t st1 = c_div(c, final_state, 1000);
  if (c->fault) return 0;
  int32_t ok = csv_finish_fn(c, st1);
  if (c->fault) return 0;
  if (ok) {
    if (!charge(c, 6)) return 0;
    int32_t st2 = c_div(c, final_state, 1000);
    if (c->fault) return 0;
    if (!charge(c, 1)) return 0;
    int32_t m2 = c_mul(c, st2, 1000);
    if (c->fault) return 0;
    return c_sub(c, final_state, m2);
  }
  return charge(c, 1) ? -2 : 0;
}

static observation run_csv(uint32_t fuel, const uint8_t *frame) {
  observation o;
  if (UNLIKELY(fuel > MAX_FUEL)) {
    o.result = FAULT_LIMIT;
    o.remaining = 0;
    return o;
  }
  int32_t len = 0;
  memcpy(&len, frame + 4, 4);
  ctx_t ctx = { fuel, frame, len, 0, 0 };
  int32_t res = 0;
  if (charge(&ctx, 6)) {
    int32_t s0 = csv_init_fn(&ctx);
    if (!ctx.fault && charge(&ctx, 1)) {
      int32_t acc = csv_pack(&ctx, s0, 0);
      if (!ctx.fault) {
        if (UNLIKELY(len < 0 || len > MAX_REPEAT)) {
          fail(&ctx, FAULT_LIMIT);
        } else {
          for (int32_t i = 0; i < len; i++) {
            acc = csv_entry_step(&ctx, acc, i);
            if (ctx.fault) break;
          }
          if (!ctx.fault) res = csv_entry_finish(&ctx, acc);
        }
      }
    }
  }
  o.result = ctx.fault ? ctx.fault_code : (int64_t)res;
  o.remaining = (uint64_t)ctx.fuel;
  return o;
}

/* ========================================================================
 * Workload 2: Equivalent checked C for stdlib/utf8.runelle (6 frames)
 * ======================================================================== */

static int32_t utf8_init_fn(ctx_t *c) {
  return charge(c, 1) ? 0 : 0;
}

static int32_t utf8_lead(ctx_t *c, int32_t b) {
  if (!charge(c, 4)) return 0;
  if (b < 128) {
    if (!charge(c, 4)) return 0;
    if (b < 0) return charge(c, 1) ? -1 : 0;
    return charge(c, 1) ? 0 : 0;
  }
  if (!charge(c, 4)) return 0;
  if (b < 194) return charge(c, 1) ? -1 : 0;
  if (!charge(c, 4)) return 0;
  if (b < 224) return charge(c, 1) ? 1 : 0;
  if (!charge(c, 4)) return 0;
  if (b < 240) {
    if (!charge(c, 4)) return 0;
    if (b == 224) return charge(c, 1) ? 4 : 0;
    if (!charge(c, 4)) return 0;
    if (b == 237) return charge(c, 1) ? 5 : 0;
    return charge(c, 1) ? 2 : 0;
  }
  if (!charge(c, 4)) return 0;
  if (b < 245) {
    if (!charge(c, 4)) return 0;
    if (b == 240) return charge(c, 1) ? 6 : 0;
    if (!charge(c, 4)) return 0;
    if (b == 244) return charge(c, 1) ? 7 : 0;
    return charge(c, 1) ? 3 : 0;
  }
  return charge(c, 1) ? -1 : 0;
}

static int32_t utf8_step_fn(ctx_t *c, int32_t s, int32_t b) {
  if (!charge(c, 4)) return 0;
  if (s == 0) {
    if (!charge(c, 2)) return 0;
    return utf8_lead(c, b);
  }
  if (!charge(c, 4)) return 0;
  if (s < 1) return charge(c, 1) ? -1 : 0;
  if (!charge(c, 4)) return 0;
  if (b < 128) return charge(c, 1) ? -1 : 0;
  if (!charge(c, 4)) return 0;
  if (191 < b) return charge(c, 1) ? -1 : 0;
  if (!charge(c, 4)) return 0;
  if (s < 4) {
    if (!charge(c, 3)) return 0;
    return c_sub(c, s, 1);
  }
  if (!charge(c, 4)) return 0;
  if (s == 4) {
    if (!charge(c, 4)) return 0;
    if (b < 160) return charge(c, 1) ? -1 : 0;
    return charge(c, 1) ? 1 : 0;
  }
  if (!charge(c, 4)) return 0;
  if (s == 5) {
    if (!charge(c, 4)) return 0;
    if (159 < b) return charge(c, 1) ? -1 : 0;
    return charge(c, 1) ? 1 : 0;
  }
  if (!charge(c, 4)) return 0;
  if (s == 6) {
    if (!charge(c, 4)) return 0;
    if (b < 144) return charge(c, 1) ? -1 : 0;
    return charge(c, 1) ? 2 : 0;
  }
  if (!charge(c, 4)) return 0;
  if (s == 7) {
    if (!charge(c, 4)) return 0;
    if (143 < b) return charge(c, 1) ? -1 : 0;
    return charge(c, 1) ? 2 : 0;
  }
  return charge(c, 1) ? -1 : 0;
}

static int32_t utf8_finish_fn(ctx_t *c, int32_t s) {
  if (!charge(c, 3)) return 0;
  return s == 0 ? 1 : 0;
}

static int32_t utf8_entry_step(ctx_t *c, int32_t state, int32_t i) {
  if (!charge(c, 4)) return 0;
  if (state < 0) return charge(c, 1) ? state : 0;
  if (!charge(c, 5)) return 0;
  int32_t b = c_byte(c, i);
  if (c->fault) return 0;
  return utf8_step_fn(c, state, b);
}

static observation run_utf8(uint32_t fuel, const uint8_t *frame) {
  observation o;
  if (UNLIKELY(fuel > MAX_FUEL)) {
    o.result = FAULT_LIMIT;
    o.remaining = 0;
    return o;
  }
  int32_t len = 0;
  memcpy(&len, frame + 4, 4);
  ctx_t ctx = { fuel, frame, len, 0, 0 };
  int32_t res = 0;
  if (charge(&ctx, 5)) {
    int32_t st = utf8_init_fn(&ctx);
    if (!ctx.fault) {
      if (UNLIKELY(len < 0 || len > MAX_REPEAT)) {
        fail(&ctx, FAULT_LIMIT);
      } else {
        for (int32_t i = 0; i < len; i++) {
          st = utf8_entry_step(&ctx, st, i);
          if (ctx.fault) break;
        }
        if (!ctx.fault) res = utf8_finish_fn(&ctx, st);
      }
    }
  }
  o.result = ctx.fault ? ctx.fault_code : (int64_t)res;
  o.remaining = (uint64_t)ctx.fuel;
  return o;
}

/* ========================================================================
 * Workload 3: Equivalent checked C for stdlib/math.runelle + stdlib/signed.runelle
 * (35 frames, extended profile flat-struct SROA + nested multi-repeat)
 * ======================================================================== */

typedef struct { int32_t a; int32_t b; } pair_t;
typedef struct { int32_t acc; int32_t base; int32_t exp; } pow_state_t;
typedef struct { int32_t low; int32_t high; int32_t target; } sqrt_state_t;
typedef struct { int32_t rest; int32_t count; } width_t;
typedef struct { int32_t val; int32_t hash; } fmt_state_t;

static int32_t m_trap_limit(ctx_t *c) {
  if (!charge(c, 3)) return 0;
  /* repeat(-1, 0, trapStep) faults Limit while PRESERVING remaining fuel! */
  return fail(c, FAULT_LIMIT);
}

static int32_t m_min(ctx_t *c, int32_t a, int32_t b) {
  if (!charge(c, 4)) return 0;
  if (a < b) return charge(c, 1) ? a : 0;
  return charge(c, 1) ? b : 0;
}

static int32_t m_abs(ctx_t *c, int32_t x) {
  if (!charge(c, 4)) return 0;
  if (x < 0) {
    if (!charge(c, 3)) return 0;
    return c_sub(c, 0, x);
  }
  return charge(c, 1) ? x : 0;
}

static int32_t m_neg_abs(ctx_t *c, int32_t x) {
  if (!charge(c, 4)) return 0;
  if (x < 0) return charge(c, 1) ? x : 0;
  if (!charge(c, 3)) return 0;
  return c_sub(c, 0, x);
}

static int32_t m_rem(ctx_t *c, int32_t a, int32_t b) {
  if (!charge(c, 4)) return 0;
  if (b == -1) return charge(c, 1) ? 0 : 0;
  if (!charge(c, 6)) return 0;
  int32_t q = c_div(c, a, b);
  if (c->fault) return 0;
  if (!charge(c, 1)) return 0;
  int32_t p = c_mul(c, q, b);
  if (c->fault) return 0;
  return c_sub(c, a, p);
}

static pair_t m_gcd_step(ctx_t *c, pair_t p) {
  if (!charge(c, 5)) return p;
  if (p.b == 0) {
    charge(c, 1);
    return p;
  }
  if (!charge(c, 8)) return p;
  int32_t r = m_rem(c, p.a, p.b);
  if (c->fault) return p;
  pair_t next = { p.b, r };
  return next;
}

static int32_t m_gcd(ctx_t *c, int32_t a, int32_t b) {
  if (!charge(c, 8)) return 0;
  int32_t na = m_neg_abs(c, a);
  if (c->fault) return 0;
  if (!charge(c, 2)) return 0;
  int32_t nb = m_neg_abs(c, b);
  if (c->fault) return 0;
  pair_t p = { na, nb };
  for (int i = 0; i < 48; i++) {
    p = m_gcd_step(c, p);
    if (c->fault) return 0;
  }
  return c_sub(c, 0, p.a);
}

static int32_t m_lcm(ctx_t *c, int32_t a, int32_t b) {
  if (!charge(c, 4)) return 0;
  if (a == 0) return charge(c, 1) ? 0 : 0;
  if (!charge(c, 4)) return 0;
  if (b == 0) return charge(c, 1) ? 0 : 0;
  if (!charge(c, 4)) return 0;
  int32_t aa = m_abs(c, a);
  if (c->fault) return 0;
  if (!charge(c, 3)) return 0;
  int32_t g = m_gcd(c, a, b);
  if (c->fault) return 0;
  int32_t q = c_div(c, aa, g);
  if (c->fault) return 0;
  if (!charge(c, 2)) return 0;
  int32_t ab = m_abs(c, b);
  if (c->fault) return 0;
  return c_mul(c, q, ab);
}

static int32_t m_is_odd(ctx_t *c, int32_t n) {
  if (!charge(c, 5)) return 0;
  int32_t r = m_rem(c, n, 2);
  if (c->fault) return 0;
  if (!charge(c, 1)) return 0;
  return r != 0 ? 1 : 0;
}

static pow_state_t m_pow_step(ctx_t *c, pow_state_t s) {
  if (!charge(c, 5)) return s;
  if (s.exp == 0) {
    charge(c, 1);
    return s;
  }
  if (!charge(c, 4)) return s;
  int32_t odd = m_is_odd(c, s.exp);
  if (c->fault) return s;
  if (odd) {
    if (!charge(c, 5)) return s;
    if (s.exp == 1) {
      if (!charge(c, 6)) return s;
      int32_t na = c_mul(c, s.acc, s.base);
      if (c->fault) return s;
      if (!charge(c, 3)) return s;
      pow_state_t out = { na, s.base, 0 };
      return out;
    }
    if (!charge(c, 6)) return s;
    int32_t na = c_mul(c, s.acc, s.base);
    if (c->fault) return s;
    if (!charge(c, 5)) return s;
    int32_t nb = c_mul(c, s.base, s.base);
    if (c->fault) return s;
    if (!charge(c, 4)) return s;
    int32_t ne = c_div(c, s.exp, 2);
    if (c->fault) return s;
    pow_state_t out = { na, nb, ne };
    return out;
  }
  if (!charge(c, 8)) return s;
  int32_t nb = c_mul(c, s.base, s.base);
  if (c->fault) return s;
  if (!charge(c, 4)) return s;
  int32_t ne = c_div(c, s.exp, 2);
  if (c->fault) return s;
  pow_state_t out = { s.acc, nb, ne };
  return out;
}

static int32_t m_pow(ctx_t *c, int32_t base, int32_t exp) {
  if (!charge(c, 4)) return 0;
  if (exp < 0) {
    if (!charge(c, 3)) return 0;
    return c_div(c, 1, 0);
  }
  if (!charge(c, 4)) return 0;
  if (exp == 0) return charge(c, 1) ? 1 : 0;
  if (!charge(c, 4)) return 0;
  if (base == 0) return charge(c, 1) ? 0 : 0;
  if (!charge(c, 4)) return 0;
  if (base == 1) return charge(c, 1) ? 1 : 0;
  if (!charge(c, 4)) return 0;
  if (base == -1) {
    if (!charge(c, 3)) return 0;
    int32_t odd = m_is_odd(c, exp);
    if (c->fault) return 0;
    if (!charge(c, 1)) return 0;
    return odd ? -1 : 1;
  }
  if (!charge(c, 7)) return 0;
  pow_state_t st = { 1, base, exp };
  for (int i = 0; i < 32; i++) {
    st = m_pow_step(c, st);
    if (c->fault) return 0;
  }
  return st.acc;
}

static inline int32_t m_sqrt_mid(ctx_t *c, sqrt_state_t s) {
  if (!charge(c, 9)) return 0;
  int32_t diff = c_sub(c, s.high, s.low);
  if (c->fault) return 0;
  if (!charge(c, 1)) return 0;
  int32_t half = c_div(c, diff, 2);
  if (c->fault) return 0;
  return c_add(c, s.low, half);
}

static sqrt_state_t m_sqrt_step(ctx_t *c, sqrt_state_t s) {
  if (!charge(c, 6)) return s;
  if (s.high < s.low) {
    charge(c, 1);
    return s;
  }
  if (!charge(c, 5)) return s;
  int32_t m1 = m_sqrt_mid(c, s);
  if (c->fault) return s;
  int32_t m2 = m_sqrt_mid(c, s);
  if (c->fault) return s;
  int32_t sq = c_mul(c, m1, m2);
  if (c->fault) return s;
  if (s.target < sq) {
    if (!charge(c, 4)) return s;
    int32_t m3 = m_sqrt_mid(c, s);
    if (c->fault) return s;
    if (!charge(c, 1)) return s;
    int32_t nh = c_sub(c, m3, 1);
    if (c->fault) return s;
    if (!charge(c, 2)) return s;
    sqrt_state_t out = { s.low, nh, s.target };
    return out;
  }
  if (!charge(c, 2)) return s;
  int32_t m3 = m_sqrt_mid(c, s);
  if (c->fault) return s;
  if (!charge(c, 1)) return s;
  int32_t nl = c_add(c, m3, 1);
  if (c->fault) return s;
  if (!charge(c, 4)) return s;
  sqrt_state_t out = { nl, s.high, s.target };
  return out;
}

static int32_t m_isqrt(ctx_t *c, int32_t n) {
  if (!charge(c, 4)) return 0;
  if (n < 0) {
    if (!charge(c, 3)) return 0;
    return c_div(c, 1, 0);
  }
  if (!charge(c, 4)) return 0;
  if (n < 2) return charge(c, 1) ? n : 0;
  if (!charge(c, 8)) return 0;
  int32_t hi = m_min(c, n, 46340);
  if (c->fault) return 0;
  if (!charge(c, 1)) return 0;
  sqrt_state_t st = { 1, hi, n };
  for (int i = 0; i < 18; i++) {
    st = m_sqrt_step(c, st);
    if (c->fault) return 0;
  }
  return st.high;
}

static int32_t m_scale_factor(ctx_t *c, int32_t scale) {
  static const int32_t pow10[9] = {
    1, 10, 100, 1000, 10000, 100000, 1000000, 10000000, 100000000
  };
  if (!charge(c, 4)) return 0;
  if (scale < 0) {
    if (!charge(c, 1)) return 0;
    return m_trap_limit(c);
  }
  if (!charge(c, 4)) return 0;
  if (9 < scale) {
    if (!charge(c, 1)) return 0;
    return m_trap_limit(c);
  }
  for (int32_t k = 0; k < 9; k++) {
    if (!charge(c, 4)) return 0;
    if (scale == k) return charge(c, 1) ? pow10[k] : 0;
  }
  return charge(c, 1) ? 1000000000 : 0;
}

static int32_t m_fixed_mul(ctx_t *c, int32_t a, int32_t b, int32_t scale) {
  if (!charge(c, 4)) return 0;
  int32_t p = c_mul(c, a, b);
  if (c->fault) return 0;
  if (!charge(c, 2)) return 0;
  int32_t sf = m_scale_factor(c, scale);
  if (c->fault) return 0;
  return c_div(c, p, sf);
}

static width_t s_advance(ctx_t *c, width_t w) {
  if (!charge(c, 5)) return w;
  if (w.rest == 0) {
    charge(c, 1);
    return w;
  }
  if (!charge(c, 5)) return w;
  int32_t nr = c_div(c, w.rest, 10);
  if (c->fault) return w;
  if (!charge(c, 4)) return w;
  int32_t nc = c_add(c, w.count, 1);
  if (c->fault) return w;
  width_t out = { nr, nc };
  return out;
}

static int32_t s_decimal_width(ctx_t *c, int32_t x) {
  if (!charge(c, 4)) return 0;
  if (x == 0) return charge(c, 1) ? 1 : 0;
  if (!charge(c, 9)) return 0;
  if (!charge(c, 1)) return 0;
  width_t w = { x, x < 0 ? 1 : 0 };
  for (int i = 0; i < 10; i++) {
    w = s_advance(c, w);
    if (c->fault) return 0;
  }
  return w.count;
}

static int32_t b_in_range(ctx_t *c, int32_t x, int32_t low, int32_t high) {
  if (!charge(c, 4)) return 0;
  if (x < low) return charge(c, 1) ? 0 : 0;
  if (!charge(c, 3)) return 0;
  return x < high ? 1 : 0;
}

static int32_t b_valid_index(ctx_t *c, int32_t i, int32_t size) {
  if (!charge(c, 4)) return 0;
  return b_in_range(c, i, 0, size);
}

static int32_t sc_absolute(ctx_t *c, int32_t x) {
  if (!charge(c, 4)) return 0;
  if (x < 0) {
    if (!charge(c, 3)) return 0;
    return c_sub(c, 0, x);
  }
  return charge(c, 1) ? x : 0;
}

static int32_t sc_remainder(ctx_t *c, int32_t x, int32_t y) {
  if (!charge(c, 6)) return 0;
  int32_t q = c_div(c, x, y);
  if (c->fault) return 0;
  if (!charge(c, 1)) return 0;
  int32_t p = c_mul(c, q, y);
  if (c->fault) return 0;
  return c_sub(c, x, p);
}

static int32_t s_shift(ctx_t *c, int32_t x) {
  if (!charge(c, 3)) return 0;
  return c_div(c, x, 10);
}

static int32_t s_sign_at(ctx_t *c, int32_t x, int32_t i) {
  if (!charge(c, 4)) return 0;
  if (i == 0) {
    if (!charge(c, 3)) return 0;
    return x < 0 ? 1 : 0;
  }
  return charge(c, 1) ? 0 : 0;
}

static int32_t s_at(ctx_t *c, int32_t x, int32_t i, int32_t width) {
  if (!charge(c, 4)) return 0;
  int32_t ok = b_valid_index(c, i, width);
  if (c->fault) return 0;
  if (!ok) return charge(c, 1) ? -1 : 0;
  if (!charge(c, 4)) return 0;
  int32_t neg = s_sign_at(c, x, i);
  if (c->fault) return 0;
  if (neg) return charge(c, 1) ? 45 : 0;
  if (!charge(c, 9)) return 0;
  int32_t t1 = c_sub(c, width, 1);
  if (c->fault) return 0;
  if (!charge(c, 1)) return 0;
  int32_t cnt = c_sub(c, t1, i);
  if (c->fault) return 0;
  if (!charge(c, 1)) return 0;
  if (UNLIKELY(cnt < 0 || cnt > MAX_REPEAT)) return fail(c, FAULT_LIMIT);
  int32_t v = x;
  for (int32_t k = 0; k < cnt; k++) {
    v = s_shift(c, v);
    if (c->fault) return 0;
  }
  if (!charge(c, 1)) return 0;
  int32_t r = sc_remainder(c, v, 10);
  if (c->fault) return 0;
  int32_t a = sc_absolute(c, r);
  if (c->fault) return 0;
  return c_add(c, 48, a);
}

static int32_t s_decimal_byte(ctx_t *c, int32_t x, int32_t i) {
  if (!charge(c, 5)) return 0;
  int32_t w = s_decimal_width(c, x);
  if (c->fault) return 0;
  return s_at(c, x, i, w);
}

static int32_t md_hi32(ctx_t *c, int32_t b3) {
  if (!charge(c, 4)) return 0;
  if (b3 < 128) {
    if (!charge(c, 3)) return 0;
    return c_mul(c, b3, 16777216);
  }
  if (!charge(c, 4)) return 0;
  int32_t d = c_sub(c, b3, 256);
  if (c->fault) return 0;
  if (!charge(c, 1)) return 0;
  return c_mul(c, d, 16777216);
}

static int32_t md_i32le(ctx_t *c, int32_t off) {
  if (!charge(c, 7)) return 0;
  int32_t o3 = c_add(c, off, 3);
  if (c->fault) return 0;
  int32_t b3 = c_byte(c, o3);
  if (c->fault) return 0;
  int32_t h = md_hi32(c, b3);
  if (c->fault) return 0;

  if (!charge(c, 4)) return 0;
  int32_t b0 = c_byte(c, off);
  if (c->fault) return 0;

  if (!charge(c, 7)) return 0;
  int32_t o1 = c_add(c, off, 1);
  if (c->fault) return 0;
  int32_t b1 = c_byte(c, o1);
  if (c->fault) return 0;
  if (!charge(c, 1)) return 0;
  int32_t m1 = c_mul(c, b1, 256);
  if (c->fault) return 0;

  if (!charge(c, 6)) return 0;
  int32_t o2 = c_add(c, off, 2);
  if (c->fault) return 0;
  int32_t b2 = c_byte(c, o2);
  if (c->fault) return 0;
  if (!charge(c, 1)) return 0;
  int32_t m2 = c_mul(c, b2, 65536);
  if (c->fault) return 0;

  int32_t s12 = c_add(c, m1, m2);
  if (c->fault) return 0;
  int32_t s012 = c_add(c, b0, s12);
  if (c->fault) return 0;
  return c_add(c, h, s012);
}

static fmt_state_t md_fmt_step(ctx_t *c, fmt_state_t st, int32_t i) {
  if (!charge(c, 9)) return st;
  int32_t rh = m_rem(c, st.hash, 65521);
  if (c->fault) return st;
  if (!charge(c, 1)) return st;
  int32_t m = c_mul(c, rh, 131);
  if (c->fault) return st;
  if (!charge(c, 4)) return st;
  int32_t db = s_decimal_byte(c, st.val, i);
  if (c->fault) return st;
  int32_t nh = c_add(c, m, db);
  if (c->fault) return st;
  fmt_state_t out = { st.val, nh };
  return out;
}

static int32_t md_format_decimal(ctx_t *c, int32_t x) {
  if (!charge(c, 4)) return 0;
  int32_t cnt = s_decimal_width(c, x);
  if (c->fault) return 0;
  if (!charge(c, 3)) return 0;
  if (UNLIKELY(cnt < 0 || cnt > MAX_REPEAT)) return fail(c, FAULT_LIMIT);
  fmt_state_t st = { x, 0 };
  for (int32_t i = 0; i < cnt; i++) {
    st = md_fmt_step(c, st, i);
    if (c->fault) return 0;
  }
  return st.hash;
}

static int32_t md_dispatch(ctx_t *c, int32_t op, int32_t a, int32_t b, int32_t cc) {
  if (!charge(c, 4)) return 0;
  if (op == 0) { if (!charge(c, 3)) return 0; return m_gcd(c, a, b); }
  if (!charge(c, 4)) return 0;
  if (op == 1) { if (!charge(c, 3)) return 0; return m_pow(c, a, b); }
  if (!charge(c, 4)) return 0;
  if (op == 2) { if (!charge(c, 2)) return 0; return m_isqrt(c, a); }
  if (!charge(c, 4)) return 0;
  if (op == 3) { if (!charge(c, 3)) return 0; return m_lcm(c, a, b); }
  if (!charge(c, 4)) return 0;
  if (op == 4) { if (!charge(c, 4)) return 0; return m_fixed_mul(c, a, b, cc); }
  if (!charge(c, 4)) return 0;
  if (op == 5) { if (!charge(c, 2)) return 0; return s_decimal_width(c, a); }
  if (!charge(c, 4)) return 0;
  if (op == 6) { if (!charge(c, 3)) return 0; return s_decimal_byte(c, a, b); }
  if (!charge(c, 4)) return 0;
  if (op == 7) { if (!charge(c, 2)) return 0; return md_format_decimal(c, a); }
  return charge(c, 1) ? -1 : 0;
}

static int32_t md_mix(ctx_t *c, int32_t acc, int32_t v) {
  if (!charge(c, 5)) return 0;
  int32_t ra = m_rem(c, acc, 65521);
  if (c->fault) return 0;
  if (!charge(c, 1)) return 0;
  int32_t m = c_mul(c, ra, 31);
  if (c->fault) return 0;
  if (!charge(c, 3)) return 0;
  int32_t rv = m_rem(c, v, 65521);
  if (c->fault) return 0;
  return c_add(c, m, rv);
}

static int32_t md_run_at(ctx_t *c, int32_t off) {
  if (!charge(c, 4)) return 0;
  int32_t op = c_byte(c, off);
  if (c->fault) return 0;
  if (!charge(c, 4)) return 0;
  int32_t o1 = c_add(c, off, 1);
  if (c->fault) return 0;
  int32_t a = md_i32le(c, o1);
  if (c->fault) return 0;
  if (!charge(c, 4)) return 0;
  int32_t o5 = c_add(c, off, 5);
  if (c->fault) return 0;
  int32_t b = md_i32le(c, o5);
  if (c->fault) return 0;
  if (!charge(c, 4)) return 0;
  int32_t o9 = c_add(c, off, 9);
  if (c->fault) return 0;
  int32_t cc = md_i32le(c, o9);
  if (c->fault) return 0;
  return md_dispatch(c, op, a, b, cc);
}

static int32_t md_fold_step(ctx_t *c, int32_t acc, int32_t idx) {
  if (!charge(c, 4)) return 0;
  if (idx == 0) {
    if (!charge(c, 6)) return 0;
    int32_t m = c_mul(c, idx, 13);
    if (c->fault) return 0;
    int32_t off = c_add(c, 1, m);
    if (c->fault) return 0;
    return md_run_at(c, off);
  }
  if (!charge(c, 8)) return 0;
  int32_t m = c_mul(c, idx, 13);
  if (c->fault) return 0;
  int32_t off = c_add(c, 1, m);
  if (c->fault) return 0;
  int32_t v = md_run_at(c, off);
  if (c->fault) return 0;
  return md_mix(c, acc, v);
}

static observation run_math(uint32_t fuel, const uint8_t *frame) {
  observation o;
  if (UNLIKELY(fuel > MAX_FUEL)) {
    o.result = FAULT_LIMIT;
    o.remaining = 0;
    return o;
  }
  int32_t len = 0;
  memcpy(&len, frame + 4, 4);
  ctx_t ctx = { fuel, frame, len, 0, 0 };
  int32_t acc = 0;
  if (charge(&ctx, 4)) {
    int32_t cnt = c_byte(&ctx, 0);
    if (!ctx.fault && charge(&ctx, 1)) {
      if (UNLIKELY(cnt < 0 || cnt > MAX_REPEAT)) {
        fail(&ctx, FAULT_LIMIT);
      } else {
        for (int32_t idx = 0; idx < cnt; idx++) {
          acc = md_fold_step(&ctx, acc, idx);
          if (ctx.fault) break;
        }
      }
    }
  }
  o.result = ctx.fault ? ctx.fault_code : (int64_t)acc;
  o.remaining = (uint64_t)ctx.fuel;
  return o;
}

/* ========================================================================
 * Shared benchmark host driver (hardware PROT_READ frames + VmHWM RSS)
 * ======================================================================== */

static uint64_t now_ns(void) {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return (uint64_t)ts.tv_sec * 1000000000ULL + (uint64_t)ts.tv_nsec;
}

static uint64_t mix64(uint64_t h, int64_t res, uint64_t rem) {
  h ^= (uint64_t)res + 0x9e3779b97f4a7c15ULL + (h << 6) + (h >> 2);
  h ^= rem + 0xbf58476d1ce4e5b9ULL + (h << 6) + (h >> 2);
  return h;
}

static int validate_frame_v1(const uint8_t *f) {
  uint32_t ver = 0;
  int32_t len = 0;
  memcpy(&ver, f, 4);
  memcpy(&len, f + 4, 4);
  if (ver != 1 || len < 0 || len > 256) return 0;
  for (int i = 8 + len; i < 264; i++) {
    if (f[i] != 0) return 0;
  }
  return 1;
}

int main(int argc, char **argv) {
  if (argc < 4 || argc > 5) {
    fprintf(stderr, "Usage: %s <csv|utf8|math> <batch.bin> <reps> [dump.bin]\n", argv[0]);
    return 2;
  }
  int wl = -1;
  if (strcmp(argv[1], "csv") == 0) wl = 0;
  else if (strcmp(argv[1], "utf8") == 0) wl = 1;
  else if (strcmp(argv[1], "math") == 0) wl = 2;
  else return 3;

  const char *batch_path = argv[2];
  uint32_t reps = (uint32_t)strtoul(argv[3], NULL, 10);
  const char *dump_path = argc == 5 ? argv[4] : NULL;
  if (reps == 0) return 4;

  FILE *fp = fopen(batch_path, "rb");
  if (!fp) return 5;
  uint32_t count = 0;
  if (fread(&count, 4, 1, fp) != 1 || count == 0) { fclose(fp); return 6; }

  uint32_t *fuels = malloc((size_t)count * sizeof(uint32_t));
  size_t frames_bytes = (size_t)count * 264;
  size_t mmap_bytes = (frames_bytes + 4095) & ~(size_t)4095;
  uint8_t *frames = mmap(NULL, mmap_bytes, PROT_READ | PROT_WRITE,
                         MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  observation *last_out = malloc((size_t)count * sizeof(observation));
  if (!fuels || frames == MAP_FAILED || !last_out) return 7;

  for (uint32_t i = 0; i < count; i++) {
    if (fread(&fuels[i], 4, 1, fp) != 1) return 8;
    if (fread(frames + (size_t)i * 264, 1, 264, fp) != 264) return 9;
    if (!validate_frame_v1(frames + (size_t)i * 264)) return 10;
  }
  fclose(fp);
  if (mprotect(frames, mmap_bytes, PROT_READ) != 0) return 11;

  uint64_t t0 = now_ns();
  uint64_t checksum = 0;
  if (wl == 0) {
    for (uint32_t i = 0; i < count; i++) {
      observation o = run_csv(fuels[i], frames + (size_t)i * 264);
      last_out[i] = o;
      checksum = mix64(checksum, o.result, o.remaining);
    }
  } else if (wl == 1) {
    for (uint32_t i = 0; i < count; i++) {
      observation o = run_utf8(fuels[i], frames + (size_t)i * 264);
      last_out[i] = o;
      checksum = mix64(checksum, o.result, o.remaining);
    }
  } else {
    for (uint32_t i = 0; i < count; i++) {
      observation o = run_math(fuels[i], frames + (size_t)i * 264);
      last_out[i] = o;
      checksum = mix64(checksum, o.result, o.remaining);
    }
  }
  uint64_t cold_ns = now_ns() - t0;

  uint64_t warm_sum = 0;
  uint64_t w0 = now_ns();
  if (wl == 0) {
    for (uint32_t r = 0; r < reps; r++) {
      for (uint32_t i = 0; i < count; i++) {
        observation o = run_csv(fuels[i], frames + (size_t)i * 264);
        warm_sum = mix64(warm_sum, o.result, o.remaining);
      }
    }
  } else if (wl == 1) {
    for (uint32_t r = 0; r < reps; r++) {
      for (uint32_t i = 0; i < count; i++) {
        observation o = run_utf8(fuels[i], frames + (size_t)i * 264);
        warm_sum = mix64(warm_sum, o.result, o.remaining);
      }
    }
  } else {
    for (uint32_t r = 0; r < reps; r++) {
      for (uint32_t i = 0; i < count; i++) {
        observation o = run_math(fuels[i], frames + (size_t)i * 264);
        warm_sum = mix64(warm_sum, o.result, o.remaining);
      }
    }
  }
  uint64_t warm_ns = now_ns() - w0;

  if (dump_path) {
    FILE *df = fopen(dump_path, "wb");
    if (!df) return 12;
    if (fwrite(last_out, sizeof(observation), count, df) != count) { fclose(df); return 13; }
    fclose(df);
  }

  FILE *sf = fopen("/proc/self/status", "r");
  long rss_kb = 0;
  if (sf) {
    char line[256];
    while (fgets(line, sizeof line, sf)) {
      if (strncmp(line, "VmHWM:", 6) == 0) {
        rss_kb = strtol(line + 6, NULL, 10);
        break;
      }
    }
    fclose(sf);
  }
  printf("{\"cold_ns\":%llu,\"warm_ns\":%llu,\"reps\":%u,\"count\":%u,"
         "\"checksum\":\"%016llx\",\"warm_checksum\":\"%016llx\",\"rss_kb\":%ld}\n",
         (unsigned long long)cold_ns,
         (unsigned long long)warm_ns,
         reps,
         count,
         (unsigned long long)checksum,
         (unsigned long long)warm_sum,
         rss_kb);

  munmap(frames, mmap_bytes);
  free(fuels);
  free(last_out);
  return 0;
}
