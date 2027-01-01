#define _POSIX_C_SOURCE 200809L
#include <stdint.h>
#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <math.h>
#include <string.h>
#include <time.h>

extern uint64_t r6_alloc(uint64_t);
extern uintptr_t r6_tether_ptr(uint64_t);
extern int64_t r6_tether_exit(uint64_t);
extern int64_t r6_free(uint64_t);
extern uint64_t r6_vheap_live_handles(void);
extern uint64_t r6_vheap_live_bytes(void);
extern int64_t squared_error(uint64_t, uint64_t, int64_t);
extern uint64_t count_events(uint64_t, uint64_t, uint64_t, uint64_t);
extern double dsp_rms_f64(uint64_t, int64_t);

enum { SQUARED, EVENTS, AUDIO, CASES = 128, PASSES = 16 };
static struct sample {
    uint64_t h, n, required, forbidden, expected;
    int64_t level;
} inputs[CASES];
static uint64_t outputs[PASSES][CASES];

static uint64_t ns(void) {
    struct timespec t;
    if (clock_gettime(CLOCK_MONOTONIC, &t)) exit(1);
    return t.tv_sec * UINT64_C(1000000000) + t.tv_nsec;
}

static uint64_t bits(double x) {
    uint64_t r;
    memcpy(&r, &x, sizeof r);
    return r;
}

static uint32_t next(uint32_t *state) {
    uint32_t x = *state;
    x ^= x << 13;
    x ^= x >> 17;
    x ^= x << 5;
    return *state = x;
}

static uint64_t prepare(int kind, uint32_t seed) {
    uint64_t count = 0;
    for (int j = 0; j < CASES; ++j) {
        struct sample *s = &inputs[j];
        s->n = j < 10 ? (uint64_t)j : 2048 + next(&seed) % 6145;
        count += s->n;
        s->level = (int64_t)(next(&seed) % 512) - 128;
        s->required = 1u << (next(&seed) % 8);
        s->forbidden = (next(&seed) & 255u) & ~s->required;
        s->h = r6_alloc((s->n + (j % 3)) * (kind == AUDIO ? 8 : 1));
        uintptr_t addr = r6_tether_ptr(s->h);
        uint64_t sum = 0;
        for (uint64_t i = 0; i < s->n; ++i) {
            uint8_t x = next(&seed) >> 24;
            if (kind == AUDIO) {
                int v = (int)x - 128;
                ((double *)addr)[i] = v / 128.0;
                sum += v * v;
            } else {
                ((uint8_t *)addr)[i] = x;
                if (kind == EVENTS) {
                    sum += (x & s->required) && !(x & s->forbidden);
                } else {
                    int64_t d = s->level - x;
                    sum += d * d;
                }
            }
        }
        r6_tether_exit(s->h);
        // Binary fractions with < 2^28 total squared numerator are exactly representable.
        s->expected = kind == AUDIO ? bits(s->n ? sqrt((double)sum / (s->n * 16384)) : 0) : sum;
    }
    return count;
}

static void sweep(int kind, uint64_t *out) {
    for (int j = 0; j < CASES; ++j) {
        struct sample s = inputs[j];
        if (kind == SQUARED) out[j] = squared_error(s.h, s.n, s.level);
        else if (kind == EVENTS) out[j] = count_events(s.h, s.n, s.required, s.forbidden);
        else out[j] = bits(dsp_rms_f64(s.h, s.n));
    }
}

static uint64_t check(const uint64_t *out) {
    uint64_t digest = 0;
    for (int j = 0; j < CASES; ++j) {
        if (out[j] != inputs[j].expected) {
            fprintf(stderr, "case %d got %" PRIu64 " expected %" PRIu64 "\n", j, out[j], inputs[j].expected);
            exit(1);
        }
        digest = digest * 31 + out[j];
    }
    return digest;
}

int main(int argc, char **argv) {
    if (argc == 1) return 0;
    if (argc == 2) {
        uint64_t h = r6_alloc(8);
        memset((void *)r6_tether_ptr(h), 0, 8);
        r6_tether_exit(h);
        switch (atoi(argv[1])) {
        case 0: squared_error(h, 9, INT64_MIN); break;
        case 1: count_events(h, 9, 1, 2); break;
        case 2: dsp_rms_f64(h, 2); break;
        case 3: squared_error(h, 1, INT64_MIN); break;
        case 4: squared_error(h, 1, 3037000500LL); break;
        case 5: squared_error(h, 2, 3037000499LL); break;
        }
        return 1; // Every case must trap before this point.
    }
    if (argc != 3) return 1;
    int kind = atoi(argv[1]);
    uint32_t seed = strtoul(argv[2], NULL, 10);
    if (kind < SQUARED || kind > AUDIO || !seed) return 1;
    uint64_t start = ns(), count = prepare(kind, seed), ready = ns();
    sweep(kind, outputs[0]);
    check(outputs[0]);
    uint64_t t = ns();
    for (int k = 0; k < PASSES; ++k) sweep(kind, outputs[k]);
    uint64_t end = ns(), digest = 0;
    for (int k = 0; k < PASSES; ++k) digest += check(outputs[k]);
    for (int j = 0; j < CASES; ++j) r6_free(inputs[j].h);
    if (r6_vheap_live_handles() || r6_vheap_live_bytes()) return 1;
    printf("%" PRIu64 " %" PRIu64 " %" PRIu64 " %" PRIu64 " %" PRIu64 "\n",
           count * PASSES, digest, ready - start, t - ready, end - t);
    return 0;
}
