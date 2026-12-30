#define _POSIX_C_SOURCE 200809L
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <time.h>

typedef struct {
    int64_t value;
    uint64_t fuel;
} RunelleResult;

#ifdef USE_RUNELLE_AVX2
extern RunelleResult checked_add_i32_avx2(int32_t *out, const int32_t *a, const int32_t *b, uint64_t n, uint64_t fuel);
extern RunelleResult checked_sum_i32_avx2(const int32_t *a, uint64_t n, uint64_t fuel);
extern RunelleResult checked_dot_i32_avx2(const int32_t *a, const int32_t *b, uint64_t n, uint64_t fuel);
extern RunelleResult bytes_scan_json_avx2(const uint8_t *buf, uint64_t n, uint64_t start, uint64_t fuel);
#define FN_ADD  checked_add_i32_avx2
#define FN_SUM  checked_sum_i32_avx2
#define FN_DOT  checked_dot_i32_avx2
#define FN_JSON bytes_scan_json_avx2
#else
extern RunelleResult checked_add_i32_comp(int32_t *out, const int32_t *a, const int32_t *b, uint64_t n, uint64_t fuel);
extern RunelleResult checked_sum_i32_comp(const int32_t *a, uint64_t n, uint64_t fuel);
extern RunelleResult checked_dot_i32_comp(const int32_t *a, const int32_t *b, uint64_t n, uint64_t fuel);
extern RunelleResult bytes_scan_json_comp(const uint8_t *buf, uint64_t n, uint64_t start, uint64_t fuel);
#define FN_ADD  checked_add_i32_comp
#define FN_SUM  checked_sum_i32_comp
#define FN_DOT  checked_dot_i32_comp
#define FN_JSON bytes_scan_json_comp
#endif

static uint64_t now_ns(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (uint64_t)ts.tv_sec * 1000000000ULL + (uint64_t)ts.tv_nsec;
}

static uint64_t fnv1a_i32(const int32_t *buf, uint64_t n) {
    uint64_t h = 14695981039346656037ULL;
    const uint8_t *p = (const uint8_t *)buf;
    size_t len = (size_t)n * 4;
    for (size_t i = 0; i < len; i++) {
        h ^= p[i];
        h *= 1099511628211ULL;
    }
    return h;
}

static uint64_t rng_state = 0x123456789abcdef1ULL;
static uint32_t xorshift32(void) {
    uint64_t x = rng_state;
    x ^= x << 13;
    x ^= x >> 7;
    x ^= x << 17;
    rng_state = x;
    return (uint32_t)(x >> 16);
}

static volatile int64_t sink_v = 0;
static volatile uint64_t sink_f = 0;

static void *aligned_alloc64(size_t size) {
    void *p = NULL;
    size_t padded = (size + 63) & ~(size_t)63;
    if (posix_memalign(&p, 64, padded ? padded : 64) != 0) {
        fprintf(stderr, "posix_memalign failed\n");
        exit(2);
    }
    memset(p, 0, padded ? padded : 64);
    return p;
}

int main(int argc, char **argv) {
    if (argc != 4) {
        fprintf(stderr, "usage: %s <add|sum|dot|json> <n> <reps>\n", argv[0]);
        return 2;
    }
    const char *kind = argv[1];
    uint64_t n = strtoull(argv[2], NULL, 10);
    uint64_t reps = strtoull(argv[3], NULL, 10);
    uint64_t fuel = n + 1024;
    uint64_t warmup = reps / 10;
    if (warmup < 10) warmup = 10;
    if (warmup > 500) warmup = 500;

    RunelleResult r = { 0, 0 };
    uint64_t bytes_per_call = 0;
    uint64_t out_hash = 0;
    uint64_t t0 = 0, t1 = 0;

    if (strcmp(kind, "add") == 0) {
        int32_t *a = (int32_t *)aligned_alloc64(n * 4);
        int32_t *b = (int32_t *)aligned_alloc64(n * 4);
        int32_t *o = (int32_t *)aligned_alloc64(n * 4);
        for (uint64_t i = 0; i < n; i++) {
            a[i] = (int32_t)((xorshift32() % 200001) - 100000);
            b[i] = (int32_t)((xorshift32() % 200001) - 100000);
        }
        bytes_per_call = n * 12;
        for (uint64_t w = 0; w < warmup; w++) {
            r = FN_ADD(o, a, b, n, fuel);
            sink_v ^= r.value; sink_f ^= r.fuel;
        }
        t0 = now_ns();
        for (uint64_t k = 0; k < reps; k++) {
            r = FN_ADD(o, a, b, n, fuel);
            sink_v ^= r.value; sink_f ^= r.fuel;
        }
        t1 = now_ns();
        out_hash = fnv1a_i32(o, n);
        free(a); free(b); free(o);
    } else if (strcmp(kind, "sum") == 0) {
        int32_t *a = (int32_t *)aligned_alloc64(n * 4);
        for (uint64_t i = 0; i < n; i++) {
            a[i] = (int32_t)((xorshift32() % 100001) - 50000);
        }
        bytes_per_call = n * 4;
        for (uint64_t w = 0; w < warmup; w++) {
            r = FN_SUM(a, n, fuel);
            sink_v ^= r.value; sink_f ^= r.fuel;
        }
        t0 = now_ns();
        for (uint64_t k = 0; k < reps; k++) {
            r = FN_SUM(a, n, fuel);
            sink_v ^= r.value; sink_f ^= r.fuel;
        }
        t1 = now_ns();
        out_hash = (uint64_t)r.value;
        free(a);
    } else if (strcmp(kind, "dot") == 0) {
        int32_t *a = (int32_t *)aligned_alloc64(n * 4);
        int32_t *b = (int32_t *)aligned_alloc64(n * 4);
        for (uint64_t i = 0; i < n; i++) {
            a[i] = (int32_t)((xorshift32() % 601) - 300);
            b[i] = (int32_t)((xorshift32() % 601) - 300);
        }
        bytes_per_call = n * 8;
        for (uint64_t w = 0; w < warmup; w++) {
            r = FN_DOT(a, b, n, fuel);
            sink_v ^= r.value; sink_f ^= r.fuel;
        }
        t0 = now_ns();
        for (uint64_t k = 0; k < reps; k++) {
            r = FN_DOT(a, b, n, fuel);
            sink_v ^= r.value; sink_f ^= r.fuel;
        }
        t1 = now_ns();
        out_hash = (uint64_t)r.value;
        free(a); free(b);
    } else if (strcmp(kind, "json") == 0) {
        uint8_t *s = (uint8_t *)aligned_alloc64(n);
        for (uint64_t i = 0; i < n; i++) {
            uint8_t c = (uint8_t)(' ' + (xorshift32() % 95));
            if (c == '"' || c == '\\') c = 'a';
            s[i] = c;
        }
        if (n >= 5) s[n - 5] = '"';
        uint64_t stop_bytes = (n >= 5) ? (n - 4) : n;
        bytes_per_call = stop_bytes;
        for (uint64_t w = 0; w < warmup; w++) {
            r = FN_JSON(s, n, 0, fuel);
            sink_v ^= r.value; sink_f ^= r.fuel;
        }
        t0 = now_ns();
        for (uint64_t k = 0; k < reps; k++) {
            r = FN_JSON(s, n, 0, fuel);
            sink_v ^= r.value; sink_f ^= r.fuel;
        }
        t1 = now_ns();
        out_hash = (uint64_t)r.value;
        free(s);
    } else {
        fprintf(stderr, "unknown kind: %s\n", kind);
        return 2;
    }

    struct rusage ru;
    getrusage(RUSAGE_SELF, &ru);
    printf("{\"kernel\":\"%s\",\"n\":%llu,\"reps\":%llu,\"elapsed_ns\":%llu,"
           "\"bytes_total\":%llu,\"value\":%lld,\"fuel\":%llu,"
           "\"out_hash\":\"%016llx\",\"rss_kb\":%ld}\n",
           kind,
           (unsigned long long)n,
           (unsigned long long)reps,
           (unsigned long long)(t1 - t0),
           (unsigned long long)(bytes_per_call * reps),
           (long long)r.value,
           (unsigned long long)r.fuel,
           (unsigned long long)out_hash,
           ru.ru_maxrss);
    return 0;
}
