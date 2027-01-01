// Compile once against the pinned runtime and once against the candidate.
#define R6_NO_MAIN
#include RUNTIME
#include <assert.h>

int main(void) {
    for (unsigned shape = 0; shape < 6; shape++) {
        uint64_t handles[256], lens[256], expected = 0;
        for (unsigned i = 0; i < 256; i++) {
            unsigned n = shape == 0 ? 1 + i % 31 :
                         shape == 1 ? 32 + i % 96 :
                         shape == 2 ? 128 + i % 128 :
                         shape == 3 ? 1 + i : 64 + i % 192;
            unsigned char bytes[256];
            memset(bytes, 65 + (i % 26), n);
            if (shape == 4) bytes[1] = 0;
            if (shape == 5) bytes[n - 1] = 0;
            handles[i] = r6_alloc_with_bytes(bytes, n);
            lens[i] = n;
            expected += shape >= 4 ? 1 : bytes[n - 1];
        }
        for (unsigned sample = 0; sample <= 1; ++sample) {
            unsigned rounds = sample ? 1600 : 5;
            uint64_t sum = 0;
            uint64_t start = r6_clock_ns();
            for (unsigned rep = 0; rep < rounds; rep++) {
                for (unsigned i = 0; i < 256; i++) {
                    unsigned idx = (i * 123 + rep) & 255;
                    char *out = r6_handle_to_cstr(handles[idx]);
                    sum += out ? (unsigned char)out[lens[idx] - 1] : 1;
                    free(out);
                }
            }
            uint64_t elapsed = r6_clock_ns() - start;
            assert(sum == expected * rounds);
            if (sample) printf("%.3f ", elapsed / (256. * rounds));
        }
        for (unsigned i = 0; i < 256; i++) r6_free(handles[i]);
    }
    puts("");
}
