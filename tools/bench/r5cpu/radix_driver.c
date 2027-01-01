#define _POSIX_C_SOURCE 200809L
#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

extern uint64_t r6_alloc(uint64_t), r6_tether_ptr(uint64_t);
extern int64_t r6_free(uint64_t), r6_tether_exit(uint64_t);
extern uint64_t r6_vheap_live_bytes(void), r6_vheap_live_handles(void);
extern int64_t radix_sort_u64(uint64_t, int64_t);

static uint64_t ns(void) {
    struct timespec t;
    if (clock_gettime(CLOCK_MONOTONIC, &t)) exit(1);
    return t.tv_sec * UINT64_C(1000000000) + t.tv_nsec;
}

static uint64_t next(uint64_t *s) {
    *s ^= *s << 13;
    *s ^= *s >> 7;
    *s ^= *s << 17;
    return *s;
}
static int compare(const void *p, const void *q) {
    uint64_t a = *(const uint64_t *)p, b = *(const uint64_t *)q;
    return (a > b) - (a < b);
}
typedef struct { uint64_t h, n, *reference; } sample;

static sample create(uint64_t n, uint64_t mask, uint64_t *seed, uint64_t *digest) {
    sample s = {r6_alloc((n + 1) * 8), n, malloc((n + 1) * 8)};
    if (!s.reference) exit(1);
    uint64_t *words = (uint64_t *)(uintptr_t)r6_tether_ptr(s.h);
    for (uint64_t i = 0; i < n; ++i) {
        // Force all active bytes to vary, include duplicates and both extrema.
        uint64_t v = i == 0 ? mask : i == 1 ? 0 : i % 13 ? next(seed) & mask : mask;
        s.reference[i] = words[i] = v;
        *digest = (*digest ^ v) * UINT64_C(1099511628211);
    }
    s.reference[n] = words[n] = UINT64_C(0x9a3587cdef012346);
    r6_tether_exit(s.h);
    return s;
}

static void verify(sample s, uint64_t *digest) {
    qsort(s.reference, s.n, sizeof(uint64_t), compare);
    uint64_t *words = (uint64_t *)(uintptr_t)r6_tether_ptr(s.h);
    if (memcmp(words, s.reference, (s.n + 1) * 8)) exit(1);
    for (uint64_t i = 0; i < s.n; ++i)
        *digest = (*digest ^ words[i]) * UINT64_C(1099511628211);
    r6_tether_exit(s.h);
    r6_free(s.h);
    free(s.reference);
}

int main(int argc, char **argv) {
    if (argc == 1) return 0;
    if (argc == 2) {
        if (!strcmp(argv[1], "check")) {
            uint64_t seed = 7117, digest = 1;
            const uint64_t masks[] = {0, 1, 65535, 0xffffff, UINT64_C(1)<<63,
                                     UINT64_C(0xff0000ff0000ff00), UINT64_MAX};
            for (size_t m = 0; m < sizeof masks / sizeof masks[0]; ++m)
                for (uint64_t n = 0; n <= 257; ++n) {
                    sample s = create(n, masks[m], &seed, &digest);
                    if (radix_sort_u64(s.h, n)) return 1;
                    verify(s, &digest);
                }
            return r6_vheap_live_bytes() || r6_vheap_live_handles();
        }
        uint64_t h = r6_alloc(15);
        memset((void *)(uintptr_t)r6_tether_ptr(h), 0, 15);
        r6_tether_exit(h);
        if (!strcmp(argv[1], "trap")) radix_sort_u64(h, 2);
        if (!strcmp(argv[1], "negative")) radix_sort_u64(h, -1);
        // n*8 wraps to zero. Index 1 must still fault during the histogram.
        if (!strcmp(argv[1], "wrap")) radix_sort_u64(h, INT64_C(1)<<61);
        return 1;
    }
    if (argc != 3 || (strcmp(argv[1], "0") && strcmp(argv[1], "1"))) return 1;
    uint64_t state = strtoul(argv[2], NULL, 10);
    if (!state || state > UINT32_MAX) return 1;
    const uint64_t mask = argv[1][0] == '0' ? UINT64_MAX : UINT64_C(0xffffff);
    enum { BATCH = 8 };
    uint64_t input = 1, output = 1, keys = 0, t = ns();
    sample data[BATCH];
    for (int i = 0; i < BATCH; ++i) {
        uint64_t n = 28672 + next(&state) % 8193;
        data[i] = create(n, mask, &state, &input);
        keys += n;
    }
    uint64_t dummy = 1;
    sample warm = create(32768, mask, &state, &dummy);
    uint64_t setup = ns() - t;
    t = ns();
    if (radix_sort_u64(warm.h, warm.n)) return 1;
    uint64_t warmup = ns() - t;
    t = ns();
    for (int i = 0; i < BATCH; ++i)
        if (radix_sort_u64(data[i].h, data[i].n)) return 1;
    uint64_t compute = ns() - t;
    verify(warm, &dummy);
    for (int i = 0; i < BATCH; ++i) verify(data[i], &output);
    if (r6_vheap_live_bytes() || r6_vheap_live_handles()) return 1;
    printf("%" PRIu64 " %" PRIu64 " %" PRIu64 " %" PRIu64 " %" PRIu64 " %" PRIu64 "\n",
           input, output, keys, setup, warmup, compute);
    return 0;
}
