// Keep the original high-level trap tests, PRNG, declarations and clock.
#define main original_driver
#include "original.c"
#undef main

enum { MAX_CASES = 1024, MAX_PASSES = 48 };
static struct sample records[MAX_CASES];
static uint64_t results[MAX_PASSES][MAX_CASES];

static void scan(int count, uint64_t *out) {
    for (int j = 0; j < count; ++j) {
        const struct sample *r = &records[j];
        out[j] = count_events(r->h, r->n, r->required, r->forbidden);
    }
}

static uint64_t validate(int count, const uint64_t *out) {
    uint64_t digest = 0;
    for (int j = 0; j < count; ++j) {
        if (out[j] != records[j].expected) exit(1);
        digest = digest * 31 + out[j];
    }
    return digest;
}

int main(int argc, char **argv) {
    if (argc == 1) return 0;
    if (argc == 2) return original_driver(argc, argv);
    if (argc != 4) return 1;
    uint32_t seed = strtoul(argv[1], NULL, 10);
    int bucket = atoi(argv[2]);
    int rate = atoi(argv[3]);
    if (!seed || bucket < 0 || bucket > 2 || rate < 0 || rate > 102) return 1;

    const int cases[] = {1024, 256, 128}, sweeps[] = {48, 32, 8};
    const uint32_t lo[] = {1, 128, 2048}, hi[] = {63, 512, 8192};
    const int count = cases[bucket], passes = sweeps[bucket];
    uint64_t start = ns(), bytes = 0, matches = 0;
    for (int j = 0; j < count; ++j) {
        struct sample *r = &records[j];
        r->n = lo[bucket] + next(&seed) % (hi[bucket] - lo[bucket] + 1);
        r->required = 1u << (next(&seed) % 8);
        r->forbidden = 0;
        r->h = r6_alloc(r->n + j % 3);
        uint8_t *ptr = (uint8_t *)r6_tether_ptr(r->h);
        uint32_t phase = next(&seed);
        for (uint64_t i = 0; i < r->n; ++i) {
            uint8_t x = next(&seed) >> 24;
            uint64_t roll = next(&seed);
            int match = (roll * 100 >> 32) < (uint64_t)rate;
            if (rate == 101) match = ((i + phase) >> 5) & 1;
            if (rate == 102) match = (i + phase) & 1;
            ptr[i] = match ? x | r->required : x & ~r->required;
            r->expected += match;
        }
        r6_tether_exit(r->h);
        bytes += r->n;
        matches += r->expected;
    }
    uint64_t ready = ns();
    scan(count, results[0]);
    validate(count, results[0]);
    uint64_t begin = ns();
    for (int k = 0; k < passes; ++k) scan(count, results[k]);
    uint64_t end = ns(), digest = 0;
    for (int k = 0; k < passes; ++k) digest += validate(count, results[k]);
    for (int j = 0; j < count; ++j) r6_free(records[j].h);
    if (r6_vheap_live_handles() || r6_vheap_live_bytes()) return 1;
    printf("%" PRIu64 " %" PRIu64 " %" PRIu64 " %d %" PRIu64 " %" PRIu64 " %" PRIu64 "\n",
           bytes * passes, matches * passes, digest, passes * count,
           ready - start, begin - ready, end - begin);
    return 0;
}
