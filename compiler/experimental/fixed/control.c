#include <stdint.h>
int64_t pairi32(int32_t a,int32_t b) {
    int32_t p;
    if (__builtin_mul_overflow(a, DIVIDE ? 1000 : b, &p)) return 2147483648LL;
    int32_t d = DIVIDE ? b : 1000;
    if (!d) return 2147483649LL;
    if (p == INT32_MIN && d == -1) return 2147483648LL;
    return p/d;
}
