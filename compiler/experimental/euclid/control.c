#include <stdint.h>
#define OVER 2147483648LL
static int32_t neg(int32_t v){return v>0?-v:v;}
int64_t pairi32(int32_t a,int32_t b) {
    if (LCM && (!a||!b)) return 0;
    if (a==INT32_MIN||(!LCM&&b==INT32_MIN)) return OVER;
    int32_t x=LCM?neg(a):-neg(a), y=LCM?neg(b):-neg(b);
    for (int i=0;i<(LCM?48:47);i++) {
        if (y==0) continue;
        int32_t r=LCM&&y==-1?0:x%y;
        x=y; y=r;
    }
    if (!LCM) return x;
    if (x==INT32_MIN||b==INT32_MIN) return OVER;
    int32_t result;
    if (__builtin_mul_overflow((-neg(a))/(-x),-neg(b),&result)) return OVER;
    return result;
}
