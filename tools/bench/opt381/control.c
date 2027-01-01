#include <stdint.h>
#include <unistd.h>
#include <math.h>

extern uintptr_t r6_tether_ptr(uint64_t);
extern uint64_t r6_len(uint64_t);
extern int64_t r6_tether_exit(uint64_t);

static int64_t product(int64_t a, int64_t b) {
    int64_t v;
    if (__builtin_mul_overflow(a, b, &v)) _exit(3);
    return v;
}

int64_t squared_error(uint64_t h, uint64_t n, int64_t level) {
    const uint8_t *p = (const uint8_t *)r6_tether_ptr(h);
    if (n > r6_len(h)) _exit(2);
    int64_t total = 0;
    for (uint64_t i = 0; i < n; ++i) {
        int64_t d;
        if (__builtin_sub_overflow((int64_t)p[i], level, &d)) _exit(3);
        if (__builtin_add_overflow(total, product(d, d), &total)) _exit(3);
    }
    r6_tether_exit(h);
    return total;
}

uint64_t count_events(uint64_t h, uint64_t n, uint64_t required, uint64_t forbidden) {
    const uint8_t *p = (const uint8_t *)r6_tether_ptr(h);
    if (n > r6_len(h)) _exit(2);
    uint64_t total = 0;
    for (uint64_t i = 0; i < n; ++i)
        total += (p[i] & (required | forbidden)) == required;
    r6_tether_exit(h);
    return total;
}

double dsp_rms_f64(uint64_t h, int64_t n) {
    if (n <= 0) return 0;
    const double *p = (const double *)r6_tether_ptr(h);
    if ((uint64_t)n > r6_len(h) / 8) _exit(2);
    double a = 0, b = 0;
    int64_t i = 0;
    for (; i + 1 < n; i += 2) {
        a += p[i] * p[i];
        b += p[i + 1] * p[i + 1];
    }
    double sum = a + b;
    if (i < n) sum += p[i] * p[i];
    r6_tether_exit(h);
    return sqrt(sum / n);
}
