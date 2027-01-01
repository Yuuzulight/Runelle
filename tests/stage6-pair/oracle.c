// Preserve NaN payloads (including signaling NaNs) by comparing integer bits.
#include <assert.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

extern uint64_t r6_alloc(uint64_t);
extern int64_t r6_free(uint64_t);
extern uintptr_t r6_tether_ptr(uint64_t);
extern int64_t r6_tether_exit(uint64_t);
extern uint64_t r6_vheap_live_handles(void);
extern uint64_t r6_vheap_live_bytes(void);
typedef int64_t kernel(uint64_t, uint64_t);
extern kernel adjacent, reversed, strided, shorter, overwritten, separate, ordered;
static kernel *const cases[] = { adjacent, reversed, strided, shorter, overwritten, separate, ordered };
static uint64_t lanes[2];
static int observed;

int64_t observe_lanes(double lo, double hi) {
    memcpy(&lanes[0], &lo, 8);
    memcpy(&lanes[1], &hi, 8);
    ++observed;
    return 0;
}

static const uint64_t values[] = {
    0, 0x8000000000000000, 1, 0x8000000000000001,
    0x000fffffffffffff, 0x0010000000000000, 0x7fefffffffffffff,
    0x7ff0000000000000, 0xfff0000000000000, 0x7ff8000000004321,
    0xfff8000000000123, 0x7ff000000000002a, 0xfff0000000000001,
    0x3ff0000000000000, 0xbff0000000000000, 0x411abcdef0123456
};

int main(int argc, char **argv) {
    if (argc == 4) {
        unsigned which = (unsigned)strtoul(argv[1], NULL, 10);
        uint64_t bytes = strtoull(argv[2], NULL, 10);
        uint64_t i = strtoull(argv[3], NULL, 10);
        assert(which < 7 && bytes <= 128);
        cases[which](r6_alloc(bytes), i);
        return 99; // All negative probes must trap before this point.
    }
    assert(argc == 1);
    unsigned checks = 0;
    for (unsigned k = 0; k < 6; ++k) {
        for (unsigned i = 0; i < 4; ++i) { // includes 8-byte misalignment for a 16-byte load
            unsigned n = k == 3 ? 2*(i+2) : i + (k == 2 ? 3 : 2);
            uint64_t h = r6_alloc(8*n);
            for (unsigned a = 0; a < 16; ++a) {
                for (unsigned b = 0; b < 16; ++b) {
                    uint64_t data[10] = {0};
                    data[i] = values[a];
                    data[i+1] = k == 2 ? ~values[b] : values[b];
                    if (k == 2) data[i+2] = values[b];
                    memcpy((void *)r6_tether_ptr(h), data, n*8);
                    r6_tether_exit(h);
                    observed = 0;
                    assert(cases[k](h, i) == 0 && observed == 1);
                    if (k == 4) {
                        data[i] = 0x4029000000000000;   // 12.5
                        data[i+1] = 0x4033400000000000; // 19.25
                    }
                    assert(lanes[0] == (k == 1 ? values[b] : values[a]));
                    uint64_t hi = k == 1 ? values[a] : k == 4 ? data[i+1] : k == 5 ? 0 : values[b];
                    assert(lanes[1] == hi);
                    assert(memcmp((void *)r6_tether_ptr(h), data, n*8) == 0);
                    r6_tether_exit(h);
                    ++checks;
                }
            }
            r6_free(h);
        }
    }
    assert(!r6_vheap_live_handles() && !r6_vheap_live_bytes());
    printf("%u\n", checks);
}
