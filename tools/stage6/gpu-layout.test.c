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
    R6GpuBinding view = out;
    REQUIRE(r6_gpu_slice(in, 1, 2, 32, 8, &view));
    REQUIRE(view.offset_bytes == 40 && view.binding_bytes == 64 && view.allocation_id == 1);
    REQUIRE(!r6_gpu_slice(in, UINT64_MAX, 1, 32, 8, &view));
    REQUIRE(!r6_gpu_slice(in, 0, UINT64_MAX, 32, 8, &view));
    REQUIRE(!r6_gpu_slice(in, 1, 3, 32, 8, &view));
    REQUIRE(!r6_gpu_slice(in, 1, 1, 32, 16, &view));
    REQUIRE(!r6_gpu_slice(in, 1, 0, 32, 8, &view));
    REQUIRE(!r6_gpu_slice(in, 1, 1, 0, 8, &view));
    REQUIRE(!r6_gpu_slice(in, 1, 1, 32, 0, &view));
    REQUIRE(!r6_gpu_slice(in, 1, 1, 32, 8, NULL));
    REQUIRE(view.offset_bytes == 40 && view.binding_bytes == 64 && view.allocation_id == 1);
    REQUIRE(r6_gpu_slice(view, 1, 1, 32, 8, &view));
    REQUIRE(view.offset_bytes == 72 && view.binding_bytes == 32);
    REQUIRE(!r6_gpu_layout_ok(in, view, 1, 4));
    R6GpuTensor t = {3, 4, in, out};
    REQUIRE(r6_gpu_tensor_ok(t, R6_VULKAN, 4, 4));
    REQUIRE(r6_gpu_tensor_ok(t, R6_PTX, 4, 3));
    REQUIRE(!r6_gpu_tensor_ok(t, 0, 4, 4));
    REQUIRE(!r6_gpu_tensor_ok(t, R6_PTX, 3, 3));
    REQUIRE(!r6_gpu_tensor_ok(t, R6_PTX, 4, 2));
    REQUIRE(!r6_gpu_tensor_ok(t, R6_PTX, 4, UINT64_MAX));
    t.rows = 2;
    REQUIRE(!r6_gpu_tensor_ok(t, R6_VULKAN, 4, 3));
    REQUIRE(r6_gpu_tensor_ok(t, R6_PTX, 4, 3));
    t.output = in;
    REQUIRE(!r6_gpu_tensor_ok(t, R6_PTX, 4, 3));
    t.rows = count; t.columns = 16; t.input = wide_in; t.output = wide_out;
    REQUIRE(!r6_gpu_tensor_ok(t, R6_VULKAN, 16, count));
    t.columns = UINT64_MAX;
    REQUIRE(!r6_gpu_tensor_ok(t, R6_PTX, UINT64_MAX, count));
    puts("GPU layout tests passed");
    return 0;
}
