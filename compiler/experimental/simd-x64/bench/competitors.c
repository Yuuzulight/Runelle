#include <stdint.h>

typedef struct {
    int64_t value;
    uint64_t fuel;
} RunelleResult;

static const int64_t FAULT_OVERFLOW = 2147483648LL;
static const int64_t FAULT_LIMIT    = 2147483650LL;
static const int64_t FAULT_BOUNDS   = 2147483651LL;

// Define SYMBOL_SUFFIX via -DSUFFIX=... at compile time if needed, or link per-binary.
RunelleResult checked_add_i32_comp(int32_t *out, const int32_t *a, const int32_t *b, uint64_t n, uint64_t fuel) {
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

RunelleResult checked_sum_i32_comp(const int32_t *a, uint64_t n, uint64_t fuel) {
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

RunelleResult checked_dot_i32_comp(const int32_t *a, const int32_t *b, uint64_t n, uint64_t fuel) {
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

RunelleResult bytes_scan_json_comp(const uint8_t *buf, uint64_t n, uint64_t start, uint64_t fuel) {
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
