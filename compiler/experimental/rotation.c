#include <stdint.h>
// For this fixed source the selected updates cannot overflow.
// Use widened endpoints, including for extreme seeds.
int64_t pairi32(int32_t count, int32_t x) {
  if ((uint32_t)count > 9994/7) return 2147483650LL;
  int64_t n=count, hi=x+17*n, lo=x-13*n;
  if (hi<n) return hi;
  if (lo>=n) return lo;
  return n-14+(hi-n+14)%30;
}
