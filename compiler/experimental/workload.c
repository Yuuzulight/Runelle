#include <stdint.h>
#define LIMIT 2147483650LL
#define OVERFLOW 2147483648LL
int64_t pairi32(int32_t n, int32_t x) {
  if ((uint32_t)n > 10000) return LIMIT;
  int fuel = 10000 - 6;
  for (int32_t i = 0; i < n; i++) {
#ifdef BRANCH
    // if + comparison and operands + selected arithmetic and operands
    if ((fuel -= 7) < 0) return LIMIT;
    if (x < i) {
      if (__builtin_add_overflow(x, 17, &x)) return OVERFLOW;
    } else {
      if (__builtin_sub_overflow(x, 13, &x)) return OVERFLOW;
    }
#else
    // div, add, mul, x, 3 precede the first possible fault.
    if ((fuel -= 5) < 0) return LIMIT;
    if (__builtin_mul_overflow(x, 3, &x)) return OVERFLOW;
    if (--fuel < 0) return LIMIT;
    if (__builtin_add_overflow(x, i, &x)) return OVERFLOW;
    if (--fuel < 0) return LIMIT;
    x /= 4;
#endif
  }
  return x;
}
