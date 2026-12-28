#include <limits.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static volatile int32_t g_sink = 0;

static void fail_fault(const char *code) {
    fprintf(stderr, "%s\n", code);
    exit(1);
}

static inline int32_t c_add(int32_t a, int32_t b) {
    int32_t out = 0;
    if (__builtin_add_overflow(a, b, &out)) fail_fault("Overflow");
    return out;
}

static inline int32_t c_sub(int32_t a, int32_t b) {
    int32_t out = 0;
    if (__builtin_sub_overflow(a, b, &out)) fail_fault("Overflow");
    return out;
}

static inline int32_t c_mul(int32_t a, int32_t b) {
    int32_t out = 0;
    if (__builtin_mul_overflow(a, b, &out)) fail_fault("Overflow");
    return out;
}

static inline int32_t c_div(int32_t a, int32_t b) {
    if (b == 0) fail_fault("Division");
    if (a == INT32_MIN && b == -1) fail_fault("Overflow");
    return a / b;
}

static int32_t mix(int32_t acc, int32_t i) {
    if (c_sub(i, c_mul(c_div(i, 2), 2)) == 0) {
        return c_add(c_sub(acc, c_div(c_sub(0, c_add(i, 7)), 2)), c_mul(c_sub(i, 200), 3));
    }
    if (i < 200) {
        return c_sub(c_add(acc, c_div(c_add(i, 11), 3)), c_sub(i, 100));
    }
    return c_add(c_sub(acc, c_div(c_add(i, 5), 3)), c_sub(i, 150));
}

static int32_t boundary(int32_t v) {
    return c_add(v, c_add(c_div(c_sub(INT32_MIN, 0), 2), c_sub(c_add(INT32_MAX, 0), 1073741823)));
}

static int32_t run_case(const char *case_name, int32_t iters) {
    if (strcmp(case_name, "valid") == 0) {
        int32_t acc = 17;
        for (int32_t i = 0; i < iters; i++) {
            acc = mix(acc, i);
        }
        return boundary(acc);
    }
    if (strcmp(case_name, "boundary_min") == 0) return c_sub(INT32_MIN, 0);
    if (strcmp(case_name, "boundary_max") == 0) return c_add(INT32_MAX, 0);
    if (strcmp(case_name, "overflow_add") == 0) return c_add(INT32_MAX, 1);
    if (strcmp(case_name, "overflow_sub") == 0) return c_sub(INT32_MIN, 1);
    if (strcmp(case_name, "overflow_mul") == 0) return c_mul(65536, 65536);
    if (strcmp(case_name, "overflow_div_min") == 0) return c_div(INT32_MIN, -1);
    if (strcmp(case_name, "div_zero") == 0) return c_div(1, 0);
    fail_fault("UnknownCase");
    return 0;
}

int main(int argc, char **argv) {
    const char *case_name = "valid";
    long iters = 350;
    long repeat = 1;

    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "--case") == 0 && i + 1 < argc) {
            case_name = argv[++i];
        } else if (strcmp(argv[i], "--iters") == 0 && i + 1 < argc) {
            char *end = NULL;
            iters = strtol(argv[++i], &end, 10);
            if (!end || *end != '\0' || iters < 0 || iters > INT32_MAX) {
                fail_fault("InvalidIters");
            }
        } else if (strcmp(argv[i], "--repeat") == 0 && i + 1 < argc) {
            char *end = NULL;
            repeat = strtol(argv[++i], &end, 10);
            if (!end || *end != '\0' || repeat < 1) {
                fail_fault("InvalidRepeat");
            }
        } else {
            fail_fault("UnknownArgument");
        }
    }

    int32_t last = 0;
    for (long r = 0; r < repeat; r++) {
        last = run_case(case_name, (int32_t)iters);
        g_sink = last;
    }

    printf("%d\n", last);
    return 0;
}
