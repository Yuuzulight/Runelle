#include <stdint.h>
#include <stdlib.h>
#define MS __attribute__((ms_abi))
extern MS int64_t pressure(int64_t,int64_t,int64_t,int64_t,int64_t,int64_t,
                           int64_t,int64_t,int64_t,int64_t,int64_t,int64_t);
MS void r6_abort(int code) { _Exit(code); }
int main(void) {
    uint32_t state = 417;
    for (int n=0; n<512; ++n) {
        int64_t a[12], expected=0;
        for (int i=0; i<12; ++i) {
            state = state*1664525u + 1013904223u;
            a[i] = (int64_t)state - 2147483648LL;
            if (i%2) expected += 2*a[i];
        }
        if (pressure(a[0],a[1],a[2],a[3],a[4],a[5],a[6],a[7],a[8],a[9],a[10],a[11]) != expected)
            return 1;
    }
    return 0;
}
