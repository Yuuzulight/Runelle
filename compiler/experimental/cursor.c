#include <stdint.h>
int64_t pairi32(int32_t n, int32_t x) {
  // Both selected updates are in range on the entire signed domain.
  if ((uint32_t)n > 9994/7) return 2147483650LL;
  if ((uint32_t)x < 512) {
#ifdef FORMULA
    return ((uint32_t)x+(uint32_t)n)%512;
#else
    for (int i=0;i<n;i++) x=((uint32_t)x+1)%512;
    return x;
#endif
  }
  // Witness-only extension outside the application's cursor domain.
  for (int i=0;i<n;i++) x=x<511 ? x+1 : x-511;
  return x;
}
