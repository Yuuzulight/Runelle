#include <cuda.h>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <cstdlib>
#include "fixture.h"

static void check(CUresult result, const char *operation) {
    if (result == CUDA_SUCCESS) return;
    const char *name = nullptr;
    cuGetErrorName(result, &name);
    std::fprintf(stderr, "%s failed (%d, %s)\n", operation, int(result), name ? name : "unknown");
    std::exit(1);
}
#define CHECK(expr) check((expr), #expr)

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
    static_assert(sizeof inputs == 257 * 32 && sizeof expected == 257 * 16, "fixture ABI");
    uint64_t results[blocks * threads * 2];
    CUdeviceptr in, out;
    CHECK(cuMemAlloc(&in, sizeof inputs));
    CHECK(cuMemAlloc(&out, sizeof results));
    CHECK(cuMemcpyHtoD(in, inputs, sizeof inputs));
    unsigned counts[] = {0, 1, 127, 128, 129, 257};
    for (unsigned n : counts) {
        CHECK(cuMemsetD8(out, 0xa5, sizeof results));
        void *args[] = { &in, &out, &n };
        CHECK(cuLaunchKernel(fn, blocks, 1, 1, threads, 1, 1, 0, nullptr, args, nullptr));
        CHECK(cuCtxSynchronize());
        CHECK(cuMemcpyDtoH(results, out, sizeof results));
        for (unsigned i = 0; i < blocks * threads * 2; i++) {
            uint64_t want = i < 2 * n ? expected[i] : 0xa5a5a5a5a5a5a5a5ULL;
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
