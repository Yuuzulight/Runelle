#include <stdint.h>
#include <limits.h>
#define LIMIT INT64_C(2147483650)
#define OVERFLOW INT64_C(2147483648)
#define DIVISION INT64_C(2147483649)
int64_t pairi32(int32_t n,int32_t x) {
    if ((uint32_t)n > 10000) return LIMIT;
    for (int32_t i=0; i<n; ++i) {
        int32_t a,b;
        if (__builtin_mul_overflow(x,37,&a) || __builtin_add_overflow(a,i,&a) ||
            __builtin_add_overflow(i,10000019,&b)) return OVERFLOW;
        // Step 625 has fuel for both arguments but cannot reach div.
        if (i==624) return LIMIT;
        if (b==0) return DIVISION;
        if (a==INT32_MIN && b==-1) return OVERFLOW;
        x=a%b;
    }
    return x;
}
