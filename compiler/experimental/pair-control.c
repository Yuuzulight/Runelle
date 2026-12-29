#include <stdint.h>
int64_t pairi32(int32_t n,int32_t x) {
  int fuel=10000-3-3; // call + arguments, repeat + count + seed
  if ((uint32_t)n>10000) return 2147483650LL;
#ifdef FORMULA
  int32_t result;
  if (fuel>=3*n && !__builtin_add_overflow(x,n*(n-1)/2,&result)) {
    fuel-=3*n;
    return result;
  }
#endif
  for (int32_t i=0;i<n;i++) {
    if ((fuel-=3)<0) return 2147483650LL;
    if (__builtin_add_overflow(x,i,&x)) return 2147483648LL;
  }
  return x;
}
