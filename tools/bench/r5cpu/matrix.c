// Row-major binary64, two lanes and scalar tail as in linalg.runelle.
// Compile with -ffp-contract=off and no fast math.
#include <emmintrin.h>
#include <stdint.h>
#include <unistd.h>
typedef uint64_t U;
typedef int64_t I;
extern U r6_tether_ptr(U), r6_len(U);
extern I r6_tether_exit(U);
typedef struct { double *v; U cap; } Matrix;
static Matrix borrow(U h) {
    double *v = (double *)(uintptr_t)r6_tether_ptr(h);
    return (Matrix){v, r6_len(h) / 8};
}
static inline double *at(Matrix a, U i, U width, int guard) {
    if (guard && (i >= a.cap || width > a.cap - i)) _exit(2);
    return a.v + i;
}

// Nonwrapping products and checked capacities bound every row plus lane.
// For wrapped products, keep per-access guards in source order.
static inline __attribute__((always_inline)) void
mv(Matrix a, Matrix x, Matrix o, U m, U k, int guard) {
    for (U i = 0; i < m; i++) {
        __m128d acc = _mm_setzero_pd();
        U p = 0;
        for (; p + 2 <= k; p += 2) {
            __m128d va = _mm_loadu_pd(at(a, i*k+p, 2, guard));
            __m128d vx = _mm_loadu_pd(at(x, p, 2, guard));
            acc = _mm_add_pd(acc, _mm_mul_pd(va, vx));
        }
        double s = _mm_cvtsd_f64(acc) + _mm_cvtsd_f64(_mm_unpackhi_pd(acc, acc));
        if (p < k) {
            double av = *at(a, i*k+p, 1, guard);
            s += av * *at(x, p, 1, guard);
        }
        *at(o, i, 1, guard) = s;
    }
}
I linalg_matvec(U ah, U xh, U oh, I rows, I cols) {
    if (rows <= 0 || cols <= 0) return -1;
    U m = rows, k = cols;
    Matrix a = borrow(ah);
    Matrix x = borrow(xh);
    Matrix o = borrow(oh);
    if (m*k > a.cap || k > x.cap || m > o.cap) _exit(2);
    if (m > UINT64_MAX / k) mv(a, x, o, m, k, 1);
    else mv(a, x, o, m, k, 0);
    r6_tether_exit(oh);
    r6_tether_exit(xh);
    r6_tether_exit(ah);
    return 0;
}

static inline __attribute__((always_inline)) void
mm(Matrix a, Matrix b, Matrix o, U m, U n, U k, int guard) {
    for (U i = 0; i < m; i++) {
        for (U p = 0; p < k; p++) {
            double av = *at(a, i*k+p, 1, guard);
            U j = 0;
            for (; j + 2 <= n; j += 2) {
                __m128d vb = _mm_loadu_pd(at(b, p*n+j, 2, guard));
                double *dst = at(o, i*n+j, 2, guard);
                __m128d vo = _mm_loadu_pd(dst);
                _mm_storeu_pd(dst, _mm_add_pd(vo, _mm_mul_pd(_mm_set1_pd(av), vb)));
            }
            if (j < n) {
                double *dst = at(o, i*n+j, 1, guard);
                *dst += av * *at(b, p*n+j, 1, guard);
            }
        }
    }
}

I linalg_matmul(U ah, U bh, U oh, I rows, I cols, I inner) {
    if (rows <= 0 || cols <= 0 || inner <= 0) return -1;
    U m = rows, n = cols, k = inner;
    Matrix a = borrow(ah);
    Matrix b = borrow(bh);
    Matrix o = borrow(oh);
    if (m*k > a.cap || k*n > b.cap || m*n > o.cap) _exit(2);
    for (U z = 0; z < m*n; z++) o.v[z] = 0.0;
    if (m > UINT64_MAX/k || k > UINT64_MAX/n || m > UINT64_MAX/n)
        mm(a, b, o, m, n, k, 1);
    else mm(a, b, o, m, n, k, 0);
    r6_tether_exit(oh);
    r6_tether_exit(bh);
    r6_tether_exit(ah);
    return 0;
}
