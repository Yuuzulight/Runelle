// Include the runtime to inspect its private selector without an ABI addition.
#define R6_NO_MAIN
#include "../../bootstrap/linux/x64/stage6/runtime-stage6-vheap.c"
#include <assert.h>

int main(void) {
    unsigned width = 1;
#ifndef R6_DISABLE_AVX
    // Never force execution with a synthetic feature mask.
    assert(!r6_avx_state_enabled(0));
    assert(r6_avx_state_enabled(0x1c000000u));
    for (unsigned bit = 26; bit <= 28; ++bit)
        assert(!r6_avx_state_enabled(~(1u << bit)));
    for (unsigned features = 0; features < 8; ++features) {
        unsigned b = ((features & 1) << 5) | ((features & 2) << 15) | ((features & 4) << 28);
        for (unsigned state = 0; state < 256; ++state) {
            unsigned expected = 1;
            if ((features & 1) && (state & 6) == 6) {
                expected = (features == 7 && (state & 224) == 224) ? 64 : 32;
            }
            assert(r6_byte_width(b, state) == expected);
        }
    }
    width = r6_detect_byte_width();
    if (width >= 32) assert(__builtin_cpu_supports("avx2"));
    if (width == 64) assert(__builtin_cpu_supports("avx512bw"));
#endif

    // The inaccessible page immediately follows the last byte. All offsets
    // relative to a 64-byte boundary occur, with empty, short and full tails.
    size_t page = (size_t)sysconf(_SC_PAGESIZE);
    assert(page >= 257);
    uint8_t *buf = mmap(NULL, page * 2, PROT_READ | PROT_WRITE,
                        MAP_ANONYMOUS | MAP_PRIVATE, -1, 0);
    assert(buf != MAP_FAILED);
    assert(mprotect(buf + page, page, PROT_NONE) == 0);
    for (size_t n = 0; n <= 257; ++n) {
        uint8_t *p = buf + page - n;
        if (n) memset(p, 0xff, n);
        for (size_t pos = 0; pos <= n; ++pos) {
            if (pos < n) p[pos] = 0;
            int expected = pos < n;
            assert(r6_has_zero(p, n) == expected);
            assert(r6_has_zero_scalar(p, n) == expected);
#ifndef R6_DISABLE_AVX
            if (width >= 32) assert(r6_has_zero_avx2(p, n) == expected);
            if (width == 64) assert(r6_has_zero_avx512(p, n) == expected);
#endif
            if (pos < n) p[pos] = 0xff;
        }
    }
    assert(munmap(buf, page * 2) == 0);
    printf("width=%u\n", width);
}
