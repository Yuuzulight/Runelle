#include <stdint.h>
static const int32_t powers[]={1,10,100,1000,10000,100000,1000000,10000000,100000000,1000000000};
int64_t pairi32(int32_t a,int32_t scale) {
    int32_t p;
    if (!DIVIDE && __builtin_mul_overflow(a,2400,&p)) return 2147483648LL;
    if ((uint32_t)scale>9) return 2147483650LL;
    if (!DIVIDE) return p/powers[scale];
    if (__builtin_mul_overflow(a,powers[scale],&p)) return 2147483648LL;
    return p/1250;
}
