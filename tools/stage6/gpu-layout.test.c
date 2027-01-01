#include "gpu-layout.h"
#include <stdio.h>

#define REQUIRE(condition) do { if (!(condition)) { \
    fprintf(stderr, "layout test line %d failed: %s\n", __LINE__, #condition); \
    return 1; } } while (0)

int main(void) {
    const R6GpuBinding in = {1, 128, 8, 96};
    const R6GpuBinding out = {2, 96, 16, 64};
    REQUIRE(r6_gpu_layout_ok(in, out, 0, 4));
    REQUIRE(r6_gpu_layout_ok(in, out, 3, 4));
    REQUIRE(!r6_gpu_layout_ok(in, out, 4, 4));
    REQUIRE(r6_gpu_layout_ok(in, out, 4, 1));
    REQUIRE(!r6_gpu_layout_ok(in, out, 5, 1));
    REQUIRE(!r6_gpu_layout_ok(in, out, 1, 0));
    REQUIRE(!r6_gpu_layout_ok(in, out, 1, 17));
    REQUIRE(!r6_gpu_layout_ok(in, out, 1, (UINT64_MAX / 8) + 2));
    const R6GpuBinding disjoint_view = {1, 128, 112, 16};
    REQUIRE(!r6_gpu_layout_ok(in, disjoint_view, 1, 4));
    const R6GpuBinding bad[] = {
        {0, 96, 0, 96}, {3, 0, 0, 96}, {3, 96, 0, 0}, {3, 104, 1, 96},
        {3, 96, 8, 96}, {3, 96, 104, 96}, {3, 96, 0, 95}, {3, 96, 0, 88},
        {3, UINT64_MAX, UINT64_MAX - 7, 96}, {3, UINT64_MAX, 96, UINT64_MAX - 31}
    };
    for (unsigned i = 0; i < sizeof bad / sizeof bad[0]; i++) {
        REQUIRE(!r6_gpu_layout_ok(bad[i], out, 0, 4));
        REQUIRE(!r6_gpu_layout_ok(in, bad[i], 0, 4));
    }
    const R6GpuBinding partial = {3, 96, 0, 80};
    REQUIRE(!r6_gpu_layout_ok(partial, out, 1, 4));
    const uint64_t count = UINT32_MAX;
    const R6GpuBinding wide_in = {1, count * 128, 0, count * 128};
    const R6GpuBinding wide_out = {2, count * 16, 0, count * 16};
    REQUIRE(r6_gpu_layout_ok(wide_in, wide_out, count, 16));
    REQUIRE(!r6_gpu_layout_ok(wide_in, wide_out, count + 1, 16));
    REQUIRE(!r6_gpu_layout_ok(wide_in, wide_out, UINT64_MAX, 16));
    puts("GPU layout tests passed");
    return 0;
}
