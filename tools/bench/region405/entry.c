#include <stdint.h>
#include <unistd.h>

extern uint64_t r6_region_enter(void), r6_argv(int64_t), r6_len(uint64_t);
extern uint64_t r6_clock_ns(void), r6_vheap_alloc_count(void), r6_vheap_live_handles(void);
extern uintptr_t r6_region_alloc_u64(uint64_t), r6_tether_ptr(uint64_t);
extern int64_t r6_tether_exit(uint64_t), r6_free(uint64_t), r6_region_exit(uint64_t);
extern int64_t r6_print_i64(int64_t), r6_print_u64(uint64_t), peer_total(int64_t);

int64_t runelle_stage6_entry(void) {
    uint64_t h = r6_argv(1);
    const uint8_t *p = (const uint8_t *)r6_tether_ptr(h);
    uint64_t size = r6_len(h);
    int64_t n = 0;
    for (uint64_t i = 0; i < size; ++i) {
        if (p[i] >= '0' && p[i] <= '9') {
            if (__builtin_mul_overflow(n, 10, &n) ||
                __builtin_add_overflow(n, p[i] - '0', &n)) _exit(3);
        }
    }
    r6_tether_exit(h);
    r6_free(h);

    uint64_t before = r6_vheap_alloc_count();
    uint64_t start = r6_clock_ns();
    uint64_t mark = r6_region_enter();
    r6_region_alloc_u64(8);
    int64_t total = peer_total(n);
    r6_region_exit(mark);
    uint64_t end = r6_clock_ns();
    if (before != r6_vheap_alloc_count()) _exit(2);
    r6_print_i64(total);
    r6_print_u64(end - start);
    if (r6_vheap_live_handles()) _exit(2);
    return 0;
}
