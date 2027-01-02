#include <stdint.h>
#include <stdlib.h>
#define MS __attribute__((ms_abi))
typedef int64_t MS (*Role)(uint64_t);
extern MS int64_t abi_probe(uint64_t, Role, Role, int64_t, int64_t);
static volatile int sequence;
static const uint64_t frame = UINT64_C(0x765432109abcdef0);
MS void r6_abort(int code) { (void)code; _Exit(9); }
static MS int64_t step(uint64_t f) {
    if (sequence != 0 || f != frame) _Exit(1);
    sequence = 1;
    return 23;
}
static MS int64_t cleanup(uint64_t f) {
    if (sequence != 1 || f != frame) _Exit(2);
    sequence = 2;
    return 0;
}
int main(void) {
    int64_t ctx = INT64_C(0x12345678abcdef00);
    return abi_probe(frame,step,cleanup,ctx,5000) != ctx+23-5000 || sequence != 2;
}
