'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const {
  FAULT_OVERFLOW,
  FAULT_LIMIT,
  FAULT_BOUNDS,
  buildSimdElf,
} = require('./index');

const tensor = require('../../../runtime/tensor');

const C_HARNESS = String.raw`
#define _GNU_SOURCE
#include <assert.h>
#include <limits.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <unistd.h>

typedef struct {
    int64_t value;
    uint64_t fuel;
} RunelleResult;

extern RunelleResult checked_add_i32_avx2(int32_t *out, const int32_t *a, const int32_t *b, uint64_t n, uint64_t fuel);
extern RunelleResult checked_sum_i32_avx2(const int32_t *a, uint64_t n, uint64_t fuel);
extern RunelleResult checked_dot_i32_avx2(const int32_t *a, const int32_t *b, uint64_t n, uint64_t fuel);
extern RunelleResult bytes_scan_json_avx2(const uint8_t *buf, uint64_t n, uint64_t start, uint64_t fuel);

static const int64_t FAULT_OVERFLOW = 2147483648LL;
static const int64_t FAULT_LIMIT    = 2147483650LL;
static const int64_t FAULT_BOUNDS   = 2147483651LL;

static RunelleResult ref_add(int32_t *out, const int32_t *a, const int32_t *b, uint64_t n, uint64_t fuel) {
    if (n == 0) return (RunelleResult){ 0, fuel };
    if (!out || !a || !b) return (RunelleResult){ FAULT_BOUNDS, fuel };
    for (uint64_t i = 0; i < n; i++) {
        if (fuel == 0) return (RunelleResult){ FAULT_LIMIT, 0 };
        fuel--;
        int32_t s;
        if (__builtin_add_overflow(a[i], b[i], &s)) {
            return (RunelleResult){ FAULT_OVERFLOW, fuel };
        }
        out[i] = s;
    }
    return (RunelleResult){ 0, fuel };
}

static RunelleResult ref_sum(const int32_t *a, uint64_t n, uint64_t fuel) {
    if (n == 0) return (RunelleResult){ 0, fuel };
    if (!a) return (RunelleResult){ FAULT_BOUNDS, fuel };
    int32_t acc = 0;
    for (uint64_t i = 0; i < n; i++) {
        if (fuel == 0) return (RunelleResult){ FAULT_LIMIT, 0 };
        fuel--;
        int32_t s;
        if (__builtin_add_overflow(acc, a[i], &s)) {
            return (RunelleResult){ FAULT_OVERFLOW, fuel };
        }
        acc = s;
    }
    return (RunelleResult){ (int64_t)acc, fuel };
}

static RunelleResult ref_dot(const int32_t *a, const int32_t *b, uint64_t n, uint64_t fuel) {
    if (n == 0) return (RunelleResult){ 0, fuel };
    if (!a || !b) return (RunelleResult){ FAULT_BOUNDS, fuel };
    int32_t acc = 0;
    for (uint64_t i = 0; i < n; i++) {
        if (fuel == 0) return (RunelleResult){ FAULT_LIMIT, 0 };
        fuel--;
        int32_t p, s;
        if (__builtin_mul_overflow(a[i], b[i], &p)) {
            return (RunelleResult){ FAULT_OVERFLOW, fuel };
        }
        if (__builtin_add_overflow(acc, p, &s)) {
            return (RunelleResult){ FAULT_OVERFLOW, fuel };
        }
        acc = s;
    }
    return (RunelleResult){ (int64_t)acc, fuel };
}

static RunelleResult ref_json(const uint8_t *buf, uint64_t n, uint64_t start, uint64_t fuel) {
    if (start > n) return (RunelleResult){ FAULT_BOUNDS, fuel };
    if (n == 0) return (RunelleResult){ 0, fuel };
    if (!buf) return (RunelleResult){ FAULT_BOUNDS, fuel };
    for (uint64_t i = start; i < n; i++) {
        if (fuel == 0) return (RunelleResult){ FAULT_LIMIT, 0 };
        fuel--;
        uint8_t c = buf[i];
        if (c == '"' || c == '\\' || c < 0x20 || c >= 0x80) {
            return (RunelleResult){ (int64_t)i, fuel };
        }
    }
    return (RunelleResult){ (int64_t)n, fuel };
}

static uint64_t rng_state = 0x9e3779b97f4a7c15ULL;
static uint32_t xorshift32(void) {
    uint64_t x = rng_state;
    x ^= x << 13;
    x ^= x >> 7;
    x ^= x << 17;
    rng_state = x;
    return (uint32_t)(x >> 16);
}

static int checks = 0;

static void check_eq(RunelleResult got, RunelleResult want, const char *ctx) {
    if (got.value != want.value || got.fuel != want.fuel) {
        fprintf(stderr, "MISMATCH in %s: got (%lld, %llu), want (%lld, %llu)\n",
                ctx, (long long)got.value, (unsigned long long)got.fuel,
                (long long)want.value, (unsigned long long)want.fuel);
        exit(1);
    }
    checks++;
}

static void check_add_case(const int32_t *a, const int32_t *b, uint64_t n, uint64_t fuel, const char *ctx) {
    int32_t *out_got = (int32_t *)malloc((n + 4) * sizeof(int32_t));
    int32_t *out_ref = (int32_t *)malloc((n + 4) * sizeof(int32_t));
    memset(out_got, 0x5a, (n + 4) * sizeof(int32_t));
    memset(out_ref, 0x5a, (n + 4) * sizeof(int32_t));
    RunelleResult g = checked_add_i32_avx2(out_got, a, b, n, fuel);
    RunelleResult w = ref_add(out_ref, a, b, n, fuel);
    check_eq(g, w, ctx);
    if (memcmp(out_got, out_ref, (n + 4) * sizeof(int32_t)) != 0) {
        fprintf(stderr, "OUT BUFFER MISMATCH in %s (n=%llu, fuel=%llu)\n",
                ctx, (unsigned long long)n, (unsigned long long)fuel);
        exit(1);
    }
    checks++;
    free(out_got);
    free(out_ref);
}

static void *alloc_guarded_ro(const void *src, size_t len, void **base_out, size_t *map_len_out) {
    long pgsz = sysconf(_SC_PAGESIZE);
    size_t data_pages = (len + (size_t)pgsz - 1) / (size_t)pgsz;
    if (data_pages == 0) data_pages = 1;
    size_t map_len = (data_pages + 1) * (size_t)pgsz;
    uint8_t *base = (uint8_t *)mmap(NULL, map_len, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    assert(base != MAP_FAILED);
    // Guard page right after input bytes: ANY 1-byte over-read triggers SIGSEGV!
    assert(mprotect(base + data_pages * (size_t)pgsz, (size_t)pgsz, PROT_NONE) == 0);
    uint8_t *ptr = base + data_pages * (size_t)pgsz - len;
    if (len > 0) memcpy(ptr, src, len);
    assert(mprotect(base, data_pages * (size_t)pgsz, PROT_READ) == 0);
    *base_out = base;
    *map_len_out = map_len;
    return ptr;
}

int main(void) {
    const uint64_t sizes[] = { 0, 1, 7, 8, 9, 15, 16, 31, 32, 33, 64, 1024, 4096 };
    const size_t nsizes = sizeof(sizes) / sizeof(sizes[0]);

    // 1. Bounds traps
    int32_t dummy[8] = {0};
    check_eq(checked_add_i32_avx2(NULL, dummy, dummy, 1, 10), (RunelleResult){ FAULT_BOUNDS, 10 }, "add null out");
    check_eq(checked_add_i32_avx2(dummy, NULL, dummy, 1, 10), (RunelleResult){ FAULT_BOUNDS, 10 }, "add null a");
    check_eq(checked_add_i32_avx2(dummy, dummy, NULL, 1, 10), (RunelleResult){ FAULT_BOUNDS, 10 }, "add null b");
    check_eq(checked_add_i32_avx2(NULL, NULL, NULL, 0, 5), (RunelleResult){ 0, 5 }, "add n=0 null");
    check_eq(checked_sum_i32_avx2(NULL, 1, 10), (RunelleResult){ FAULT_BOUNDS, 10 }, "sum null");
    check_eq(checked_sum_i32_avx2(NULL, 0, 5), (RunelleResult){ 0, 5 }, "sum n=0 null");
    check_eq(checked_dot_i32_avx2(NULL, dummy, 1, 10), (RunelleResult){ FAULT_BOUNDS, 10 }, "dot null a");
    check_eq(checked_dot_i32_avx2(dummy, NULL, 1, 10), (RunelleResult){ FAULT_BOUNDS, 10 }, "dot null b");
    check_eq(checked_dot_i32_avx2(NULL, NULL, 0, 5), (RunelleResult){ 0, 5 }, "dot n=0 null");
    check_eq(bytes_scan_json_avx2(NULL, 1, 0, 10), (RunelleResult){ FAULT_BOUNDS, 10 }, "json null");
    check_eq(bytes_scan_json_avx2(NULL, 0, 0, 5), (RunelleResult){ 0, 5 }, "json n=0 null");
    check_eq(bytes_scan_json_avx2((const uint8_t *)"abc", 3, 4, 10), (RunelleResult){ FAULT_BOUNDS, 10 }, "json start>n");
    check_eq(bytes_scan_json_avx2((const uint8_t *)"abc", 3, 3, 10), (RunelleResult){ 3, 10 }, "json start==n");

    // 2. Sweep sizes for add, sum, dot, json (normal + safe fast paths)
    for (size_t si = 0; si < nsizes; si++) {
        uint64_t n = sizes[si];
        int32_t *a = (int32_t *)malloc((n + 4) * sizeof(int32_t));
        int32_t *b = (int32_t *)malloc((n + 4) * sizeof(int32_t));
        uint8_t *s = (uint8_t *)malloc(n + 16);
        for (uint64_t i = 0; i < n; i++) {
            a[i] = (int32_t)((xorshift32() % 201) - 100);
            b[i] = (int32_t)((xorshift32() % 201) - 100);
            s[i] = (uint8_t)(' ' + (xorshift32() % 95));
            if (s[i] == '"' || s[i] == '\\') s[i] = 'a';
        }
        check_add_case(a, b, n, n + 10, "add sweep");
        check_add_case(a, b, n, n, "add exact fuel");
        if (n > 0) check_add_case(a, b, n, n - 1, "add limit n-1");
        check_add_case(a, b, n, 0, "add fuel=0");

        check_eq(checked_sum_i32_avx2(a, n, n + 10), ref_sum(a, n, n + 10), "sum sweep");
        check_eq(checked_sum_i32_avx2(a, n, n), ref_sum(a, n, n), "sum exact fuel");
        if (n > 0) check_eq(checked_sum_i32_avx2(a, n, n - 1), ref_sum(a, n, n - 1), "sum limit n-1");
        check_eq(checked_sum_i32_avx2(a, n, 0), ref_sum(a, n, 0), "sum fuel=0");

        check_eq(checked_dot_i32_avx2(a, b, n, n + 10), ref_dot(a, b, n, n + 10), "dot sweep");
        check_eq(checked_dot_i32_avx2(a, b, n, n), ref_dot(a, b, n, n), "dot exact fuel");
        if (n > 0) check_eq(checked_dot_i32_avx2(a, b, n, n - 1), ref_dot(a, b, n, n - 1), "dot limit n-1");
        check_eq(checked_dot_i32_avx2(a, b, n, 0), ref_dot(a, b, n, 0), "dot fuel=0");

        check_eq(bytes_scan_json_avx2(s, n, 0, n + 10), ref_json(s, n, 0, n + 10), "json sweep clean");
        check_eq(bytes_scan_json_avx2(s, n, 0, n), ref_json(s, n, 0, n), "json exact fuel");
        if (n > 0) check_eq(bytes_scan_json_avx2(s, n, 0, n - 1), ref_json(s, n, 0, n - 1), "json limit n-1");
        check_eq(bytes_scan_json_avx2(s, n, 0, 0), ref_json(s, n, 0, 0), "json fuel=0");

        // Guarded read-only mprotect(PROT_READ) page boundary test for all 4 kernels!
        void *ba, *bb, *bs;
        size_t ma, mb, ms;
        const int32_t *ra = (const int32_t *)alloc_guarded_ro(a, n * sizeof(int32_t), &ba, &ma);
        const int32_t *rb = (const int32_t *)alloc_guarded_ro(b, n * sizeof(int32_t), &bb, &mb);
        const uint8_t *rs = (const uint8_t *)alloc_guarded_ro(s, n, &bs, &ms);
        check_add_case(ra, rb, n, n + 5, "add guarded RO");
        check_eq(checked_sum_i32_avx2(ra, n, n + 5), ref_sum(ra, n, n + 5), "sum guarded RO");
        check_eq(checked_dot_i32_avx2(ra, rb, n, n + 5), ref_dot(ra, rb, n, n + 5), "dot guarded RO");
        check_eq(bytes_scan_json_avx2(rs, n, 0, n + 5), ref_json(rs, n, 0, n + 5), "json guarded RO");
        munmap(ba, ma);
        munmap(bb, mb);
        munmap(bs, ms);

        free(a);
        free(b);
        free(s);
    }

    // 3. Unaligned buffer offsets (+1, +3, +7 bytes)
    {
        uint8_t raw_a[4096 * 4 + 32], raw_b[4096 * 4 + 32], raw_o[4096 * 4 + 32], raw_r[4096 * 4 + 32];
        const size_t offs[] = { 1, 3, 7 };
        for (size_t oi = 0; oi < 3; oi++) {
            size_t off = offs[oi];
            int32_t *ua = (int32_t *)(raw_a + off);
            int32_t *ub = (int32_t *)(raw_b + off);
            int32_t *uo = (int32_t *)(raw_o + off);
            int32_t *ur = (int32_t *)(raw_r + off);
            for (int i = 0; i < 1031; i++) {
                int32_t va = (i % 13) - 6;
                int32_t vb = (i % 17) - 8;
                memcpy(&ua[i], &va, 4);
                memcpy(&ub[i], &vb, 4);
            }
            memset(raw_o, 0x5a, sizeof(raw_o));
            memset(raw_r, 0x5a, sizeof(raw_r));
            check_eq(checked_add_i32_avx2(uo, ua, ub, 1031, 2000), ref_add(ur, ua, ub, 1031, 2000), "add unaligned");
            assert(memcmp(raw_o, raw_r, sizeof(raw_o)) == 0);
            check_eq(checked_sum_i32_avx2(ua, 1031, 2000), ref_sum(ua, 1031, 2000), "sum unaligned");
            check_eq(checked_dot_i32_avx2(ua, ub, 1031, 2000), ref_dot(ua, ub, 1031, 2000), "dot unaligned");

            uint8_t *us = raw_a + off;
            memset(us, 'x', 200);
            us[133] = '\\';
            check_eq(bytes_scan_json_avx2(us, 200, 0, 300), ref_json(us, 200, 0, 300), "json unaligned");
            check_eq(bytes_scan_json_avx2(us, 200, 5, 300), ref_json(us, 200, 5, 300), "json unaligned start=5");
        }
    }

    // 4. INT_MIN / INT_MAX traps & canceling overflows
    {
        int32_t c1[] = { INT_MAX, 1, -1 };
        check_eq(checked_sum_i32_avx2(c1, 3, 10), (RunelleResult){ FAULT_OVERFLOW, 8 }, "sum canceling 3");
        int32_t c2[16] = { 0 };
        c2[9] = INT_MAX; c2[10] = 1; c2[11] = -1;
        check_eq(checked_sum_i32_avx2(c2, 16, 100), (RunelleResult){ FAULT_OVERFLOW, 89 }, "sum canceling in chunk 2");
        check_eq(checked_sum_i32_avx2(c2, 16, 11), (RunelleResult){ FAULT_OVERFLOW, 0 }, "sum canceling fuel==trap+1");
        check_eq(checked_sum_i32_avx2(c2, 16, 10), (RunelleResult){ FAULT_LIMIT, 0 }, "sum canceling limit before trap");

        int32_t c3[16] = { 0 };
        c3[0] = INT_MIN;
        check_eq(checked_sum_i32_avx2(c3, 16, 100), (RunelleResult){ (int64_t)INT_MIN, 84 }, "sum INT_MIN valid");
        c3[1] = -1; c3[2] = 1;
        check_eq(checked_sum_i32_avx2(c3, 16, 100), (RunelleResult){ FAULT_OVERFLOW, 98 }, "sum INT_MIN - 1 + 1 trap");
        c3[1] = 1; c3[2] = 0;
        check_eq(checked_sum_i32_avx2(c3, 16, 100), (RunelleResult){ (int64_t)(INT_MIN + 1), 84 }, "sum INT_MIN + 1 valid");

        // Exact INT32_MAX abs sum stays valid
        int32_t c4[16] = { 0 };
        c4[0] = INT_MAX;
        check_eq(checked_sum_i32_avx2(c4, 16, 100), (RunelleResult){ (int64_t)INT_MAX, 84 }, "sum INT_MAX exact");

        // Dot INT_MIN / INT_MAX / canceling / zero
        int32_t d1[] = { INT_MIN, 1 }, d2[] = { -1, 1 };
        check_eq(checked_dot_i32_avx2(d1, d2, 2, 10), (RunelleResult){ FAULT_OVERFLOW, 9 }, "dot INT_MIN*-1");
        int32_t d3[16] = { 0 }, d4[16] = { 0 };
        for (int i = 0; i < 16; i++) { d3[i] = INT_MIN; d4[i] = 0; }
        check_eq(checked_dot_i32_avx2(d3, d4, 16, 20), (RunelleResult){ 0, 4 }, "dot INT_MIN * 0 == 0");
        d4[13] = 1;
        check_eq(checked_dot_i32_avx2(d3, d4, 16, 20), (RunelleResult){ (int64_t)INT_MIN, 4 }, "dot single INT_MIN * 1");
        d3[14] = 1; d4[14] = -1;
        check_eq(checked_dot_i32_avx2(d3, d4, 16, 20), (RunelleResult){ FAULT_OVERFLOW, 5 }, "dot INT_MIN + -1 trap");
        int32_t d5[16] = { 0 }, d6[16] = { 0 };
        d5[0] = INT_MAX; d6[0] = 1; d5[1] = 1; d6[1] = 1; d5[2] = -1; d6[2] = 1;
        check_eq(checked_dot_i32_avx2(d5, d6, 16, 100), (RunelleResult){ FAULT_OVERFLOW, 98 }, "dot canceling trap");
        int32_t d7[16] = { 0 }, d8[16] = { 0 };
        d7[9] = 46341; d8[9] = 46341;
        check_eq(checked_dot_i32_avx2(d7, d8, 16, 100), (RunelleResult){ FAULT_OVERFLOW, 90 }, "dot mul overflow 46341^2");

        // Large canceling dot where maxA*maxB*n > INT32_MAX (forces fallback, stays exact)
        int32_t d9[64], d10[64];
        for (int i = 0; i < 64; i++) { d9[i] = 10000; d10[i] = (i & 1) ? -10000 : 10000; }
        check_eq(checked_dot_i32_avx2(d9, d10, 64, 100), ref_dot(d9, d10, 64, 100), "dot large canceling");

        // Add overflow at every position 0..19 + fuel-before-overflow + overflow-before-fuel
        for (int pos = 0; pos < 20; pos++) {
            int32_t a[24] = { 0 }, b[24] = { 0 };
            a[pos] = (pos & 1) ? INT_MIN : INT_MAX;
            b[pos] = (pos & 1) ? -1 : 1;
            check_add_case(a, b, 24, 100, "add ovf pos");
            check_add_case(a, b, 24, (uint64_t)pos + 1, "add ovf exact fuel");
            check_add_case(a, b, 24, (uint64_t)pos, "add limit before ovf");
        }

        // In-place aliasing out == a and out == b (both success and trap)
        int32_t ip1[33], ip2[33], ref1[33];
        for (int i = 0; i < 33; i++) { ip1[i] = i * 3; ip2[i] = -i; ref1[i] = i * 3; }
        check_eq(checked_add_i32_avx2(ip1, ip1, ip2, 33, 100), ref_add(ref1, ref1, ip2, 33, 100), "add inplace ok");
        assert(memcmp(ip1, ref1, sizeof(ip1)) == 0);
        ip1[19] = INT_MAX; ip2[19] = 1; ref1[19] = INT_MAX;
        check_eq(checked_add_i32_avx2(ip1, ip1, ip2, 33, 100), ref_add(ref1, ref1, ip2, 33, 100), "add inplace trap");
        assert(memcmp(ip1, ref1, sizeof(ip1)) == 0);
    }

    // 5. Exhaustive JSON byte-class check across all 256 byte values and lanes 0..34
    {
        uint8_t buf[128];
        for (int bv = 0; bv < 256; bv++) {
            memset(buf, 'A', sizeof(buf));
            for (int pos = 0; pos <= 35; pos++) {
                buf[pos] = (uint8_t)bv;
                check_eq(bytes_scan_json_avx2(buf, 80, 0, 100), ref_json(buf, 80, 0, 100), "json all bytes");
                check_eq(bytes_scan_json_avx2(buf, 80, 0, (uint64_t)pos + 1), ref_json(buf, 80, 0, (uint64_t)pos + 1), "json fuel==pos+1");
                check_eq(bytes_scan_json_avx2(buf, 80, 0, (uint64_t)pos), ref_json(buf, 80, 0, (uint64_t)pos), "json fuel==pos");
                buf[pos] = 'A';
            }
        }
    }

    // 6. Seeded fuzzing (250 trials)
    for (int t = 0; t < 250; t++) {
        uint64_t n = xorshift32() % 130;
        uint64_t fuel = xorshift32() % (n + 20);
        int32_t a[130], b[130];
        uint8_t s[130];
        int mode = t % 4;
        for (uint64_t i = 0; i < n; i++) {
            if (mode == 0) {
                a[i] = (int32_t)xorshift32();
                b[i] = (int32_t)xorshift32();
            } else if (mode == 1) {
                a[i] = (int32_t)((xorshift32() % 100001) - 50000);
                b[i] = (int32_t)((xorshift32() % 100001) - 50000);
            } else if (mode == 2) {
                a[i] = (int32_t)((xorshift32() % 2001) - 1000);
                b[i] = (int32_t)((xorshift32() % 2001) - 1000);
            } else {
                a[i] = (int32_t)((xorshift32() % 2) ? INT_MAX : ((xorshift32() % 5) - 2));
                b[i] = (int32_t)((xorshift32() % 2) ? INT_MIN : ((xorshift32() % 5) - 2));
            }
            s[i] = (uint8_t)(((xorshift32() % 64) == 0) ? (xorshift32() % 256) : (' ' + (xorshift32() % 95)));
        }
        check_add_case(a, b, n, fuel, "fuzz add");
        check_eq(checked_sum_i32_avx2(a, n, fuel), ref_sum(a, n, fuel), "fuzz sum");
        check_eq(checked_dot_i32_avx2(a, b, n, fuel), ref_dot(a, b, n, fuel), "fuzz dot");
        uint64_t st = n ? (xorshift32() % (n + 1)) : 0;
        check_eq(bytes_scan_json_avx2(s, n, st, fuel), ref_json(s, n, st, fuel), "fuzz json");
    }

    printf("ALL C PARITY CHECKS PASSED (%d assertions)\n", checks);
    return 0;
}
`;

const C_TENSOR_PARITY = String.raw`
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>

typedef struct { int64_t value; uint64_t fuel; } RunelleResult;
extern RunelleResult checked_add_i32_avx2(int32_t *out, const int32_t *a, const int32_t *b, uint64_t n, uint64_t fuel);
extern RunelleResult checked_sum_i32_avx2(const int32_t *a, uint64_t n, uint64_t fuel);
extern RunelleResult checked_dot_i32_avx2(const int32_t *a, const int32_t *b, uint64_t n, uint64_t fuel);

int main(void) {
    char op[16];
    uint64_t n, fuel;
    while (scanf("%15s %llu %llu", op, (unsigned long long *)&n, (unsigned long long *)&fuel) == 3) {
        int32_t *a = (int32_t *)malloc((n ? n : 1) * sizeof(int32_t));
        int32_t *b = (int32_t *)malloc((n ? n : 1) * sizeof(int32_t));
        int32_t *o = (int32_t *)malloc((n ? n : 1) * sizeof(int32_t));
        for (uint64_t i = 0; i < n; i++) {
            long long v; if (scanf("%lld", &v) != 1) return 2; a[i] = (int32_t)v;
        }
        if (op[0] == 'a' || op[0] == 'd') {
            for (uint64_t i = 0; i < n; i++) {
                long long v; if (scanf("%lld", &v) != 1) return 2; b[i] = (int32_t)v;
            }
        }
        if (op[0] == 'a') {
            RunelleResult r = checked_add_i32_avx2(o, a, b, n, fuel);
            printf("%lld %llu", (long long)r.value, (unsigned long long)r.fuel);
            if (r.value == 0) {
                for (uint64_t i = 0; i < n; i++) printf(" %d", o[i]);
            }
            printf("\n");
        } else if (op[0] == 's') {
            RunelleResult r = checked_sum_i32_avx2(a, n, fuel);
            printf("%lld %llu\n", (long long)r.value, (unsigned long long)r.fuel);
        } else if (op[0] == 'd') {
            RunelleResult r = checked_dot_i32_avx2(a, b, n, fuel);
            printf("%lld %llu\n", (long long)r.value, (unsigned long long)r.fuel);
        }
        free(a); free(b); free(o);
    }
    return 0;
}
`;

function withTempBuild(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-simd-x64-'));
  try {
    const built = buildSimdElf();
    const objPath = path.join(dir, 'runelle_simd.o');
    fs.writeFileSync(objPath, built.object);
    return fn({ dir, objPath, built });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const SKIP_SIMD_X64 = process.platform !== 'linux' || process.arch !== 'x64';

test('ELF64 structure has zero relocations, RW GNU_STACK, and 4 global STT_FUNC symbols', { skip: SKIP_SIMD_X64 }, () => {
  withTempBuild(({ objPath, built }) => {
    const { object, text, symbols } = built;
    assert.equal(object.subarray(0, 4).toString('latin1'), '\x7fELF');
    assert.equal(object[4], 2, 'ELFCLASS64');
    assert.equal(object[5], 1, 'ELFDATA2LSB');
    assert.equal(object.readUInt16LE(16), 1, 'ET_REL');
    assert.equal(object.readUInt16LE(18), 62, 'EM_X86_64');
    assert.equal(object.readUInt16LE(60), 5, '5 sections');
    assert.equal(symbols.length, 4);
    assert(text.length > 0 && text.length < 4096);

    const relocs = execFileSync('readelf', ['-r', objPath], { encoding: 'utf8' });
    assert.match(relocs, /There are no relocations in this file\./);

    const secs = execFileSync('readelf', ['-S', '-W', objPath], { encoding: 'utf8' });
    assert.match(secs, /\.text\s+PROGBITS\s+[0-9a-f]+\s+[0-9a-f]+\s+[0-9a-f]+\s+00\s+AX/);
    assert.match(secs, /\.note\.GNU-stack\s+PROGBITS\s+[0-9a-f]+\s+[0-9a-f]+\s+0+\s+00\s+0\s+0\s+1/);

    const syms = execFileSync('readelf', ['-s', '-W', objPath], { encoding: 'utf8' });
    for (const name of [
      'checked_add_i32_avx2',
      'checked_sum_i32_avx2',
      'checked_dot_i32_avx2',
      'bytes_scan_json_avx2',
    ]) {
      assert.match(syms, new RegExp(`FUNC\\s+GLOBAL\\s+DEFAULT\\s+1\\s+${name}\\b`));
    }
  });
});

test('objdump confirms real AVX2 instructions and vzeroupper across all kernels', { skip: SKIP_SIMD_X64 }, () => {
  withTempBuild(({ objPath }) => {
    const disasm = execFileSync('objdump', ['-d', '-M', 'intel', objPath], { encoding: 'utf8' });
    for (const mnemonic of [
      'vpaddd',
      'vpmovmskb',
      'vpcmpeqb',
      'vpcmpgtb',
      'vpmovsxdq',
      'vpmuldq',
      'vpaddq',
      'vpabsd',
      'vpmaxud',
      'vpbroadcastb',
      'vzeroupper',
    ]) {
      assert.match(disasm, new RegExp(`\\b${mnemonic}\\b`), `missing ${mnemonic}`);
    }
    const vzeroCount = (disasm.match(/\bvzeroupper\b/g) || []).length;
    assert(vzeroCount >= 6, `expected >= 6 vzeroupper sites, got ${vzeroCount}`);
  });
});

test('linked C harness passes exhaustive parity, faults, mprotect, unaligned, and fuzzing', { skip: SKIP_SIMD_X64 }, () => {
  withTempBuild(({ dir, objPath }) => {
    const srcPath = path.join(dir, 'test_simd.c');
    const binPath = path.join(dir, 'test_simd');
    fs.writeFileSync(srcPath, C_HARNESS);
    execFileSync('gcc', ['-O2', '-Wall', '-Wextra', srcPath, objPath, '-o', binPath], { stdio: 'inherit' });
    const out = execFileSync(binPath, [], { encoding: 'utf8' });
    assert.match(out, /ALL C PARITY CHECKS PASSED/);
  });
});

test('exact parity with runtime/tensor (add, sum, dot) across sizes and traps', { skip: SKIP_SIMD_X64 }, () => {
  withTempBuild(({ dir, objPath }) => {
    const srcPath = path.join(dir, 'tensor_parity.c');
    const binPath = path.join(dir, 'tensor_parity');
    fs.writeFileSync(srcPath, C_TENSOR_PARITY);
    execFileSync('gcc', ['-O2', srcPath, objPath, '-o', binPath], { stdio: 'inherit' });

    const cases = [];
    for (const n of [1, 7, 8, 9, 15, 16, 31, 32, 33, 64, 1024, 4096]) {
      const a = Array.from({ length: n }, (_, i) => ((i * 37) % 101) - 50);
      const b = Array.from({ length: n }, (_, i) => ((i * 53) % 101) - 50);
      cases.push({ op: 'add', a, b, fuel: n + 5 });
      cases.push({ op: 'sum', a, fuel: n + 5 });
      cases.push({ op: 'dot', a, b, fuel: n + 5 });
    }
    // Overflow trap cases
    cases.push({ op: 'add', a: [2147483647, 1], b: [1, 0], fuel: 10 });
    cases.push({ op: 'sum', a: [2147483647, 1, -1], fuel: 10 });
    cases.push({ op: 'dot', a: [-2147483648, 1], b: [-1, 1], fuel: 10 });
    cases.push({ op: 'dot', a: [46341, 0], b: [46341, 0], fuel: 10 });

    const stdin = cases.map(c => {
      if (c.op === 'sum') return `sum ${c.a.length} ${c.fuel} ${c.a.join(' ')}`;
      return `${c.op} ${c.a.length} ${c.fuel} ${c.a.join(' ')} ${c.b.join(' ')}`;
    }).join('\n') + '\n';

    const lines = execFileSync(binPath, [], { input: stdin, encoding: 'utf8' }).trim().split('\n');
    assert.equal(lines.length, cases.length);

    for (let i = 0; i < cases.length; i++) {
      const c = cases[i];
      const parts = lines[i].split(' ').map(Number);
      const gotVal = parts[0];
      const gotFuel = parts[1];
      const ta = tensor.Tensor.vector(c.a, { dtype: 'i32' });
      if (c.op === 'add') {
        const tb = tensor.Tensor.vector(c.b, { dtype: 'i32' });
        let wantFault = null, wantData = null;
        try {
          wantData = tensor.add(ta, tb, { maxFuel: c.fuel }).toArray();
        } catch (err) {
          wantFault = err.detail.code;
        }
        if (wantFault === 'Overflow') {
          assert.equal(gotVal, FAULT_OVERFLOW, `add overflow case ${i}`);
        } else {
          assert.equal(gotVal, 0, `add ok case ${i}`);
          assert.equal(gotFuel, c.fuel - c.a.length);
          assert.deepEqual(parts.slice(2), wantData);
        }
      } else if (c.op === 'sum') {
        let wantFault = null, wantVal = null;
        try {
          wantVal = tensor.reduce(ta, 'sum', { maxFuel: c.fuel });
        } catch (err) {
          wantFault = err.detail.code;
        }
        if (wantFault === 'Overflow') {
          assert.equal(gotVal, FAULT_OVERFLOW, `sum overflow case ${i}`);
        } else {
          assert.equal(gotVal, wantVal, `sum ok case ${i}`);
          assert.equal(gotFuel, c.fuel - c.a.length);
        }
      } else if (c.op === 'dot') {
        const tb = tensor.Tensor.vector(c.b, { dtype: 'i32' });
        let wantFault = null, wantVal = null;
        try {
          wantVal = tensor.dot(ta, tb, { maxFuel: c.fuel });
        } catch (err) {
          wantFault = err.detail.code;
        }
        if (wantFault === 'Overflow') {
          assert.equal(gotVal, FAULT_OVERFLOW, `dot overflow case ${i}`);
        } else {
          assert.equal(gotVal, wantVal, `dot ok case ${i}`);
          assert.equal(gotFuel, c.fuel - c.a.length);
        }
      }
    }
  });
});

test('fault constants match Runelle contract', () => {
  assert.equal(FAULT_OVERFLOW, 2147483648);
  assert.equal(FAULT_LIMIT, 2147483650);
  assert.equal(FAULT_BOUNDS, 2147483651);
});
