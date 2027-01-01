// stdlib/stage6/sort.runelle unsigned LSD sort, including its checked
// count/position arithmetic and scratch allocation lifecycle.
#include <stdint.h>
#include <unistd.h>

extern uint64_t r6_alloc(uint64_t), r6_len(uint64_t), r6_tether_ptr(uint64_t);
extern int64_t r6_tether_exit(uint64_t), r6_free(uint64_t);
extern int64_t r6_copy(uint64_t, uint64_t, uint64_t, uint64_t, uint64_t);

typedef struct { uint64_t *p, cap; } words;
static words tether(uint64_t h) {
    uint64_t *p = (uint64_t *)(uintptr_t)r6_tether_ptr(h);
    return (words){p, r6_len(h) / 8};
}
static uint64_t *slot(words w, uint64_t i) {
    if (i >= w.cap) _exit(2);
    return w.p + i;
}
static uint64_t plus(uint64_t x, uint64_t y) {
    int64_t z;
    if (__builtin_add_overflow((int64_t)x, (int64_t)y, &z)) _exit(3);
    return (uint64_t)z;
}

int64_t radix_sort_u64(uint64_t arr, int64_t n) {
    if (n < 0) _exit(2);
    if (n <= 1) return 0;
    uint64_t len = (uint64_t)n, bytes = len * 8;
    if (r6_len(arr) < bytes) _exit(2);
    uint64_t tmp = r6_alloc(bytes);
    uint64_t counts = r6_alloc(256 * 8);
    words src = tether(arr);
    words dst = tether(tmp);
    words c = tether(counts);
    int in_arr = 1;
    for (unsigned shift = 0; shift < 64; shift += 8) {
        for (unsigned b = 0; b < 256; ++b) *slot(c, b) = 0;
        for (uint64_t i = 0; i < len; ++i) {
            uint64_t *v = slot(c, (*slot(src, i) >> shift) & 255);
            *v = plus(*v, 1);
        }
        if (*slot(c, (*slot(src, 0) >> shift) & 255) == len) continue;
        uint64_t sum = 0;
        for (unsigned b = 0; b < 256; ++b) {
            uint64_t *v = slot(c, b), old = *v;
            *v = sum;
            sum = plus(sum, old);
        }
        for (uint64_t i = 0; i < len; ++i) {
            uint64_t raw = *slot(src, i);
            uint64_t *pos = slot(c, (raw >> shift) & 255);
            *slot(dst, *pos) = raw;
            *pos = plus(*pos, 1);
        }
        words swap = src;
        src = dst;
        dst = swap;
        in_arr = !in_arr;
    }
    r6_tether_exit(counts);
    r6_tether_exit(tmp);
    r6_tether_exit(arr);
    if (!in_arr) r6_copy(arr, 0, tmp, 0, bytes);
    r6_free(counts);
    r6_free(tmp);
    return 0;
}
