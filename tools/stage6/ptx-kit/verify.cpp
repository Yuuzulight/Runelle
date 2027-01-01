#include <cuda.h>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <cstdlib>
#include "../gpu-layout.h"
#if defined(MATRIX_CASE) || defined(WINDOW_CASE) || defined(RECT_CASE)
#error Row flags must be supplied by the pinned fixture header
#endif
#include "fixture.h"

#if defined(MATRIX_CASE) + defined(WINDOW_CASE) + defined(RECT_CASE) > 1
#error Ambiguous row fixture
#elif defined(MATRIX_CASE) || defined(WINDOW_CASE) || defined(RECT_CASE)
#if (defined(MATRIX_CASE) && MATRIX_CASE != 1) || (defined(WINDOW_CASE) && WINDOW_CASE != 1) || (defined(RECT_CASE) && RECT_CASE != 1)
#error Unknown row fixture
#endif
static constexpr unsigned columns = 14;
#else
static constexpr unsigned columns = 4;
#endif
static constexpr unsigned inputStride = columns * sizeof(uint64_t);
static_assert(sizeof inputs == 257 * inputStride && sizeof expected == 257 * 16, "fixture ABI");

static void check(CUresult result, const char *operation) {
    if (result == CUDA_SUCCESS) return;
    const char *name = nullptr;
    cuGetErrorName(result, &name);
    std::fprintf(stderr, "%s failed (%d, %s)\n", operation, int(result), name ? name : "unknown");
    std::exit(1);
}
#define CHECK(expr) check((expr), #expr)

// Only live, dedicated cuMemAlloc allocations are accepted by this kit.
// Check the actual allocation extent as well as the requested view size.
static R6GpuBinding binding(CUdeviceptr ptr, size_t bytes) {
    CUdeviceptr base = 0;
    size_t size = 0;
    CHECK(cuMemGetAddressRange(&base, &size, ptr));
    if (!base || ptr != base || ptr % 8 || bytes > size) {
        std::fprintf(stderr, "Invalid CUDA allocation extent or alignment\n");
        std::exit(2);
    }
    return {base, size, 0, bytes};
}

int main() {
    CHECK(cuInit(0));
    CUdevice device;
    CHECK(cuDeviceGet(&device, 0));
    char name[256] = {};
    CHECK(cuDeviceGetName(name, sizeof name, device));
    int major, minor, driver;
    CHECK(cuDriverGetVersion(&driver));
    CHECK(cuDeviceGetAttribute(&major, CU_DEVICE_ATTRIBUTE_COMPUTE_CAPABILITY_MAJOR, device));
    CHECK(cuDeviceGetAttribute(&minor, CU_DEVICE_ATTRIBUTE_COMPUTE_CAPABILITY_MINOR, device));
    std::printf("Device 0: %s, SM %d.%d, driver API %d\n", name, major, minor, driver);
    if (!std::strstr(name, "RTX 5080") || major != 12 || minor != 0 || driver < 12080) {
        std::fprintf(stderr, "Requires RTX 5080 with CUDA 12.8 or newer\n");
        return 2;
    }
    CUcontext context;
    CHECK(cuDevicePrimaryCtxRetain(&context, device));
    CHECK(cuCtxSetCurrent(context));
    CUmodule module;
    CHECK(cuModuleLoadData(&module, kernel));
    CUfunction fn;
    CHECK(cuModuleGetFunction(&fn, module, "runelle_map"));
    constexpr unsigned threads = 128, blocks = 3;
    int threadLimit, gridLimit;
    CHECK(cuFuncGetAttribute(&threadLimit, CU_FUNC_ATTRIBUTE_MAX_THREADS_PER_BLOCK, fn));
    CHECK(cuDeviceGetAttribute(&gridLimit, CU_DEVICE_ATTRIBUTE_MAX_GRID_DIM_X, device));
    if (threadLimit < int(threads) || gridLimit < int(blocks)) {
        std::fprintf(stderr, "Entry exceeds launch limits\n");
        return 2;
    }
    uint64_t results[blocks * threads * 2];
    CUdeviceptr in, out;
    CHECK(cuMemAlloc(&in, sizeof inputs));
    CHECK(cuMemAlloc(&out, sizeof results));
    const auto src = binding(in, sizeof inputs);
    const auto dst = binding(out, sizeof results);
    unsigned long long src_id, dst_id;
    CHECK(cuPointerGetAttribute(&src_id, CU_POINTER_ATTRIBUTE_BUFFER_ID, in));
    CHECK(cuPointerGetAttribute(&dst_id, CU_POINTER_ATTRIBUTE_BUFFER_ID, out));
    if (src_id == dst_id || !r6_gpu_layout_ok(src, dst, 257, columns)) {
        std::fprintf(stderr, "Invalid or aliased CUDA fixture buffers\n");
        return 2;
    }
    CHECK(cuMemcpyHtoD(in, inputs, sizeof inputs));
    unsigned counts[] = {0, 1, 127, 128, 129, 257};
    for (unsigned n : counts) {
        // Use offset views on partial runs. For zero active rows retain
        // one valid backing row and require the whole output unchanged.
        const unsigned first = n == 257 ? 0 : 7;
        R6GpuBinding x, y;
        if (!r6_gpu_slice(src, first, n ? n : 1, inputStride, 8, &x) ||
            !r6_gpu_slice(dst, first, n ? n : 1, 16, 8, &y) ||
            !r6_gpu_tensor_ok({n, columns, x, y}, R6_PTX, columns, blocks * threads) ||
            in > UINT64_MAX - x.offset_bytes || out > UINT64_MAX - y.offset_bytes) {
            std::fprintf(stderr, "Invalid CUDA row layout\n");
            return 2;
        }
        CHECK(cuMemsetD8(out, 0xa5, sizeof results));
        CUdeviceptr input = in + x.offset_bytes, output = out + y.offset_bytes;
        void *args[] = { &input, &output, &n };
        CHECK(cuLaunchKernel(fn, blocks, 1, 1, threads, 1, 1, 0, nullptr, args, nullptr));
        CHECK(cuCtxSynchronize());
        CHECK(cuMemcpyDtoH(results, out, sizeof results));
        for (unsigned i = 0; i < blocks * threads * 2; i++) {
            uint64_t want = i >= 2 * first && i < 2 * (first + n) ? expected[i] : 0xa5a5a5a5a5a5a5a5ULL;
            if (results[i] != want) {
                std::fprintf(stderr, "Mismatch at count=%u row=%u word=%u\n", n, i/2, i%2);
                return 1;
            }
        }
    }
    CHECK(cuMemFree(out));
    CHECK(cuMemFree(in));
    CHECK(cuModuleUnload(module));
    CHECK(cuCtxSetCurrent(nullptr));
    CHECK(cuDevicePrimaryCtxRelease(device));
    std::puts("PASS: six RTX 5080 launches, exact values, statuses and guard words");
}
