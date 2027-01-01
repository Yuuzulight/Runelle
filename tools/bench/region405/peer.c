#include <stdint.h>
#include <unistd.h>

extern uint64_t r6_region_enter(void);
extern uintptr_t r6_region_alloc_u64(uint64_t);
extern int64_t r6_region_exit(uint64_t);

int64_t peer_total(int64_t n) {
    int64_t total = 0;
    for (int64_t k = 0; k < n; ++k) {
#ifdef REGION
        uint64_t mark = r6_region_enter();
        int64_t *buf = (int64_t *)r6_region_alloc_u64(256);
#else
        int64_t buf[32];
#endif
        uint64_t base = k & 1023;
        for (uint64_t i = 0; i < 32; ++i) buf[i] = (base + i * 7) ^ (i * 13);
        int64_t acc = 0;
        for (uint64_t j = 0; j < 32; ++j)
            if (__builtin_add_overflow(acc, buf[j], &acc)) _exit(3);
#ifdef REGION
        r6_region_exit(mark);
#endif
        if (__builtin_add_overflow(total, acc, &total)) _exit(3);
    }
    return total;
}
