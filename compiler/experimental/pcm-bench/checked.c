#include "bench.h"

// Same prevalidated frame, signed LE samples and bounded visit costs as Rust.
result checked_c(const unsigned char *p) {
    int32_t n;
    memcpy(&n, p+4, 4);
    if (!n) return (result){0,8};
    if (n%2) return (result){0,16};
    uint64_t fuel=20, reads=0;
    int ok=1;
    for (int i=0; i<n; i+=2) {
        if (ok) {
            int16_t x;
            memcpy(&x,p+8+i,2);
            ok = x>=-1 && x<=1;
            if (__builtin_add_overflow(fuel,x==-1 ? 34 : 32,&fuel) ||
                __builtin_add_overflow(reads,2,&reads)) return (result){2147483648,0};
        } else if (__builtin_add_overflow(fuel,3,&fuel)) return (result){2147483648,0};
    }
    return (result){ok,fuel | (reads<<32)};
}
