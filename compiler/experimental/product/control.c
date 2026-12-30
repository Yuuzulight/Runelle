// Independent numeric control for Aether large_q4k. See README.md.
#include <stdint.h>
int64_t pairi32(int32_t x, int32_t y) {
#ifdef QUOTIENT
  if (!x || !y) return 0;
  if (x < 0 || y < 0) return 1;
  return 12582911 / x < y;
#else
  return (uint64_t)(uint32_t)x * (uint32_t)y >= UINT64_C(12582912);
#endif
}
