#define _POSIX_C_SOURCE 200809L
#include <assert.h>
#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

typedef uint64_t U;
typedef int64_t I;
extern U r6_alloc(U), r6_tether_ptr(U), r6_vheap_live_handles(void), r6_vheap_live_bytes(void);
extern I r6_free(U), r6_tether_exit(U);
extern I linalg_matvec(U, U, U, I, I);
extern I linalg_matmul(U, U, U, I, I, I);

static U now(void) {
    struct timespec ts;
    if (clock_gettime(CLOCK_MONOTONIC, &ts)) exit(1);
    return ts.tv_sec * UINT64_C(1000000000) + ts.tv_nsec;
}
static U bits(double x) {
    U u;
    memcpy(&u, &x, sizeof u);
    return u;
}
static U digest(U h, double x) {
    return (h ^ bits(x)) * UINT64_C(1099511628211);
}
static double *ptr(U h) { return (double *)(uintptr_t)r6_tether_ptr(h); }

static void fill(double *v, U count, uint32_t *seed, U *hash) {
    for (U i = 0; i < count; i++) {
        uint32_t x = *seed;
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        *seed = x;
        v[i] = (double)x * 0x1p-31 - 1.0;
        *hash = digest(*hash, v[i]);
    }
}

// Independent scalar i-j-p dot products. Matvec reduces even and odd
// columns separately, then folds the final unpaired column after hsum.
static void oracle(double *ref, double *a, double *b, U m, U n, U k, int mv) {
    for (U i = 0; i < m; i++) {
        for (U j = 0; j < n; j++) {
            volatile double s[2] = {0,0};
            U even = mv ? k - k%2 : k;
            for (U p = 0; p < even; p++) {
                U lane = mv ? p%2 : 0;
                s[lane] += a[i*k+p] * b[p*n+j];
            }
            double v = s[0];
            if (mv) v += s[1];
            if (even < k) v += a[i*k+even] * b[even];
            ref[i*n+j] = v;
        }
    }
}

static void bench(int mv, U m, U n, U k, U passes, uint32_t seed, int report) {
    U begin = now(), ih = 1, oh = 1;
    U a = r6_alloc(8*m*k), b = r6_alloc(8*k*n);
    U out[17];
    assert(passes < 17 && (!mv || n == 1));
    for (U t = 0; t <= passes; t++) {
        out[t] = r6_alloc(8*m*n);
        memset(ptr(out[t]), 0xff, 8*m*n);
        r6_tether_exit(out[t]);
    }
    double *ref = malloc(8*m*n);
    assert(ref);
    double *pa = ptr(a);
    double *pb = ptr(b);
    fill(pa, m*k, &seed, &ih);
    fill(pb, k*n, &seed, &ih);
    oracle(ref, pa, pb, m, n, k, mv);
    r6_tether_exit(b);
    r6_tether_exit(a);
    U ready = now();
    U start = ready;
    I rc = 0;
    for (U t = 0; t <= passes; t++) {
        rc |= mv ? linalg_matvec(a,b,out[t],m,k) : linalg_matmul(a,b,out[t],m,n,k);
        if (!t) start = now();
    }
    U end = now();
    assert(!rc);
    for (U t = 0; t <= passes; t++) {
        double *o = ptr(out[t]);
        assert(!memcmp(ref, o, 8*m*n));
        for (U i = 0; i < m*n; i++) oh = digest(oh, o[i]);
        r6_tether_exit(out[t]);
        r6_free(out[t]);
    }
    free(ref);
    r6_free(b);
    r6_free(a);
    assert(!r6_vheap_live_handles() && !r6_vheap_live_bytes());
    if (report) printf("%" PRIu64 " %" PRIu64 " %" PRIu64 " %" PRIu64 " %" PRIu64 " %" PRIu64 "\n",
                       ih,oh,m*n*k*passes,ready-begin,start-ready,end-start);
}

int main(int argc, char **argv) {
    if (argc == 1) return 0;
    if (argc == 2 && !strcmp(argv[1], "check")) {
        assert(linalg_matvec(0,0,0,-1,1) == -1 && linalg_matvec(0,0,0,1,0) == -1);
        assert(linalg_matmul(0,0,0,0,3,2) == -1 && linalg_matmul(0,0,0,5,-3,2) == -1);
        assert(linalg_matmul(0,0,0,1,1,0) == -1);
        for (U k = 1; k <= 9; k++) {
            bench(1, 7, 1, k, 2, 15+k, 0);
            for (U n = 1; n <= 9; n++) bench(0, 7, n, k, 2, 31+n*k, 0);
        }
        return 0;
    }
    if (argc == 2) {
        U a = r6_alloc(8), b = r6_alloc(8), c = r6_alloc(8);
        I big = INT64_C(1)<<32;
        if (!strcmp(argv[1],"trap")) linalg_matmul(a,b,c,1,2,1);
        if (!strcmp(argv[1],"shortmv")) linalg_matvec(a,b,c,1,2);
        if (!strcmp(argv[1],"wrap")) linalg_matmul(a,b,c,big,big,big);
        return 1;
    }
    if (argc != 3) return 1;
    uint32_t seed = strtoul(argv[2],NULL,10);
    if (!seed) return 1;
    switch (atoi(argv[1])) {
        case 0: bench(1,1024,1,1023,8,seed,1); break;
        case 1: bench(1,1024,1,1024,8,seed,1); break;
        case 2: bench(0,128,127,128,3,seed,1); break;
        case 3: bench(0,128,128,128,3,seed,1); break;
        default: return 1;
    }
    return 0;
}
