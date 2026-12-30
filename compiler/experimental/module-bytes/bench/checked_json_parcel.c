#define _POSIX_C_SOURCE 200809L
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/resource.h>
#include <time.h>

#define MAX_FUEL 10000U
#define MAX_REPEAT 10000U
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

static inline int fail(ctx_t *c, int64_t code) {
  c->fault = 1;
  c->fault_code = code;
  return 0;
}

static inline int charge(ctx_t *c, uint32_t n) {
  if (UNLIKELY(c->fuel < n)) {
    c->fuel = 0;
    return fail(c, FAULT_LIMIT);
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
 * Workload 1: Equivalent checked C for stdlib/json.runelle (31 functions)
 * Exact AST fuel accounting matching Runelle evaluator & module-bytes IR.
 * ======================================================================== */

#define MODE_STRIDE 262144
#define KEY_BIT     131072
#define DEPTH_CAP   65536
#define FIN_DONE    786433
#define FIN_NZERO   3670017
#define FIN_NINT    3932161
#define FIN_NFRAC   4456449
#define FIN_NEDIG   5242881

static int32_t j_is_ws(ctx_t *c, int32_t b) {
  if (!charge(c, 4)) return 0;
  if (b == 32) return charge(c, 1) ? 1 : 0;
  if (!charge(c, 4)) return 0;
  if (b == 10) return charge(c, 1) ? 1 : 0;
  if (!charge(c, 4)) return 0;
  if (b == 13) return charge(c, 1) ? 1 : 0;
  if (!charge(c, 3)) return 0;
  return b == 9;
}

static int32_t j_is_digit(ctx_t *c, int32_t b) {
  if (!charge(c, 4)) return 0;
  if (b < 48) return charge(c, 1) ? 0 : 0;
  if (!charge(c, 3)) return 0;
  return b < 58;
}

static int32_t j_is_digit19(ctx_t *c, int32_t b) {
  if (!charge(c, 4)) return 0;
  if (b < 49) return charge(c, 1) ? 0 : 0;
  if (!charge(c, 3)) return 0;
  return b < 58;
}

static int32_t j_is_hex(ctx_t *c, int32_t b) {
  if (!charge(c, 3)) return 0;
  int32_t d = j_is_digit(c, b);
  if (c->fault) return 0;
  if (d) return charge(c, 1) ? 1 : 0;
  if (!charge(c, 4)) return 0;
  if (b < 65) return charge(c, 1) ? 0 : 0;
  if (!charge(c, 4)) return 0;
  if (b < 71) return charge(c, 1) ? 1 : 0;
  if (!charge(c, 4)) return 0;
  if (b < 97) return charge(c, 1) ? 0 : 0;
  if (!charge(c, 3)) return 0;
  return b < 103;
}

static int32_t j_is_escape_char(ctx_t *c, int32_t b) {
  static const int32_t esc[8] = {34, 92, 47, 98, 102, 110, 114, 116};
  for (int i = 0; i < 8; i++) {
    if (!charge(c, 4)) return 0;
    if (b == esc[i]) return charge(c, 1) ? 1 : 0;
  }
  if (!charge(c, 3)) return 0;
  return b == 117;
}

static int32_t j_pack(ctx_t *c, int32_t mode, int32_t rem) {
  if (!charge(c, 4)) return 0;
  int32_t m = c_mul(c, mode, MODE_STRIDE);
  if (c->fault) return 0;
  if (!charge(c, 1)) return 0;
  return c_add(c, m, rem);
}

static int32_t j_after_val(ctx_t *c, int32_t stack) {
  if (!charge(c, 4)) return 0;
  if (stack < 1) return charge(c, 1) ? -1 : 0;
  if (!charge(c, 4)) return 0;
  if (stack == 1) return charge(c, 1) ? FIN_DONE : 0;
  if (!charge(c, 3)) return 0;
  return j_pack(c, 2, stack);
}

static int32_t j_is_obj_top(ctx_t *c, int32_t stack) {
  if (!charge(c, 7)) return 0;
  int32_t q = c_div(c, stack, 2);
  if (c->fault) return 0;
  if (!charge(c, 1)) return 0;
  int32_t p = c_mul(c, q, 2);
  if (c->fault) return 0;
  int32_t r = c_sub(c, stack, p);
  if (c->fault) return 0;
  if (!charge(c, 1)) return 0;
  return r == 1;
}

static int32_t j_push_arr(ctx_t *c, int32_t stack) {
  if (!charge(c, 4)) return 0;
  if (stack < DEPTH_CAP) {
    if (!charge(c, 5)) return 0;
    int32_t s2 = c_mul(c, stack, 2);
    if (c->fault) return 0;
    return j_pack(c, 4, s2);
  }
  return charge(c, 1) ? -1 : 0;
}

static int32_t j_push_obj(ctx_t *c, int32_t stack) {
  if (!charge(c, 4)) return 0;
  if (stack < DEPTH_CAP) {
    if (!charge(c, 6)) return 0;
    int32_t s2 = c_mul(c, stack, 2);
    if (c->fault) return 0;
    if (!charge(c, 1)) return 0;
    int32_t s2p1 = c_add(c, s2, 1);
    if (c->fault) return 0;
    return j_pack(c, 5, s2p1);
  }
  return charge(c, 1) ? -1 : 0;
}

static int32_t j_start_val(ctx_t *c, int32_t stack, int32_t b) {
  if (!charge(c, 4)) return 0;
  if (b == 34) return charge(c, 3) ? j_pack(c, 1, stack) : 0;
  if (!charge(c, 4)) return 0;
  if (b == 123) return charge(c, 2) ? j_push_obj(c, stack) : 0;
  if (!charge(c, 4)) return 0;
  if (b == 91) return charge(c, 2) ? j_push_arr(c, stack) : 0;
  if (!charge(c, 4)) return 0;
  if (b == 45) return charge(c, 3) ? j_pack(c, 13, stack) : 0;
  if (!charge(c, 4)) return 0;
  if (b == 48) return charge(c, 3) ? j_pack(c, 14, stack) : 0;
  if (!charge(c, 3)) return 0;
  int32_t d19 = j_is_digit19(c, b);
  if (c->fault) return 0;
  if (d19) return charge(c, 3) ? j_pack(c, 15, stack) : 0;
  if (!charge(c, 4)) return 0;
  if (b == 116) return charge(c, 3) ? j_pack(c, 21, stack) : 0;
  if (!charge(c, 4)) return 0;
  if (b == 102) return charge(c, 3) ? j_pack(c, 24, stack) : 0;
  if (!charge(c, 4)) return 0;
  if (b == 110) return charge(c, 3) ? j_pack(c, 28, stack) : 0;
  return charge(c, 1) ? -1 : 0;
}

static int32_t j_on_after_byte(ctx_t *c, int32_t stack, int32_t b) {
  if (!charge(c, 3)) return 0;
  int32_t ws = j_is_ws(c, b);
  if (c->fault) return 0;
  if (ws) return charge(c, 2) ? j_after_val(c, stack) : 0;
  if (!charge(c, 4)) return 0;
  if (stack == 1) return charge(c, 1) ? -1 : 0;
  if (!charge(c, 4)) return 0;
  if (b == 44) {
    if (!charge(c, 3)) return 0;
    int32_t top = j_is_obj_top(c, stack);
    if (c->fault) return 0;
    return charge(c, 3) ? j_pack(c, top ? 6 : 0, stack) : 0;
  }
  if (!charge(c, 4)) return 0;
  if (b == 93) {
    if (!charge(c, 3)) return 0;
    int32_t top = j_is_obj_top(c, stack);
    if (c->fault) return 0;
    if (top) return charge(c, 1) ? -1 : 0;
    if (!charge(c, 4)) return 0;
    int32_t half = c_div(c, stack, 2);
    if (c->fault) return 0;
    return j_after_val(c, half);
  }
  if (!charge(c, 4)) return 0;
  if (b == 125) {
    if (!charge(c, 3)) return 0;
    int32_t top = j_is_obj_top(c, stack);
    if (c->fault) return 0;
    if (top) {
      if (!charge(c, 4)) return 0;
      int32_t half = c_div(c, stack, 2);
      if (c->fault) return 0;
      return j_after_val(c, half);
    }
    return charge(c, 1) ? -1 : 0;
  }
  return charge(c, 1) ? -1 : 0;
}

static int32_t j_close_str(ctx_t *c, int32_t rem) {
  if (!charge(c, 4)) return 0;
  if (rem == 0) return charge(c, 1) ? -1 : 0;
  if (!charge(c, 4)) return 0;
  if (rem == KEY_BIT) return charge(c, 1) ? -1 : 0;
  if (!charge(c, 4)) return 0;
  if (rem < KEY_BIT) return charge(c, 2) ? j_after_val(c, rem) : 0;
  if (!charge(c, 5)) return 0;
  int32_t s = c_sub(c, rem, KEY_BIT);
  if (c->fault) return 0;
  return j_pack(c, 7, s);
}

static int32_t j_on_esc(ctx_t *c, int32_t rem, int32_t b) {
  if (!charge(c, 4)) return 0;
  if (b == 117) return charge(c, 3) ? j_pack(c, 9, rem) : 0;
  if (!charge(c, 3)) return 0;
  int32_t esc = j_is_escape_char(c, b);
  if (c->fault) return 0;
  if (esc) return charge(c, 3) ? j_pack(c, 1, rem) : 0;
  return charge(c, 1) ? -1 : 0;
}

static int32_t j_on_uhex(ctx_t *c, int32_t mode, int32_t rem, int32_t b) {
  if (!charge(c, 3)) return 0;
  int32_t hx = j_is_hex(c, b);
  if (c->fault) return 0;
  if (hx) {
    if (!charge(c, 4)) return 0;
    if (mode == 12) return charge(c, 3) ? j_pack(c, 1, rem) : 0;
    if (!charge(c, 4)) return 0;
    int32_t m1 = c_add(c, mode, 1);
    if (c->fault) return 0;
    if (!charge(c, 1)) return 0;
    return j_pack(c, m1, rem);
  }
  return charge(c, 1) ? -1 : 0;
}

static int32_t j_on_struct(ctx_t *c, int32_t mode, int32_t state, int32_t rem, int32_t b) {
  if (!charge(c, 4)) return 0;
  if (mode == 2) {
    if (!charge(c, 3)) return 0;
    int32_t ws = j_is_ws(c, b);
    if (c->fault) return 0;
    if (ws) return charge(c, 1) ? state : 0;
    return charge(c, 3) ? j_on_after_byte(c, rem, b) : 0;
  }
  if (!charge(c, 4)) return 0;
  if (mode == 3) {
    if (!charge(c, 3)) return 0;
    int32_t ws = j_is_ws(c, b);
    if (c->fault) return 0;
    return charge(c, 1) ? (ws ? state : -1) : 0;
  }
  if (!charge(c, 4)) return 0;
  if (mode == 4) {
    if (!charge(c, 3)) return 0;
    int32_t ws = j_is_ws(c, b);
    if (c->fault) return 0;
    if (ws) return charge(c, 1) ? state : 0;
    if (!charge(c, 4)) return 0;
    if (b == 93) {
      if (!charge(c, 4)) return 0;
      int32_t half = c_div(c, rem, 2);
      if (c->fault) return 0;
      return j_after_val(c, half);
    }
    return charge(c, 3) ? j_start_val(c, rem, b) : 0;
  }
  if (!charge(c, 4)) return 0;
  if (mode == 5) {
    if (!charge(c, 3)) return 0;
    int32_t ws = j_is_ws(c, b);
    if (c->fault) return 0;
    if (ws) return charge(c, 1) ? state : 0;
    if (!charge(c, 4)) return 0;
    if (b == 125) {
      if (!charge(c, 4)) return 0;
      int32_t half = c_div(c, rem, 2);
      if (c->fault) return 0;
      return j_after_val(c, half);
    }
    if (!charge(c, 4)) return 0;
    if (b == 34) {
      if (!charge(c, 5)) return 0;
      int32_t k = c_add(c, KEY_BIT, rem);
      if (c->fault) return 0;
      return j_pack(c, 1, k);
    }
    return charge(c, 1) ? -1 : 0;
  }
  if (!charge(c, 4)) return 0;
  if (mode == 6) {
    if (!charge(c, 3)) return 0;
    int32_t ws = j_is_ws(c, b);
    if (c->fault) return 0;
    if (ws) return charge(c, 1) ? state : 0;
    if (!charge(c, 4)) return 0;
    if (b == 34) {
      if (!charge(c, 5)) return 0;
      int32_t k = c_add(c, KEY_BIT, rem);
      if (c->fault) return 0;
      return j_pack(c, 1, k);
    }
    return charge(c, 1) ? -1 : 0;
  }
  if (!charge(c, 3)) return 0;
  int32_t ws = j_is_ws(c, b);
  if (c->fault) return 0;
  if (ws) return charge(c, 1) ? state : 0;
  if (!charge(c, 4)) return 0;
  if (b == 58) return charge(c, 3) ? j_pack(c, 0, rem) : 0;
  return charge(c, 1) ? -1 : 0;
}

static int32_t j_on_num_dot_exp(ctx_t *c, int32_t stack, int32_t b) {
  if (!charge(c, 4)) return 0;
  if (b == 46) return charge(c, 3) ? j_pack(c, 16, stack) : 0;
  if (!charge(c, 4)) return 0;
  if (b == 101) return charge(c, 3) ? j_pack(c, 18, stack) : 0;
  if (!charge(c, 4)) return 0;
  if (b == 69) return charge(c, 3) ? j_pack(c, 18, stack) : 0;
  return charge(c, 3) ? j_on_after_byte(c, stack, b) : 0;
}

static int32_t j_on_num_hi(ctx_t *c, int32_t mode, int32_t state, int32_t stack, int32_t b) {
  if (!charge(c, 4)) return 0;
  if (mode == 17) {
    if (!charge(c, 3)) return 0;
    int32_t d = j_is_digit(c, b);
    if (c->fault) return 0;
    if (d) return charge(c, 1) ? state : 0;
    if (!charge(c, 4)) return 0;
    if (b == 101) return charge(c, 3) ? j_pack(c, 18, stack) : 0;
    if (!charge(c, 4)) return 0;
    if (b == 69) return charge(c, 3) ? j_pack(c, 18, stack) : 0;
    return charge(c, 3) ? j_on_after_byte(c, stack, b) : 0;
  }
  if (!charge(c, 4)) return 0;
  if (mode == 18) {
    if (!charge(c, 3)) return 0;
    int32_t d = j_is_digit(c, b);
    if (c->fault) return 0;
    if (d) return charge(c, 3) ? j_pack(c, 20, stack) : 0;
    if (!charge(c, 4)) return 0;
    if (b == 43) return charge(c, 3) ? j_pack(c, 19, stack) : 0;
    if (!charge(c, 4)) return 0;
    if (b == 45) return charge(c, 3) ? j_pack(c, 19, stack) : 0;
    return charge(c, 1) ? -1 : 0;
  }
  if (!charge(c, 4)) return 0;
  if (mode == 19) {
    if (!charge(c, 3)) return 0;
    int32_t d = j_is_digit(c, b);
    if (c->fault) return 0;
    return d ? (charge(c, 3) ? j_pack(c, 20, stack) : 0) : (charge(c, 1) ? -1 : 0);
  }
  if (!charge(c, 3)) return 0;
  int32_t d = j_is_digit(c, b);
  if (c->fault) return 0;
  if (d) return charge(c, 1) ? state : 0;
  return charge(c, 3) ? j_on_after_byte(c, stack, b) : 0;
}

static int32_t j_on_num(ctx_t *c, int32_t mode, int32_t state, int32_t stack, int32_t b) {
  if (!charge(c, 4)) return 0;
  if (mode == 15) {
    if (!charge(c, 3)) return 0;
    int32_t d = j_is_digit(c, b);
    if (c->fault) return 0;
    if (d) return charge(c, 1) ? state : 0;
    return charge(c, 3) ? j_on_num_dot_exp(c, stack, b) : 0;
  }
  if (!charge(c, 4)) return 0;
  if (mode < 17) {
    if (!charge(c, 4)) return 0;
    if (mode == 13) {
      if (!charge(c, 4)) return 0;
      if (b == 48) return charge(c, 3) ? j_pack(c, 14, stack) : 0;
      if (!charge(c, 3)) return 0;
      int32_t d19 = j_is_digit19(c, b);
      if (c->fault) return 0;
      return d19 ? (charge(c, 3) ? j_pack(c, 15, stack) : 0) : (charge(c, 1) ? -1 : 0);
    }
    if (!charge(c, 4)) return 0;
    if (mode == 14) return charge(c, 3) ? j_on_num_dot_exp(c, stack, b) : 0;
    if (!charge(c, 3)) return 0;
    int32_t d = j_is_digit(c, b);
    if (c->fault) return 0;
    return d ? (charge(c, 3) ? j_pack(c, 17, stack) : 0) : (charge(c, 1) ? -1 : 0);
  }
  return charge(c, 5) ? j_on_num_hi(c, mode, state, stack, b) : 0;
}

static int32_t j_on_lit(ctx_t *c, int32_t mode, int32_t stack, int32_t b) {
  if (!charge(c, 4)) return 0;
  if (mode < 24) {
    if (!charge(c, 4)) return 0;
    if (mode == 21) {
      if (!charge(c, 4)) return 0;
      return b == 114 ? (charge(c, 3) ? j_pack(c, 22, stack) : 0) : (charge(c, 1) ? -1 : 0);
    }
    if (!charge(c, 4)) return 0;
    if (mode == 22) {
      if (!charge(c, 4)) return 0;
      return b == 117 ? (charge(c, 3) ? j_pack(c, 23, stack) : 0) : (charge(c, 1) ? -1 : 0);
    }
    if (!charge(c, 4)) return 0;
    return b == 101 ? (charge(c, 2) ? j_after_val(c, stack) : 0) : (charge(c, 1) ? -1 : 0);
  }
  if (!charge(c, 4)) return 0;
  if (mode < 28) {
    if (!charge(c, 4)) return 0;
    if (mode == 24) {
      if (!charge(c, 4)) return 0;
      return b == 97 ? (charge(c, 3) ? j_pack(c, 25, stack) : 0) : (charge(c, 1) ? -1 : 0);
    }
    if (!charge(c, 4)) return 0;
    if (mode == 25) {
      if (!charge(c, 4)) return 0;
      return b == 108 ? (charge(c, 3) ? j_pack(c, 26, stack) : 0) : (charge(c, 1) ? -1 : 0);
    }
    if (!charge(c, 4)) return 0;
    if (mode == 26) {
      if (!charge(c, 4)) return 0;
      return b == 115 ? (charge(c, 3) ? j_pack(c, 27, stack) : 0) : (charge(c, 1) ? -1 : 0);
    }
    if (!charge(c, 4)) return 0;
    return b == 101 ? (charge(c, 2) ? j_after_val(c, stack) : 0) : (charge(c, 1) ? -1 : 0);
  }
  if (!charge(c, 4)) return 0;
  if (mode == 28) {
    if (!charge(c, 4)) return 0;
    return b == 117 ? (charge(c, 3) ? j_pack(c, 29, stack) : 0) : (charge(c, 1) ? -1 : 0);
  }
  if (!charge(c, 4)) return 0;
  if (mode == 29) {
    if (!charge(c, 4)) return 0;
    return b == 108 ? (charge(c, 3) ? j_pack(c, 30, stack) : 0) : (charge(c, 1) ? -1 : 0);
  }
  if (!charge(c, 4)) return 0;
  return b == 108 ? (charge(c, 2) ? j_after_val(c, stack) : 0) : (charge(c, 1) ? -1 : 0);
}

static int32_t j_in_range(ctx_t *c, int32_t b, int32_t lo, int32_t hi) {
  if (!charge(c, 4)) return 0;
  if (b < lo) return charge(c, 1) ? 0 : 0;
  if (!charge(c, 4)) return 0;
  return !(hi < b);
}

static int32_t j_on_str_utf8(ctx_t *c, int32_t rem, int32_t b) {
  if (!charge(c, 4)) return 0;
  if (rem == 0) return charge(c, 1) ? -1 : 0;
  if (!charge(c, 4)) return 0;
  if (rem == KEY_BIT) return charge(c, 1) ? -1 : 0;
  if (!charge(c, 4)) return 0;
  if (b < 194) return charge(c, 1) ? -1 : 0;
  if (!charge(c, 4)) return 0;
  if (b < 224) return charge(c, 3) ? j_pack(c, 31, rem) : 0;
  if (!charge(c, 4)) return 0;
  if (b == 224) return charge(c, 3) ? j_pack(c, 34, rem) : 0;
  if (!charge(c, 4)) return 0;
  if (b < 237) return charge(c, 3) ? j_pack(c, 32, rem) : 0;
  if (!charge(c, 4)) return 0;
  if (b == 237) return charge(c, 3) ? j_pack(c, 35, rem) : 0;
  if (!charge(c, 4)) return 0;
  if (b < 240) return charge(c, 3) ? j_pack(c, 32, rem) : 0;
  if (!charge(c, 4)) return 0;
  if (b == 240) return charge(c, 3) ? j_pack(c, 36, rem) : 0;
  if (!charge(c, 4)) return 0;
  if (b < 244) return charge(c, 3) ? j_pack(c, 33, rem) : 0;
  if (!charge(c, 4)) return 0;
  if (b == 244) return charge(c, 3) ? j_pack(c, 37, rem) : 0;
  return charge(c, 1) ? -1 : 0;
}

static int32_t j_on_utf8(ctx_t *c, int32_t mode, int32_t rem, int32_t b) {
  if (!charge(c, 4)) return 0;
  if (rem == KEY_BIT) return charge(c, 1) ? -1 : 0;
  if (!charge(c, 4)) return 0;
  if (mode == 31) {
    if (!charge(c, 5)) return 0;
    int32_t ok = j_in_range(c, b, 128, 191);
    if (c->fault) return 0;
    return ok ? (charge(c, 3) ? j_pack(c, 1, rem) : 0) : (charge(c, 1) ? -1 : 0);
  }
  if (!charge(c, 4)) return 0;
  if (mode == 32) {
    if (!charge(c, 5)) return 0;
    int32_t ok = j_in_range(c, b, 128, 191);
    if (c->fault) return 0;
    return ok ? (charge(c, 3) ? j_pack(c, 31, rem) : 0) : (charge(c, 1) ? -1 : 0);
  }
  if (!charge(c, 4)) return 0;
  if (mode == 33) {
    if (!charge(c, 5)) return 0;
    int32_t ok = j_in_range(c, b, 128, 191);
    if (c->fault) return 0;
    return ok ? (charge(c, 3) ? j_pack(c, 32, rem) : 0) : (charge(c, 1) ? -1 : 0);
  }
  if (!charge(c, 4)) return 0;
  if (mode == 34) {
    if (!charge(c, 5)) return 0;
    int32_t ok = j_in_range(c, b, 160, 191);
    if (c->fault) return 0;
    return ok ? (charge(c, 3) ? j_pack(c, 31, rem) : 0) : (charge(c, 1) ? -1 : 0);
  }
  if (!charge(c, 4)) return 0;
  if (mode == 35) {
    if (!charge(c, 5)) return 0;
    int32_t ok = j_in_range(c, b, 128, 159);
    if (c->fault) return 0;
    return ok ? (charge(c, 3) ? j_pack(c, 31, rem) : 0) : (charge(c, 1) ? -1 : 0);
  }
  if (!charge(c, 4)) return 0;
  if (mode == 36) {
    if (!charge(c, 5)) return 0;
    int32_t ok = j_in_range(c, b, 144, 191);
    if (c->fault) return 0;
    return ok ? (charge(c, 3) ? j_pack(c, 32, rem) : 0) : (charge(c, 1) ? -1 : 0);
  }
  if (!charge(c, 5)) return 0;
  int32_t ok = j_in_range(c, b, 128, 143);
  if (c->fault) return 0;
  return ok ? (charge(c, 3) ? j_pack(c, 32, rem) : 0) : (charge(c, 1) ? -1 : 0);
}

static int32_t j_dispatch(ctx_t *c, int32_t mode, int32_t state, int32_t rem, int32_t b) {
  if (!charge(c, 4)) return 0;
  if (mode < 8) return charge(c, 5) ? j_on_struct(c, mode, state, rem, b) : 0;
  if (!charge(c, 4)) return 0;
  if (mode < 13) {
    if (!charge(c, 4)) return 0;
    if (mode == 8) return charge(c, 3) ? j_on_esc(c, rem, b) : 0;
    return charge(c, 4) ? j_on_uhex(c, mode, rem, b) : 0;
  }
  if (!charge(c, 4)) return 0;
  if (mode < 21) return charge(c, 5) ? j_on_num(c, mode, state, rem, b) : 0;
  if (!charge(c, 4)) return 0;
  if (mode < 31) return charge(c, 4) ? j_on_lit(c, mode, rem, b) : 0;
  if (!charge(c, 4)) return 0;
  if (mode < 38) return charge(c, 4) ? j_on_utf8(c, mode, rem, b) : 0;
  return charge(c, 1) ? -1 : 0;
}

static int32_t j_step_valid(ctx_t *c, int32_t mode, int32_t state, int32_t rem, int32_t b) {
  if (!charge(c, 4)) return 0;
  if (rem == 0) return charge(c, 1) ? -1 : 0;
  return charge(c, 5) ? j_dispatch(c, mode, state, rem, b) : 0;
}

static int32_t j_step_split(ctx_t *c, int32_t mode, int32_t state, int32_t b) {
  if (!charge(c, 8)) return 0;
  int32_t p = c_mul(c, mode, MODE_STRIDE);
  if (c->fault) return 0;
  int32_t rem = c_sub(c, state, p);
  if (c->fault) return 0;
  if (!charge(c, 1)) return 0;
  return j_step_valid(c, mode, state, rem, b);
}

static int32_t j_step_byte(ctx_t *c, int32_t state, int32_t b) {
  if (!charge(c, 4)) return 0;
  if (state < 262144) {
    if (!charge(c, 4)) return 0;
    if (state < 1) return charge(c, 1) ? -1 : 0;
    if (!charge(c, 4)) return 0;
    if (131071 < state) return charge(c, 1) ? -1 : 0;
    if (!charge(c, 4)) return 0;
    if (b < 0) return charge(c, 1) ? -1 : 0;
    if (!charge(c, 4)) return 0;
    if (255 < b) return charge(c, 1) ? -1 : 0;
    if (!charge(c, 3)) return 0;
    int32_t ws = j_is_ws(c, b);
    if (c->fault) return 0;
    if (ws) return charge(c, 1) ? state : 0;
    return charge(c, 3) ? j_start_val(c, state, b) : 0;
  }
  if (!charge(c, 4)) return 0;
  if (state < 524288) {
    if (!charge(c, 4)) return 0;
    if (b < 32) return charge(c, 1) ? -1 : 0;
    if (!charge(c, 4)) return 0;
    if (b < 128) {
      if (!charge(c, 4)) return 0;
      if (b == 34) {
        if (!charge(c, 4)) return 0;
        int32_t r = c_sub(c, state, 262144);
        if (c->fault) return 0;
        return j_close_str(c, r);
      }
      if (!charge(c, 4)) return 0;
      if (b == 92) {
        if (!charge(c, 4)) return 0;
        if (state == 262144) return charge(c, 1) ? -1 : 0;
        if (!charge(c, 3)) return 0;
        return c_add(c, state, 1835008);
      }
      if (!charge(c, 4)) return 0;
      if (state == 262144) return charge(c, 1) ? -1 : 0;
      return charge(c, 1) ? state : 0;
    }
    if (!charge(c, 4)) return 0;
    if (255 < b) return charge(c, 1) ? -1 : 0;
    if (!charge(c, 4)) return 0;
    int32_t r = c_sub(c, state, 262144);
    if (c->fault) return 0;
    if (!charge(c, 1)) return 0;
    return j_on_str_utf8(c, r, b);
  }
  if (!charge(c, 4)) return 0;
  if (b < 0) return charge(c, 1) ? -1 : 0;
  if (!charge(c, 4)) return 0;
  if (255 < b) return charge(c, 1) ? -1 : 0;
  if (!charge(c, 4)) return 0;
  int32_t mode = c_div(c, state, MODE_STRIDE);
  if (c->fault) return 0;
  if (!charge(c, 2)) return 0;
  return j_step_split(c, mode, state, b);
}

static int32_t j_finish_state(ctx_t *c, int32_t state) {
  static const int32_t fins[4] = {FIN_DONE, FIN_NZERO, FIN_NINT, FIN_NFRAC};
  for (int i = 0; i < 4; i++) {
    if (!charge(c, 4)) return 0;
    if (state == fins[i]) return charge(c, 1) ? 1 : 0;
  }
  if (!charge(c, 3)) return 0;
  return state == FIN_NEDIG;
}

static observation run_json(uint32_t fuel, const uint8_t *frame) {
  observation o;
  if (UNLIKELY(fuel > MAX_FUEL)) {
    o.result = FAULT_LIMIT;
    o.remaining = 0;
    return o;
  }
  int32_t len = 0;
  memcpy(&len, frame + 4, 4);
  ctx_t ctx = { fuel, frame, len, 0, 0 };
  if (!charge(&ctx, 6)) goto done;
  int32_t count = len;
  int32_t state = 1; // init_state()
  if ((uint32_t)count > MAX_REPEAT) {
    fail(&ctx, FAULT_LIMIT);
    goto done;
  }
  for (int32_t i = 0; i < count; i++) {
    if (!charge(&ctx, 4)) goto done;
    if (state < 0) {
      if (!charge(&ctx, 1)) goto done;
      continue;
    }
    if (!charge(&ctx, 5)) goto done;
    int32_t b = c_byte(&ctx, i);
    if (ctx.fault) goto done;
    state = j_step_byte(&ctx, state, b);
    if (ctx.fault) goto done;
  }
  int32_t res = j_finish_state(&ctx, state);
  if (!ctx.fault) {
    o.result = res;
    o.remaining = ctx.fuel;
    return o;
  }
done:
  o.result = ctx.fault_code;
  o.remaining = ctx.fuel;
  return o;
}

/* ========================================================================
 * Workload 2: Equivalent checked C for parcel (5-frame graph)
 * Exact AST fuel accounting matching Runelle evaluator & module-bytes IR.
 * ======================================================================== */

static int32_t p_weight_fee(ctx_t *c, int32_t w) {
  if (!charge(c, 5)) return 0;
  int32_t a = c_add(c, w, 9);
  if (c->fault) return 0;
  if (!charge(c, 1)) return 0;
  int32_t q = c_div(c, a, 10);
  if (c->fault) return 0;
  if (!charge(c, 1)) return 0;
  return c_mul(c, q, 65);
}

static int32_t p_ship(ctx_t *c, int32_t w) {
  if (!charge(c, 4)) return 0;
  int32_t fee = p_weight_fee(c, w);
  if (c->fault) return 0;
  return c_add(c, 225, fee);
}

static int32_t p_collect(ctx_t *c, int32_t w) {
  if (!charge(c, 4)) return 0;
  int32_t fee = p_weight_fee(c, w);
  if (c->fault) return 0;
  return c_add(c, 120, fee);
}

static int32_t p_grams(ctx_t *c, int32_t idx) {
  if (!charge(c, 3)) return 0;
  return c_byte(c, idx);
}

static observation run_parcel(uint32_t fuel, const uint8_t *frame) {
  observation o;
  if (UNLIKELY(fuel > MAX_FUEL)) {
    o.result = FAULT_LIMIT;
    o.remaining = 0;
    return o;
  }
  int32_t len = 0;
  memcpy(&len, frame + 4, 4);
  ctx_t ctx = { fuel, frame, len, 0, 0 };
  if (!charge(&ctx, 5)) goto done;
  int32_t res = 0;
  if (len == 3) {
    if (!charge(&ctx, 4)) goto done;
    int32_t g0 = p_grams(&ctx, 0); if (ctx.fault) goto done;
    int32_t s0 = p_ship(&ctx, g0); if (ctx.fault) goto done;
    if (!charge(&ctx, 4)) goto done;
    int32_t g1 = p_grams(&ctx, 1); if (ctx.fault) goto done;
    int32_t s1 = p_collect(&ctx, g1); if (ctx.fault) goto done;
    if (!charge(&ctx, 3)) goto done;
    int32_t g2 = p_grams(&ctx, 2); if (ctx.fault) goto done;
    int32_t s2 = p_ship(&ctx, g2); if (ctx.fault) goto done;
    int32_t t = c_add(&ctx, s1, s2); if (ctx.fault) goto done;
    res = c_add(&ctx, s0, t); if (ctx.fault) goto done;
  } else {
    if (!charge(&ctx, 1)) goto done;
    res = -1;
  }
  o.result = res;
  o.remaining = ctx.fuel;
  return o;
done:
  o.result = ctx.fault_code;
  o.remaining = ctx.fuel;
  return o;
}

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
    fprintf(stderr, "Usage: %s <json|parcel> <batch.bin> <reps> [dump.bin]\n", argv[0]);
    return 2;
  }
  int is_json = strcmp(argv[1], "json") == 0;
  if (!is_json && strcmp(argv[1], "parcel") != 0) return 3;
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
  if (is_json) {
    for (uint32_t i = 0; i < count; i++) {
      observation o = run_json(fuels[i], frames + (size_t)i * 264);
      last_out[i] = o;
      checksum = mix64(checksum, o.result, o.remaining);
    }
  } else {
    for (uint32_t i = 0; i < count; i++) {
      observation o = run_parcel(fuels[i], frames + (size_t)i * 264);
      last_out[i] = o;
      checksum = mix64(checksum, o.result, o.remaining);
    }
  }
  uint64_t cold_ns = now_ns() - t0;

  uint64_t warm_sum = 0;
  uint64_t w0 = now_ns();
  if (is_json) {
    for (uint32_t r = 0; r < reps; r++) {
      for (uint32_t i = 0; i < count; i++) {
        observation o = run_json(fuels[i], frames + (size_t)i * 264);
        warm_sum = mix64(warm_sum, o.result, o.remaining);
      }
    }
  } else {
    for (uint32_t r = 0; r < reps; r++) {
      for (uint32_t i = 0; i < count; i++) {
        observation o = run_parcel(fuels[i], frames + (size_t)i * 264);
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
