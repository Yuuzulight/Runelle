#include <stdint.h>
int64_t pairi32(int32_t a,int32_t e) {
    if (e<0) return 2147483650LL;
    if (!e) return 1;
    if (!a || a==1) return a;
    if (a==-1) return e%2 ? -1 : 1;
    if (e>31) return 2147483648LL;
    int32_t v=1;
    for (int i=0;i<e;i++)
        if (__builtin_mul_overflow(v,a,&v)) return 2147483648LL;
    return v;
}
