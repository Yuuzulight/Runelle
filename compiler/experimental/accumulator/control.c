#include <stdint.h>
#define LIMIT INT64_C(2147483650)
#define OVERFLOW INT64_C(2147483648)
int64_t pairi32(int32_t count,int32_t seed) {
    if ((uint32_t)count > 10000) return LIMIT;
    int32_t n=count<908?count:908;
#ifdef FORMULA
    int32_t m=n<5?n:5;
    if (__builtin_add_overflow(seed,m*(m-1)/2,&seed)) return OVERFLOW;
#else
    for(int32_t i=0;i<n;i++) {
        if (__builtin_add_overflow(seed,i<5?i:0,&seed)) return OVERFLOW;
    }
#endif
    return n<count?LIMIT:seed;
}
