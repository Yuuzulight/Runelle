// CUDA Driver API host verifier for pure-Runelle-emitted PTX 8.0+ kernels.
// Loads a .ptx file emitted by runellec-ptx via cuModuleLoadDataEx, launches all
// 5 checked kernels on real NVIDIA hardware, and compares every 16-byte lane
// (value/bits, status, fault_index, pad) against compiler/cuda-kit/oracle.h.
//
// Build (requires CUDA toolkit + NVIDIA driver):
//   nvcc -std=c++17 -O2 -Wall -Wextra compiler/cuda-kit/verify_ptx_driver.cu \
//     -lcuda -o verify_ptx_driver
//
// Usage:
//   ./verify_ptx_driver <path/to/runelle_kernels.ptx>

#include "oracle.h"

#include <cuda.h>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <limits>
#include <sstream>
#include <string>
#include <vector>

using namespace runelle_cuda_kit;

static int g_checks = 0;

static void check_cu(CUresult res, const char* expr) {
    if (res != CUDA_SUCCESS) {
        const char* name = nullptr;
        const char* msg = nullptr;
        cuGetErrorName(res, &name);
        cuGetErrorString(res, &msg);
        std::fprintf(stderr, "CUDA Driver error at %s: %s (%s)\n",
                     expr, name ? name : "UNKNOWN", msg ? msg : "no message");
        std::exit(1);
    }
}

static std::string read_file_text(const char* path) {
    std::ifstream ifs(path, std::ios::binary);
    if (!ifs) {
        std::fprintf(stderr, "Failed to open PTX file: %s\n", path);
        std::exit(2);
    }
    std::ostringstream oss;
    oss << ifs.rdbuf();
    return oss.str();
}

static void oracle_mul_i32(uint32_t count, const int32_t* a, const int32_t* b, LaneI32* out) {
    for (uint32_t i = 0; i < count; ++i) {
        int32_t v = 0;
        const int32_t st = checked_mul_i32_sub(a[i], b[i], &v);
        out[i] = { (st == STATUS_OK) ? v : 0, st, (st == STATUS_OK) ? -1 : static_cast<int32_t>(i), 0 };
    }
}

static void fill_sentinel_i32(std::vector<LaneI32>& buf) {
    for (auto& lane : buf) {
        lane.value = SENTINEL_I32;
        lane.status = STATUS_UNWRITTEN;
        lane.fault_index = -99;
        lane.pad = 0x11223344;
    }
}

static void fill_sentinel_f32(std::vector<LaneF32>& buf) {
    for (auto& lane : buf) {
        lane.bits = SENTINEL_F32;
        lane.status = STATUS_UNWRITTEN;
        lane.fault_index = -99;
        lane.pad = 0x11223344;
    }
}

static void verify_lanes_i32(const char* name, const std::vector<LaneI32>& actual, const std::vector<LaneI32>& exp) {
    if (actual.size() != exp.size()) {
        std::fprintf(stderr, "FAIL [%s]: size mismatch %zu vs %zu\n", name, actual.size(), exp.size());
        std::exit(1);
    }
    for (size_t i = 0; i < actual.size(); ++i) {
        if (actual[i].status == STATUS_UNWRITTEN ||
            actual[i].value != exp[i].value ||
            actual[i].status != exp[i].status ||
            actual[i].fault_index != exp[i].fault_index ||
            actual[i].pad != 0) {
            std::fprintf(stderr,
                "FAIL [%s] lane=%zu: actual=(%d, st=%d, fi=%d, pad=%d) expected=(%d, st=%d, fi=%d, pad=0)\n",
                name, i,
                actual[i].value, actual[i].status, actual[i].fault_index, actual[i].pad,
                exp[i].value, exp[i].status, exp[i].fault_index);
            std::exit(1);
        }
        ++g_checks;
    }
}

static void verify_lanes_f32(const char* name, const std::vector<LaneF32>& actual, const std::vector<LaneF32>& exp) {
    if (actual.size() != exp.size()) {
        std::fprintf(stderr, "FAIL [%s]: size mismatch %zu vs %zu\n", name, actual.size(), exp.size());
        std::exit(1);
    }
    for (size_t i = 0; i < actual.size(); ++i) {
        if (actual[i].status == STATUS_UNWRITTEN ||
            actual[i].bits != exp[i].bits ||
            actual[i].status != exp[i].status ||
            actual[i].fault_index != exp[i].fault_index ||
            actual[i].pad != 0) {
            std::fprintf(stderr,
                "FAIL [%s] lane=%zu: actual=(0x%08x, st=%d, fi=%d, pad=%d) expected=(0x%08x, st=%d, fi=%d, pad=0)\n",
                name, i,
                actual[i].bits, actual[i].status, actual[i].fault_index, actual[i].pad,
                exp[i].bits, exp[i].status, exp[i].fault_index);
            std::exit(1);
        }
        ++g_checks;
    }
}

static CUfunction load_kernel(CUmodule mod, const char* name) {
    CUfunction fn = nullptr;
    check_cu(cuModuleGetFunction(&fn, mod, name), name);
    return fn;
}

static void run_add_i32(CUmodule mod) {
    const int32_t min_i = std::numeric_limits<int32_t>::min();
    const int32_t max_i = std::numeric_limits<int32_t>::max();
    std::vector<int32_t> a = { 5, max_i, max_i, min_i, min_i, 0, -7, 123456 };
    std::vector<int32_t> b = { -2, 0, 1, 0, -1, 0, 7, -123456 };
    uint32_t count = static_cast<uint32_t>(a.size());

    std::vector<LaneI32> exp(count), got(count);
    oracle_add_i32(count, a.data(), b.data(), exp.data());
    fill_sentinel_i32(got);

    CUdeviceptr da = 0, db = 0, dout = 0;
    check_cu(cuMemAlloc(&da, count * sizeof(int32_t)), "cuMemAlloc da");
    check_cu(cuMemAlloc(&db, count * sizeof(int32_t)), "cuMemAlloc db");
    check_cu(cuMemAlloc(&dout, count * sizeof(LaneI32)), "cuMemAlloc dout");
    check_cu(cuMemcpyHtoD(da, a.data(), count * sizeof(int32_t)), "HtoD a");
    check_cu(cuMemcpyHtoD(db, b.data(), count * sizeof(int32_t)), "HtoD b");
    check_cu(cuMemcpyHtoD(dout, got.data(), count * sizeof(LaneI32)), "HtoD sentinel");

    CUfunction fn = load_kernel(mod, "runelle_add_i32");
    void* args[] = { &count, &da, &db, &dout };
    uint32_t threads = 128u;
    uint32_t blocks = (count + threads - 1u) / threads;
    check_cu(cuLaunchKernel(fn, blocks, 1, 1, threads, 1, 1, 0, nullptr, args, nullptr), "launch add_i32");
    check_cu(cuCtxSynchronize(), "sync add_i32");
    check_cu(cuMemcpyDtoH(got.data(), dout, count * sizeof(LaneI32)), "DtoH out");

    cuMemFree(da);
    cuMemFree(db);
    cuMemFree(dout);
    verify_lanes_i32("runelle_add_i32", got, exp);
}

static void run_mul_i32(CUmodule mod) {
    const int32_t min_i = std::numeric_limits<int32_t>::min();
    const int32_t max_i = std::numeric_limits<int32_t>::max();
    std::vector<int32_t> a = { 0, min_i, min_i, max_i, 46340, 46341, -46341, min_i };
    std::vector<int32_t> b = { min_i, 1, -1, 2, 46340, 46341, 46341, 0 };
    uint32_t count = static_cast<uint32_t>(a.size());

    std::vector<LaneI32> exp(count), got(count);
    oracle_mul_i32(count, a.data(), b.data(), exp.data());
    fill_sentinel_i32(got);

    CUdeviceptr da = 0, db = 0, dout = 0;
    check_cu(cuMemAlloc(&da, count * sizeof(int32_t)), "cuMemAlloc da");
    check_cu(cuMemAlloc(&db, count * sizeof(int32_t)), "cuMemAlloc db");
    check_cu(cuMemAlloc(&dout, count * sizeof(LaneI32)), "cuMemAlloc dout");
    check_cu(cuMemcpyHtoD(da, a.data(), count * sizeof(int32_t)), "HtoD a");
    check_cu(cuMemcpyHtoD(db, b.data(), count * sizeof(int32_t)), "HtoD b");
    check_cu(cuMemcpyHtoD(dout, got.data(), count * sizeof(LaneI32)), "HtoD sentinel");

    CUfunction fn = load_kernel(mod, "runelle_mul_i32");
    void* args[] = { &count, &da, &db, &dout };
    uint32_t threads = 128u;
    uint32_t blocks = (count + threads - 1u) / threads;
    check_cu(cuLaunchKernel(fn, blocks, 1, 1, threads, 1, 1, 0, nullptr, args, nullptr), "launch mul_i32");
    check_cu(cuCtxSynchronize(), "sync mul_i32");
    check_cu(cuMemcpyDtoH(got.data(), dout, count * sizeof(LaneI32)), "DtoH out");

    cuMemFree(da);
    cuMemFree(db);
    cuMemFree(dout);
    verify_lanes_i32("runelle_mul_i32", got, exp);
}

static void run_row_sum_i32(CUmodule mod) {
    const int32_t min_i = std::numeric_limits<int32_t>::min();
    const int32_t max_i = std::numeric_limits<int32_t>::max();
    uint32_t rows = 4, cols = 3;
    std::vector<int32_t> data = {
        1, -2, 3,
        max_i, 1, -1,   // strict prefix overflow at col=1
        min_i, -1, 1,   // strict prefix overflow at col=1
        max_i, -max_i, min_i
    };
    std::vector<LaneI32> exp(rows), got(rows);
    oracle_row_sum_i32(rows, cols, data.data(), exp.data());
    fill_sentinel_i32(got);

    CUdeviceptr ddata = 0, dout = 0;
    check_cu(cuMemAlloc(&ddata, data.size() * sizeof(int32_t)), "cuMemAlloc ddata");
    check_cu(cuMemAlloc(&dout, rows * sizeof(LaneI32)), "cuMemAlloc dout");
    check_cu(cuMemcpyHtoD(ddata, data.data(), data.size() * sizeof(int32_t)), "HtoD data");
    check_cu(cuMemcpyHtoD(dout, got.data(), rows * sizeof(LaneI32)), "HtoD sentinel");

    CUfunction fn = load_kernel(mod, "runelle_row_sum_i32");
    void* args[] = { &rows, &cols, &ddata, &dout };
    check_cu(cuLaunchKernel(fn, 1, 1, 1, 32, 1, 1, 0, nullptr, args, nullptr), "launch row_sum_i32");
    check_cu(cuCtxSynchronize(), "sync row_sum_i32");
    check_cu(cuMemcpyDtoH(got.data(), dout, rows * sizeof(LaneI32)), "DtoH out");

    cuMemFree(ddata);
    cuMemFree(dout);
    verify_lanes_i32("runelle_row_sum_i32", got, exp);
}

static void run_matmul_i32(CUmodule mod) {
    const int32_t min_i = std::numeric_limits<int32_t>::min();
    const int32_t max_i = std::numeric_limits<int32_t>::max();
    MatmulShape s = { 2, 2, 3, 2 };
    std::vector<int32_t> a = {
        1, 2, 3,
        4, 5, 6,
        max_i, 1, -1,
        min_i, 0, 0
    };
    std::vector<int32_t> b = {
        7, 8,
        9, 10,
        11, 12,
        1, -1,
        1, 0,
        1, 0
    };
    uint32_t total = static_cast<uint32_t>(s.batches * s.m * s.n);
    std::vector<LaneI32> exp(total), got(total);
    oracle_matmul_i32(s, a.data(), b.data(), exp.data());
    fill_sentinel_i32(got);

    CUdeviceptr da = 0, db = 0, dout = 0;
    check_cu(cuMemAlloc(&da, a.size() * sizeof(int32_t)), "cuMemAlloc da");
    check_cu(cuMemAlloc(&db, b.size() * sizeof(int32_t)), "cuMemAlloc db");
    check_cu(cuMemAlloc(&dout, total * sizeof(LaneI32)), "cuMemAlloc dout");
    check_cu(cuMemcpyHtoD(da, a.data(), a.size() * sizeof(int32_t)), "HtoD a");
    check_cu(cuMemcpyHtoD(db, b.data(), b.size() * sizeof(int32_t)), "HtoD b");
    check_cu(cuMemcpyHtoD(dout, got.data(), total * sizeof(LaneI32)), "HtoD sentinel");

    CUfunction fn = load_kernel(mod, "runelle_matmul_i32");
    void* args[] = { &s.batches, &s.m, &s.k, &s.n, &da, &db, &dout };
    check_cu(cuLaunchKernel(fn, 1, 1, 1, 32, 1, 1, 0, nullptr, args, nullptr), "launch matmul_i32");
    check_cu(cuCtxSynchronize(), "sync matmul_i32");
    check_cu(cuMemcpyDtoH(got.data(), dout, total * sizeof(LaneI32)), "DtoH out");

    cuMemFree(da);
    cuMemFree(db);
    cuMemFree(dout);
    verify_lanes_i32("runelle_matmul_i32", got, exp);
}

static void run_matmul_f32(CUmodule mod) {
    MatmulShape s = { 1, 2, 3, 2 };
    // Row 0: non-fused FMA counterexample + subnormal + -0.0 canonicalization.
    // Row 1: NaN & Inf input precedence over earlier arithmetic overflow.
    std::vector<uint32_t> a = {
        0x3f800001u, 0xbf800000u, 0x00000003u,
        0x7f7fffffu, 0x7f7fffffu, 0x7fc01234u
    };
    std::vector<uint32_t> b = {
        0x3f7ffffeu, 0x7f800000u,
        0x3f800000u, 0x3f800000u,
        0x3f000000u, 0x3f800000u
    };
    uint32_t total = static_cast<uint32_t>(s.batches * s.m * s.n);
    std::vector<LaneF32> exp(total), got(total);
    oracle_matmul_f32(s, a.data(), b.data(), exp.data());
    fill_sentinel_f32(got);

    CUdeviceptr da = 0, db = 0, dout = 0;
    check_cu(cuMemAlloc(&da, a.size() * sizeof(uint32_t)), "cuMemAlloc da");
    check_cu(cuMemAlloc(&db, b.size() * sizeof(uint32_t)), "cuMemAlloc db");
    check_cu(cuMemAlloc(&dout, total * sizeof(LaneF32)), "cuMemAlloc dout");
    check_cu(cuMemcpyHtoD(da, a.data(), a.size() * sizeof(uint32_t)), "HtoD a");
    check_cu(cuMemcpyHtoD(db, b.data(), b.size() * sizeof(uint32_t)), "HtoD b");
    check_cu(cuMemcpyHtoD(dout, got.data(), total * sizeof(LaneF32)), "HtoD sentinel");

    CUfunction fn = load_kernel(mod, "runelle_matmul_f32");
    void* args[] = { &s.batches, &s.m, &s.k, &s.n, &da, &db, &dout };
    check_cu(cuLaunchKernel(fn, 1, 1, 1, 32, 1, 1, 0, nullptr, args, nullptr), "launch matmul_f32");
    check_cu(cuCtxSynchronize(), "sync matmul_f32");
    check_cu(cuMemcpyDtoH(got.data(), dout, total * sizeof(LaneF32)), "DtoH out");

    cuMemFree(da);
    cuMemFree(db);
    cuMemFree(dout);
    verify_lanes_f32("runelle_matmul_f32", got, exp);
}

int main(int argc, char** argv) {
    if (argc != 2) {
        std::fprintf(stderr, "Usage: %s <path/to/runelle_kernels.ptx>\n", argv[0]);
        return 2;
    }
    const std::string ptx = read_file_text(argv[1]);

    check_cu(cuInit(0), "cuInit");
    int dev_count = 0;
    check_cu(cuDeviceGetCount(&dev_count), "cuDeviceGetCount");
    if (dev_count <= 0) {
        std::fprintf(stderr, "UNVERIFIED: no NVIDIA GPU detected\n");
        return 2;
    }

    CUdevice dev = 0;
    check_cu(cuDeviceGet(&dev, 0), "cuDeviceGet");
    char dev_name[256] = {};
    check_cu(cuDeviceGetName(dev_name, sizeof(dev_name), dev), "cuDeviceGetName");

    CUcontext ctx = nullptr;
    check_cu(cuDevicePrimaryCtxRetain(&ctx, dev), "cuDevicePrimaryCtxRetain");
    check_cu(cuCtxSetCurrent(ctx), "cuCtxSetCurrent");

    char info_log[8192] = {};
    char err_log[8192] = {};
    CUjit_option opts[] = {
        CU_JIT_INFO_LOG_BUFFER,
        CU_JIT_INFO_LOG_BUFFER_SIZE_BYTES,
        CU_JIT_ERROR_LOG_BUFFER,
        CU_JIT_ERROR_LOG_BUFFER_SIZE_BYTES
    };
    void* opt_vals[] = {
        info_log,
        reinterpret_cast<void*>(static_cast<uintptr_t>(sizeof(info_log))),
        err_log,
        reinterpret_cast<void*>(static_cast<uintptr_t>(sizeof(err_log)))
    };

    CUmodule mod = nullptr;
    CUresult load_res = cuModuleLoadDataEx(&mod, ptx.c_str(), 4, opts, opt_vals);
    if (load_res != CUDA_SUCCESS) {
        std::fprintf(stderr, "cuModuleLoadDataEx failed:\n%s\n", err_log);
        check_cu(load_res, "cuModuleLoadDataEx");
    }

    run_add_i32(mod);
    run_mul_i32(mod);
    run_row_sum_i32(mod);
    run_matmul_i32(mod);
    run_matmul_f32(mod);

    check_cu(cuModuleUnload(mod), "cuModuleUnload");
    check_cu(cuDevicePrimaryCtxRelease(dev), "cuDevicePrimaryCtxRelease");

    std::printf("Pure-Runelle PTX GPU check passed (%d lane checks) on %s\n", g_checks, dev_name);
    return 0;
}
