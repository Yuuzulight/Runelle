// Paired benchmark harness for Runelle CUDA kit (CPU C++ oracle vs checked CUDA vs unchecked CUDA).
// Host build (CPU-only oracle benchmark):
//   g++ -std=c++17 -O2 -Wall -Wextra -Werror -ffp-contract=off -DRUNELLE_HOST_TEST -x c++ compiler/cuda-kit/kit_bench.cu -x none -o kit_bench_host
// RTX 5080 (Blackwell sm_120, CUDA 12.8+) build:
//   nvcc -std=c++17 -O3 -arch=sm_120 --ptxas-options=-v --fmad=false --ftz=false --prec-div=true --prec-sqrt=true compiler/cuda-kit/kit_bench.cu -o kit_bench_cuda
#include "oracle.h"

#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

#if defined(__linux__) || defined(__unix__) || defined(__APPLE__)
#include <sys/resource.h>
#endif

using namespace runelle_cuda_kit;
using SteadyClock = std::chrono::steady_clock;

static inline void compiler_escape(const void* p) {
#if defined(__GNUC__) || defined(__clang__)
    asm volatile("" : : "g"(p) : "memory");
#else
    volatile const void* sink = p;
    (void)sink;
#endif
}

static uint64_t fnv1a_step(uint64_t h, uint32_t v) {
    h ^= v;
    h *= 1099511628211ull;
    return h;
}

static uint64_t hash_i32_lanes(const std::vector<LaneI32>& lanes) {
    uint64_t h = 14695981039346656037ull;
    for (const auto& l : lanes) {
        h = fnv1a_step(h, static_cast<uint32_t>(l.value));
        h = fnv1a_step(h, static_cast<uint32_t>(l.status));
        h = fnv1a_step(h, static_cast<uint32_t>(l.fault_index));
    }
    return h;
}

static uint64_t hash_f32_lanes(const std::vector<LaneF32>& lanes) {
    uint64_t h = 14695981039346656037ull;
    for (const auto& l : lanes) {
        h = fnv1a_step(h, l.bits);
        h = fnv1a_step(h, static_cast<uint32_t>(l.status));
        h = fnv1a_step(h, static_cast<uint32_t>(l.fault_index));
    }
    return h;
}

static double elapsed_ms(SteadyClock::time_point t0, SteadyClock::time_point t1) {
    return std::chrono::duration<double, std::milli>(t1 - t0).count();
}

static int64_t get_peak_rss_kb() {
#if defined(__linux__) || defined(__unix__)
    struct rusage ru{};
    if (getrusage(RUSAGE_SELF, &ru) == 0) {
        return static_cast<int64_t>(ru.ru_maxrss);
    }
#endif
    return -1;
}

static void print_double_array(const std::vector<double>& vals) {
    std::putchar('[');
    for (size_t i = 0; i < vals.size(); ++i) {
        if (i) std::putchar(',');
        std::printf("%.6f", vals[i]);
    }
    std::putchar(']');
}

#ifndef RUNELLE_HOST_TEST
static bool verify_i32(const std::vector<LaneI32>& a, const std::vector<LaneI32>& b) {
    if (a.size() != b.size()) return false;
    for (size_t i = 0; i < a.size(); ++i) {
        if (a[i].status == STATUS_UNWRITTEN ||
            a[i].status != b[i].status ||
            a[i].value != b[i].value ||
            a[i].fault_index != b[i].fault_index) {
            return false;
        }
    }
    return true;
}

static bool verify_f32(const std::vector<LaneF32>& a, const std::vector<LaneF32>& b) {
    if (a.size() != b.size()) return false;
    for (size_t i = 0; i < a.size(); ++i) {
        if (a[i].status == STATUS_UNWRITTEN ||
            a[i].status != b[i].status ||
            a[i].bits != b[i].bits ||
            a[i].fault_index != b[i].fault_index) {
            return false;
        }
    }
    return true;
}

static bool unchecked_matches_i32(const std::vector<int32_t>& unc, const std::vector<LaneI32>& chk) {
    if (unc.size() != chk.size()) return false;
    for (size_t i = 0; i < unc.size(); ++i) {
        if (chk[i].status != STATUS_OK || unc[i] != chk[i].value) return false;
    }
    return true;
}

static bool unchecked_matches_f32(const std::vector<uint32_t>& unc_bits, const std::vector<LaneF32>& chk) {
    if (unc_bits.size() != chk.size()) return false;
    for (size_t i = 0; i < unc_bits.size(); ++i) {
        if (chk[i].status != STATUS_OK || unc_bits[i] != chk[i].bits) return false;
    }
    return true;
}

#define CUDA_CHECK(call) do { \
    cudaError_t err__ = (call); \
    if (err__ != cudaSuccess) { \
        std::fprintf(stderr, "CUDA error at %s: %s\n", #call, cudaGetErrorString(err__)); \
        return false; \
    } \
} while (0)

template <typename T>
struct DeviceBuf {
    T* ptr = nullptr;
    bool alloc(size_t n) {
        if (n == 0) return true;
        return cudaMalloc(&ptr, n * sizeof(T)) == cudaSuccess;
    }
    void release() {
        if (ptr) {
            cudaFree(ptr);
            ptr = nullptr;
        }
    }
    ~DeviceBuf() { release(); }
};

// ---------------------------------------------------------------------------
// Unchecked CUDA baselines (for measuring Runelle checking & strict IEEE
// binary32 overhead on real GPU hardware). Never used as verified output.
// ---------------------------------------------------------------------------

__global__ void unchecked_add_i32(uint32_t count, const int32_t* a, const int32_t* b, int32_t* out) {
    const uint32_t idx = blockIdx.x * blockDim.x + threadIdx.x;
    if (idx < count) {
        out[idx] = static_cast<int32_t>(static_cast<uint32_t>(a[idx]) + static_cast<uint32_t>(b[idx]));
    }
}

__global__ void unchecked_add_i32_vec4(uint32_t count, const int32_t* a, const int32_t* b, int32_t* out) {
    const uint32_t vec_idx = blockIdx.x * blockDim.x + threadIdx.x;
    const uint64_t base64 = static_cast<uint64_t>(vec_idx) * 4ull;
    if (base64 >= static_cast<uint64_t>(count)) return;
    const uint32_t base = static_cast<uint32_t>(base64);
    const bool aligned16 =
        ((reinterpret_cast<uintptr_t>(a) & 15u) == 0u) &&
        ((reinterpret_cast<uintptr_t>(b) & 15u) == 0u) &&
        ((reinterpret_cast<uintptr_t>(out) & 15u) == 0u);
    if (base64 + 4ull <= static_cast<uint64_t>(count) && aligned16) {
        const int4 va = reinterpret_cast<const int4*>(a)[vec_idx];
        const int4 vb = reinterpret_cast<const int4*>(b)[vec_idx];
        int4 vc;
        vc.x = static_cast<int32_t>(static_cast<uint32_t>(va.x) + static_cast<uint32_t>(vb.x));
        vc.y = static_cast<int32_t>(static_cast<uint32_t>(va.y) + static_cast<uint32_t>(vb.y));
        vc.z = static_cast<int32_t>(static_cast<uint32_t>(va.z) + static_cast<uint32_t>(vb.z));
        vc.w = static_cast<int32_t>(static_cast<uint32_t>(va.w) + static_cast<uint32_t>(vb.w));
        reinterpret_cast<int4*>(out)[vec_idx] = vc;
        return;
    }
    for (uint32_t j = 0; j < 4u && (base64 + static_cast<uint64_t>(j)) < static_cast<uint64_t>(count); ++j) {
        out[base + j] = static_cast<int32_t>(static_cast<uint32_t>(a[base + j]) + static_cast<uint32_t>(b[base + j]));
    }
}

__global__ void unchecked_row_sum_i32(uint32_t rows, uint32_t cols, const int32_t* data, int32_t* out) {
    const uint32_t row = blockIdx.x * blockDim.x + threadIdx.x;
    if (row >= rows) return;
    uint32_t acc = 0u;
    const uint64_t base = static_cast<uint64_t>(row) * static_cast<uint64_t>(cols);
    for (uint32_t c = 0; c < cols; ++c) {
        acc += static_cast<uint32_t>(data[base + c]);
    }
    out[row] = static_cast<int32_t>(acc);
}

__global__ void unchecked_dot_f32_batch(
    uint32_t num_dots,
    uint32_t len,
    const float* a,
    const float* b,
    float* out
) {
    const uint32_t idx = blockIdx.x * blockDim.x + threadIdx.x;
    if (idx >= num_dots) return;
    const uint64_t base = static_cast<uint64_t>(idx) * static_cast<uint64_t>(len);
    float acc = 0.0f;
    for (uint32_t i = 0; i < len; ++i) {
        // Explicit fmaf mirrors default nvcc contraction on unchecked CUDA baselines.
        acc = fmaf(a[base + i], b[base + i], acc);
    }
    out[idx] = acc;
}

__global__ void unchecked_matmul_i32(
    int32_t batches,
    int32_t m,
    int32_t k,
    int32_t n,
    const int32_t* a,
    const int32_t* b,
    int32_t* out
) {
    const uint32_t idx = blockIdx.x * blockDim.x + threadIdx.x;
    const uint64_t total = static_cast<uint64_t>(batches) * static_cast<uint64_t>(m) * static_cast<uint64_t>(n);
    if (static_cast<uint64_t>(idx) >= total) return;
    const uint32_t mn = static_cast<uint32_t>(m) * static_cast<uint32_t>(n);
    const uint32_t batch = idx / mn;
    const uint32_t rem = idx % mn;
    const uint32_t row = rem / static_cast<uint32_t>(n);
    const uint32_t col = rem % static_cast<uint32_t>(n);
    const uint64_t a_batch = static_cast<uint64_t>(batch) * static_cast<uint64_t>(m) * static_cast<uint64_t>(k);
    const uint64_t b_batch = static_cast<uint64_t>(batch) * static_cast<uint64_t>(k) * static_cast<uint64_t>(n);
    uint32_t acc = 0u;
    for (int32_t p = 0; p < k; ++p) {
        const uint32_t lhs = static_cast<uint32_t>(a[a_batch + static_cast<uint64_t>(row) * static_cast<uint64_t>(k) + p]);
        const uint32_t rhs = static_cast<uint32_t>(b[b_batch + static_cast<uint64_t>(p) * static_cast<uint64_t>(n) + col]);
        acc += lhs * rhs;
    }
    out[idx] = static_cast<int32_t>(acc);
}

__global__ void unchecked_matmul_i32_tiled(
    int32_t batches,
    int32_t m,
    int32_t k,
    int32_t n,
    const int32_t* a,
    const int32_t* b,
    int32_t* out
) {
    __shared__ int32_t As[16][16], Bs[16][16];
    const int32_t tx = static_cast<int32_t>(threadIdx.x);
    const int32_t ty = static_cast<int32_t>(threadIdx.y);
    const int32_t batch = static_cast<int32_t>(blockIdx.z);
    const int32_t row = static_cast<int32_t>(blockIdx.y) * MATMUL_TILE + ty;
    const int32_t col = static_cast<int32_t>(blockIdx.x) * MATMUL_TILE + tx;
    const bool active = (batch < batches) && (row < m) && (col < n);
    const uint64_t a_batch = static_cast<uint64_t>(batch) * static_cast<uint64_t>(m) * static_cast<uint64_t>(k);
    const uint64_t b_batch = static_cast<uint64_t>(batch) * static_cast<uint64_t>(k) * static_cast<uint64_t>(n);
    const int32_t num_tiles = (k + MATMUL_TILE - 1) / MATMUL_TILE;
    uint32_t acc = 0u;
    for (int32_t t = 0; t < num_tiles; ++t) {
        const int32_t k_base = t * MATMUL_TILE;
        const int32_t a_col = k_base + tx;
        const int32_t b_row = k_base + ty;
        As[ty][tx] = (batch < batches && row < m && a_col < k)
            ? a[a_batch + static_cast<uint64_t>(row) * static_cast<uint64_t>(k) + static_cast<uint64_t>(a_col)]
            : 0;
        Bs[ty][tx] = (batch < batches && b_row < k && col < n)
            ? b[b_batch + static_cast<uint64_t>(b_row) * static_cast<uint64_t>(n) + static_cast<uint64_t>(col)]
            : 0;
        __syncthreads();
        if (active) {
            const int32_t rem_k = k - k_base;
            const int32_t tile_k = (rem_k < MATMUL_TILE) ? rem_k : MATMUL_TILE;
            for (int32_t p = 0; p < tile_k; ++p) {
                acc += static_cast<uint32_t>(As[ty][p]) * static_cast<uint32_t>(Bs[p][tx]);
            }
        }
        __syncthreads();
    }
    if (active) {
        const uint64_t idx =
            static_cast<uint64_t>(batch) * static_cast<uint64_t>(m) * static_cast<uint64_t>(n) +
            static_cast<uint64_t>(row) * static_cast<uint64_t>(n) +
            static_cast<uint64_t>(col);
        out[idx] = static_cast<int32_t>(acc);
    }
}

__global__ void unchecked_matmul_f32(
    int32_t batches,
    int32_t m,
    int32_t k,
    int32_t n,
    const float* a,
    const float* b,
    float* out
) {
    const uint32_t idx = blockIdx.x * blockDim.x + threadIdx.x;
    const uint64_t total = static_cast<uint64_t>(batches) * static_cast<uint64_t>(m) * static_cast<uint64_t>(n);
    if (static_cast<uint64_t>(idx) >= total) return;
    const uint32_t mn = static_cast<uint32_t>(m) * static_cast<uint32_t>(n);
    const uint32_t batch = idx / mn;
    const uint32_t rem = idx % mn;
    const uint32_t row = rem / static_cast<uint32_t>(n);
    const uint32_t col = rem % static_cast<uint32_t>(n);
    const uint64_t a_batch = static_cast<uint64_t>(batch) * static_cast<uint64_t>(m) * static_cast<uint64_t>(k);
    const uint64_t b_batch = static_cast<uint64_t>(batch) * static_cast<uint64_t>(k) * static_cast<uint64_t>(n);
    float acc = 0.0f;
    for (int32_t p = 0; p < k; ++p) {
        acc = fmaf(
            a[a_batch + static_cast<uint64_t>(row) * static_cast<uint64_t>(k) + p],
            b[b_batch + static_cast<uint64_t>(p) * static_cast<uint64_t>(n) + col],
            acc
        );
    }
    out[idx] = acc;
}

__global__ void unchecked_matmul_f32_tiled(
    int32_t batches,
    int32_t m,
    int32_t k,
    int32_t n,
    const float* a,
    const float* b,
    float* out
) {
    __shared__ float As[16][16], Bs[16][16];
    const int32_t tx = static_cast<int32_t>(threadIdx.x);
    const int32_t ty = static_cast<int32_t>(threadIdx.y);
    const int32_t batch = static_cast<int32_t>(blockIdx.z);
    const int32_t row = static_cast<int32_t>(blockIdx.y) * MATMUL_TILE + ty;
    const int32_t col = static_cast<int32_t>(blockIdx.x) * MATMUL_TILE + tx;
    const bool active = (batch < batches) && (row < m) && (col < n);
    const uint64_t a_batch = static_cast<uint64_t>(batch) * static_cast<uint64_t>(m) * static_cast<uint64_t>(k);
    const uint64_t b_batch = static_cast<uint64_t>(batch) * static_cast<uint64_t>(k) * static_cast<uint64_t>(n);
    const int32_t num_tiles = (k + MATMUL_TILE - 1) / MATMUL_TILE;
    float acc = 0.0f;
    for (int32_t t = 0; t < num_tiles; ++t) {
        const int32_t k_base = t * MATMUL_TILE;
        const int32_t a_col = k_base + tx;
        const int32_t b_row = k_base + ty;
        As[ty][tx] = (batch < batches && row < m && a_col < k)
            ? a[a_batch + static_cast<uint64_t>(row) * static_cast<uint64_t>(k) + static_cast<uint64_t>(a_col)]
            : 0.0f;
        Bs[ty][tx] = (batch < batches && b_row < k && col < n)
            ? b[b_batch + static_cast<uint64_t>(b_row) * static_cast<uint64_t>(n) + static_cast<uint64_t>(col)]
            : 0.0f;
        __syncthreads();
        if (active) {
            const int32_t rem_k = k - k_base;
            const int32_t tile_k = (rem_k < MATMUL_TILE) ? rem_k : MATMUL_TILE;
            for (int32_t p = 0; p < tile_k; ++p) {
                acc = fmaf(As[ty][p], Bs[p][tx], acc);
            }
        }
        __syncthreads();
    }
    if (active) {
        const uint64_t idx =
            static_cast<uint64_t>(batch) * static_cast<uint64_t>(m) * static_cast<uint64_t>(n) +
            static_cast<uint64_t>(row) * static_cast<uint64_t>(n) +
            static_cast<uint64_t>(col);
        out[idx] = acc;
    }
}
#endif

struct BenchResult {
    const char* kernel = "";
    const char* shape_desc = "";
    const char* throughput_unit = "GIOP/s";
    uint64_t replay_hash = 0;
    size_t elements = 0;
    uint64_t algo_bytes = 0;
    uint64_t checked_bytes = 0;
    uint64_t ops = 0;
    size_t peak_vram_bytes = 0;
    double cpu_cold_ms = 0.0;
    std::vector<double> cpu_warm_ms;
    bool has_gpu = false;
    double gpu_cold_ms = 0.0;
    std::vector<double> gpu_warm_e2e_ms;
    std::vector<double> gpu_warm_kernel_ms;
    bool has_unchecked = false;
    bool unchecked_fma_used = false;
    bool unchecked_matched_checked = false;
    size_t unchecked_peak_vram_bytes = 0;
    double unchecked_gpu_cold_ms = 0.0;
    std::vector<double> unchecked_gpu_warm_e2e_ms;
    std::vector<double> unchecked_gpu_warm_kernel_ms;
};

static void emit_bench_json(const BenchResult& r, bool trailing_comma) {
    std::printf(
        "{\"kernel\":\"%s\",\"shape\":\"%s\",\"elements\":%zu,"
        "\"algoBytes\":%llu,\"checkedBytes\":%llu,\"ops\":%llu,\"throughputUnit\":\"%s\","
        "\"replayHash\":\"%016llx\",\"peakVramBytes\":%zu,"
        "\"cpuColdMs\":%.6f,\"cpuWarmMs\":",
        r.kernel, r.shape_desc, r.elements,
        static_cast<unsigned long long>(r.algo_bytes),
        static_cast<unsigned long long>(r.checked_bytes),
        static_cast<unsigned long long>(r.ops),
        r.throughput_unit,
        static_cast<unsigned long long>(r.replay_hash),
        r.peak_vram_bytes, r.cpu_cold_ms);
    print_double_array(r.cpu_warm_ms);
    if (r.has_gpu) {
        std::printf(",\"gpuColdMs\":%.6f,\"gpuWarmE2eMs\":", r.gpu_cold_ms);
        print_double_array(r.gpu_warm_e2e_ms);
        std::printf(",\"gpuWarmKernelMs\":");
        print_double_array(r.gpu_warm_kernel_ms);
    }
    if (r.has_unchecked) {
        std::printf(
            ",\"unchecked\":{\"fmaUsed\":%s,\"matchedChecked\":%s,\"peakVramBytes\":%zu,"
            "\"gpuColdMs\":%.6f,\"gpuWarmE2eMs\":",
            r.unchecked_fma_used ? "true" : "false",
            r.unchecked_matched_checked ? "true" : "false",
            r.unchecked_peak_vram_bytes,
            r.unchecked_gpu_cold_ms);
        print_double_array(r.unchecked_gpu_warm_e2e_ms);
        std::printf(",\"gpuWarmKernelMs\":");
        print_double_array(r.unchecked_gpu_warm_kernel_ms);
        std::putchar('}');
    }
    std::printf("}%s\n", trailing_comma ? "," : "");
}

static bool bench_add_i32_variant(bool vec4, bool include_unchecked, int trials, uint32_t seed, BenchResult& res) {
    constexpr uint32_t count = 65536u;
    constexpr uint32_t vec_count = (count + 3u) / 4u;
    constexpr int32_t blocks_scalar = (count + DEFAULT_THREADS - 1u) / DEFAULT_THREADS;
    constexpr int32_t blocks_vec4 = (vec_count + DEFAULT_THREADS - 1u) / DEFAULT_THREADS;
    res.kernel = vec4 ? "add_i32_vec4" : "add_i32";
    res.shape_desc = "[65536]";
    res.throughput_unit = "GIOP/s";
    res.elements = count;
    res.algo_bytes = static_cast<uint64_t>(count) * 3ull * sizeof(int32_t);
    res.checked_bytes = static_cast<uint64_t>(count) * (2ull * sizeof(int32_t) + sizeof(LaneI32));
    res.ops = count;

    std::vector<int32_t> a(count), b(count);
    uint32_t s = seed ^ 0x1111u;
    auto next = [&]() { s = s * 1664525u + 1013904223u; return s; };
    for (uint32_t i = 0; i < count; ++i) {
        a[i] = static_cast<int32_t>(next() % 1000000u) - 500000;
        b[i] = static_cast<int32_t>(next() % 1000000u) - 500000;
    }

    std::vector<LaneI32> cpu_out(count);
    auto t0 = SteadyClock::now();
    if (vec4) oracle_add_i32_vec4(count, a.data(), b.data(), cpu_out.data());
    else oracle_add_i32(count, a.data(), b.data(), cpu_out.data());
    auto t1 = SteadyClock::now();
    res.cpu_cold_ms = elapsed_ms(t0, t1);
    res.replay_hash = hash_i32_lanes(cpu_out);

    for (int t = 0; t < trials; ++t) {
        auto c0 = SteadyClock::now();
        if (vec4) oracle_add_i32_vec4(count, a.data(), b.data(), cpu_out.data());
        else oracle_add_i32(count, a.data(), b.data(), cpu_out.data());
        compiler_escape(cpu_out.data());
        auto c1 = SteadyClock::now();
        res.cpu_warm_ms.push_back(elapsed_ms(c0, c1));
    }

#ifndef RUNELLE_HOST_TEST
    const int32_t blocks = vec4 ? blocks_vec4 : blocks_scalar;
    res.has_gpu = true;
    std::vector<LaneI32> gpu_out(count);
    size_t free_before = 0, total_mem = 0, free_after = 0;
    CUDA_CHECK(cudaMemGetInfo(&free_before, &total_mem));
    (void)total_mem;
    auto g0 = SteadyClock::now();
    DeviceBuf<int32_t> da, db;
    DeviceBuf<LaneI32> dout;
    if (!da.alloc(count) || !db.alloc(count) || !dout.alloc(count)) return false;
    CUDA_CHECK(cudaMemGetInfo(&free_after, &total_mem));
    if (free_before > free_after) res.peak_vram_bytes = free_before - free_after;
    CUDA_CHECK(cudaMemcpy(da.ptr, a.data(), count * sizeof(int32_t), cudaMemcpyHostToDevice));
    CUDA_CHECK(cudaMemcpy(db.ptr, b.data(), count * sizeof(int32_t), cudaMemcpyHostToDevice));
    CUDA_CHECK(cudaMemset(dout.ptr, 0, count * sizeof(LaneI32)));
    if (vec4) kernel_add_i32_vec4<<<blocks, DEFAULT_THREADS>>>(count, da.ptr, db.ptr, dout.ptr);
    else kernel_add_i32<<<blocks, DEFAULT_THREADS>>>(count, da.ptr, db.ptr, dout.ptr);
    CUDA_CHECK(cudaGetLastError());
    CUDA_CHECK(cudaDeviceSynchronize());
    CUDA_CHECK(cudaMemcpy(gpu_out.data(), dout.ptr, count * sizeof(LaneI32), cudaMemcpyDeviceToHost));
    auto g1 = SteadyClock::now();
    res.gpu_cold_ms = elapsed_ms(g0, g1);
    if (!verify_i32(gpu_out, cpu_out)) return false;

    cudaEvent_t ev0{}, ev1{};
    CUDA_CHECK(cudaEventCreate(&ev0));
    CUDA_CHECK(cudaEventCreate(&ev1));
    for (int t = 0; t < trials; ++t) {
        auto w0 = SteadyClock::now();
        CUDA_CHECK(cudaMemcpy(da.ptr, a.data(), count * sizeof(int32_t), cudaMemcpyHostToDevice));
        CUDA_CHECK(cudaMemcpy(db.ptr, b.data(), count * sizeof(int32_t), cudaMemcpyHostToDevice));
        CUDA_CHECK(cudaMemset(dout.ptr, 0, count * sizeof(LaneI32)));
        CUDA_CHECK(cudaEventRecord(ev0));
        if (vec4) kernel_add_i32_vec4<<<blocks, DEFAULT_THREADS>>>(count, da.ptr, db.ptr, dout.ptr);
        else kernel_add_i32<<<blocks, DEFAULT_THREADS>>>(count, da.ptr, db.ptr, dout.ptr);
        CUDA_CHECK(cudaEventRecord(ev1));
        CUDA_CHECK(cudaGetLastError());
        CUDA_CHECK(cudaDeviceSynchronize());
        CUDA_CHECK(cudaMemcpy(gpu_out.data(), dout.ptr, count * sizeof(LaneI32), cudaMemcpyDeviceToHost));
        auto w1 = SteadyClock::now();
        float kms = 0.0f;
        CUDA_CHECK(cudaEventElapsedTime(&kms, ev0, ev1));
        res.gpu_warm_e2e_ms.push_back(elapsed_ms(w0, w1));
        res.gpu_warm_kernel_ms.push_back(static_cast<double>(kms));
        if (!verify_i32(gpu_out, cpu_out)) return false;
    }

    if (include_unchecked) {
        res.has_unchecked = true;
        res.unchecked_fma_used = false;
        dout.release();
        da.release();
        db.release();
        std::vector<int32_t> unc_out(count);
        CUDA_CHECK(cudaMemGetInfo(&free_before, &total_mem));
        auto u0 = SteadyClock::now();
        DeviceBuf<int32_t> uda, udb, udout;
        if (!uda.alloc(count) || !udb.alloc(count) || !udout.alloc(count)) return false;
        CUDA_CHECK(cudaMemGetInfo(&free_after, &total_mem));
        if (free_before > free_after) res.unchecked_peak_vram_bytes = free_before - free_after;
        CUDA_CHECK(cudaMemcpy(uda.ptr, a.data(), count * sizeof(int32_t), cudaMemcpyHostToDevice));
        CUDA_CHECK(cudaMemcpy(udb.ptr, b.data(), count * sizeof(int32_t), cudaMemcpyHostToDevice));
        if (vec4) unchecked_add_i32_vec4<<<blocks, DEFAULT_THREADS>>>(count, uda.ptr, udb.ptr, udout.ptr);
        else unchecked_add_i32<<<blocks, DEFAULT_THREADS>>>(count, uda.ptr, udb.ptr, udout.ptr);
        CUDA_CHECK(cudaGetLastError());
        CUDA_CHECK(cudaDeviceSynchronize());
        CUDA_CHECK(cudaMemcpy(unc_out.data(), udout.ptr, count * sizeof(int32_t), cudaMemcpyDeviceToHost));
        auto u1 = SteadyClock::now();
        res.unchecked_gpu_cold_ms = elapsed_ms(u0, u1);
        res.unchecked_matched_checked = unchecked_matches_i32(unc_out, cpu_out);
        for (int t = 0; t < trials; ++t) {
            auto w0 = SteadyClock::now();
            CUDA_CHECK(cudaMemcpy(uda.ptr, a.data(), count * sizeof(int32_t), cudaMemcpyHostToDevice));
            CUDA_CHECK(cudaMemcpy(udb.ptr, b.data(), count * sizeof(int32_t), cudaMemcpyHostToDevice));
            CUDA_CHECK(cudaEventRecord(ev0));
            if (vec4) unchecked_add_i32_vec4<<<blocks, DEFAULT_THREADS>>>(count, uda.ptr, udb.ptr, udout.ptr);
            else unchecked_add_i32<<<blocks, DEFAULT_THREADS>>>(count, uda.ptr, udb.ptr, udout.ptr);
            CUDA_CHECK(cudaEventRecord(ev1));
            CUDA_CHECK(cudaGetLastError());
            CUDA_CHECK(cudaDeviceSynchronize());
            CUDA_CHECK(cudaMemcpy(unc_out.data(), udout.ptr, count * sizeof(int32_t), cudaMemcpyDeviceToHost));
            auto w1 = SteadyClock::now();
            float kms = 0.0f;
            CUDA_CHECK(cudaEventElapsedTime(&kms, ev0, ev1));
            res.unchecked_gpu_warm_e2e_ms.push_back(elapsed_ms(w0, w1));
            res.unchecked_gpu_warm_kernel_ms.push_back(static_cast<double>(kms));
        }
    }
    cudaEventDestroy(ev1);
    cudaEventDestroy(ev0);
#else
    (void)include_unchecked;
    (void)blocks_scalar;
    (void)blocks_vec4;
#endif
    return true;
}

static bool bench_row_sum_i32(bool include_unchecked, int trials, uint32_t seed, BenchResult& res) {
    constexpr uint32_t rows = 512u;
    constexpr uint32_t cols = 256u;
    constexpr int32_t blocks = (rows + DEFAULT_THREADS - 1u) / DEFAULT_THREADS;
    res.kernel = "row_sum_i32";
    res.shape_desc = "[512,256]";
    res.throughput_unit = "GIOP/s";
    res.elements = rows * cols;
    res.algo_bytes = (static_cast<uint64_t>(rows) * cols + rows) * sizeof(int32_t);
    res.checked_bytes = static_cast<uint64_t>(rows) * cols * sizeof(int32_t) + static_cast<uint64_t>(rows) * sizeof(LaneI32);
    res.ops = static_cast<uint64_t>(rows) * cols;

    std::vector<int32_t> data(rows * cols);
    uint32_t s = seed ^ 0x2222u;
    auto next = [&]() { s = s * 1664525u + 1013904223u; return s; };
    for (auto& x : data) x = static_cast<int32_t>(next() % 2001u) - 1000;

    std::vector<LaneI32> cpu_out(rows);
    auto t0 = SteadyClock::now();
    oracle_row_sum_i32(rows, cols, data.data(), cpu_out.data());
    auto t1 = SteadyClock::now();
    res.cpu_cold_ms = elapsed_ms(t0, t1);
    res.replay_hash = hash_i32_lanes(cpu_out);

    for (int t = 0; t < trials; ++t) {
        auto c0 = SteadyClock::now();
        oracle_row_sum_i32(rows, cols, data.data(), cpu_out.data());
        compiler_escape(cpu_out.data());
        auto c1 = SteadyClock::now();
        res.cpu_warm_ms.push_back(elapsed_ms(c0, c1));
    }

#ifndef RUNELLE_HOST_TEST
    res.has_gpu = true;
    std::vector<LaneI32> gpu_out(rows);
    size_t free_before = 0, total_mem = 0, free_after = 0;
    CUDA_CHECK(cudaMemGetInfo(&free_before, &total_mem));
    auto g0 = SteadyClock::now();
    DeviceBuf<int32_t> ddata;
    DeviceBuf<LaneI32> dout;
    if (!ddata.alloc(data.size()) || !dout.alloc(rows)) return false;
    CUDA_CHECK(cudaMemGetInfo(&free_after, &total_mem));
    if (free_before > free_after) res.peak_vram_bytes = free_before - free_after;
    CUDA_CHECK(cudaMemcpy(ddata.ptr, data.data(), data.size() * sizeof(int32_t), cudaMemcpyHostToDevice));
    CUDA_CHECK(cudaMemset(dout.ptr, 0, rows * sizeof(LaneI32)));
    kernel_row_sum_i32<<<blocks, DEFAULT_THREADS>>>(rows, cols, ddata.ptr, dout.ptr);
    CUDA_CHECK(cudaGetLastError());
    CUDA_CHECK(cudaDeviceSynchronize());
    CUDA_CHECK(cudaMemcpy(gpu_out.data(), dout.ptr, rows * sizeof(LaneI32), cudaMemcpyDeviceToHost));
    auto g1 = SteadyClock::now();
    res.gpu_cold_ms = elapsed_ms(g0, g1);
    if (!verify_i32(gpu_out, cpu_out)) return false;

    cudaEvent_t ev0{}, ev1{};
    CUDA_CHECK(cudaEventCreate(&ev0));
    CUDA_CHECK(cudaEventCreate(&ev1));
    for (int t = 0; t < trials; ++t) {
        auto w0 = SteadyClock::now();
        CUDA_CHECK(cudaMemcpy(ddata.ptr, data.data(), data.size() * sizeof(int32_t), cudaMemcpyHostToDevice));
        CUDA_CHECK(cudaMemset(dout.ptr, 0, rows * sizeof(LaneI32)));
        CUDA_CHECK(cudaEventRecord(ev0));
        kernel_row_sum_i32<<<blocks, DEFAULT_THREADS>>>(rows, cols, ddata.ptr, dout.ptr);
        CUDA_CHECK(cudaEventRecord(ev1));
        CUDA_CHECK(cudaGetLastError());
        CUDA_CHECK(cudaDeviceSynchronize());
        CUDA_CHECK(cudaMemcpy(gpu_out.data(), dout.ptr, rows * sizeof(LaneI32), cudaMemcpyDeviceToHost));
        auto w1 = SteadyClock::now();
        float kms = 0.0f;
        CUDA_CHECK(cudaEventElapsedTime(&kms, ev0, ev1));
        res.gpu_warm_e2e_ms.push_back(elapsed_ms(w0, w1));
        res.gpu_warm_kernel_ms.push_back(static_cast<double>(kms));
        if (!verify_i32(gpu_out, cpu_out)) return false;
    }

    if (include_unchecked) {
        res.has_unchecked = true;
        res.unchecked_fma_used = false;
        dout.release();
        ddata.release();
        std::vector<int32_t> unc_out(rows);
        CUDA_CHECK(cudaMemGetInfo(&free_before, &total_mem));
        auto u0 = SteadyClock::now();
        DeviceBuf<int32_t> uddata, udout;
        if (!uddata.alloc(data.size()) || !udout.alloc(rows)) return false;
        CUDA_CHECK(cudaMemGetInfo(&free_after, &total_mem));
        if (free_before > free_after) res.unchecked_peak_vram_bytes = free_before - free_after;
        CUDA_CHECK(cudaMemcpy(uddata.ptr, data.data(), data.size() * sizeof(int32_t), cudaMemcpyHostToDevice));
        unchecked_row_sum_i32<<<blocks, DEFAULT_THREADS>>>(rows, cols, uddata.ptr, udout.ptr);
        CUDA_CHECK(cudaGetLastError());
        CUDA_CHECK(cudaDeviceSynchronize());
        CUDA_CHECK(cudaMemcpy(unc_out.data(), udout.ptr, rows * sizeof(int32_t), cudaMemcpyDeviceToHost));
        auto u1 = SteadyClock::now();
        res.unchecked_gpu_cold_ms = elapsed_ms(u0, u1);
        res.unchecked_matched_checked = unchecked_matches_i32(unc_out, cpu_out);
        for (int t = 0; t < trials; ++t) {
            auto w0 = SteadyClock::now();
            CUDA_CHECK(cudaMemcpy(uddata.ptr, data.data(), data.size() * sizeof(int32_t), cudaMemcpyHostToDevice));
            CUDA_CHECK(cudaEventRecord(ev0));
            unchecked_row_sum_i32<<<blocks, DEFAULT_THREADS>>>(rows, cols, uddata.ptr, udout.ptr);
            CUDA_CHECK(cudaEventRecord(ev1));
            CUDA_CHECK(cudaGetLastError());
            CUDA_CHECK(cudaDeviceSynchronize());
            CUDA_CHECK(cudaMemcpy(unc_out.data(), udout.ptr, rows * sizeof(int32_t), cudaMemcpyDeviceToHost));
            auto w1 = SteadyClock::now();
            float kms = 0.0f;
            CUDA_CHECK(cudaEventElapsedTime(&kms, ev0, ev1));
            res.unchecked_gpu_warm_e2e_ms.push_back(elapsed_ms(w0, w1));
            res.unchecked_gpu_warm_kernel_ms.push_back(static_cast<double>(kms));
        }
    }
    cudaEventDestroy(ev1);
    cudaEventDestroy(ev0);
#else
    (void)include_unchecked;
    (void)blocks;
#endif
    return true;
}

static bool bench_dot_f32_batch(bool include_unchecked, int trials, uint32_t seed, BenchResult& res) {
    constexpr uint32_t num_dots = 512u;
    constexpr uint32_t len = 256u;
    constexpr int32_t blocks = (num_dots + DEFAULT_THREADS - 1u) / DEFAULT_THREADS;
    res.kernel = "dot_f32_batch";
    res.shape_desc = "[512,256]";
    res.throughput_unit = "GFLOP/s";
    res.elements = num_dots * len;
    res.algo_bytes = (static_cast<uint64_t>(num_dots) * len * 2ull + num_dots) * sizeof(uint32_t);
    res.checked_bytes = static_cast<uint64_t>(num_dots) * len * 2ull * sizeof(uint32_t) + static_cast<uint64_t>(num_dots) * sizeof(LaneF32);
    res.ops = 2ull * static_cast<uint64_t>(num_dots) * len;

    std::vector<uint32_t> a(num_dots * len), b(num_dots * len);
    uint32_t s = seed ^ 0x3333u;
    auto next = [&]() { s = s * 1664525u + 1013904223u; return s; };
    for (size_t i = 0; i < a.size(); ++i) {
        const uint32_t m1 = next();
        const uint32_t e1 = next();
        a[i] = (m1 & 0x807fffffu) | ((120u + (e1 % 12u)) << 23);
        const uint32_t m2 = next();
        const uint32_t e2 = next();
        b[i] = (m2 & 0x807fffffu) | ((120u + (e2 % 12u)) << 23);
    }

    std::vector<LaneF32> cpu_out(num_dots);
    auto t0 = SteadyClock::now();
    oracle_dot_f32_batch(num_dots, len, a.data(), b.data(), cpu_out.data());
    auto t1 = SteadyClock::now();
    res.cpu_cold_ms = elapsed_ms(t0, t1);
    res.replay_hash = hash_f32_lanes(cpu_out);

    for (int t = 0; t < trials; ++t) {
        auto c0 = SteadyClock::now();
        oracle_dot_f32_batch(num_dots, len, a.data(), b.data(), cpu_out.data());
        compiler_escape(cpu_out.data());
        auto c1 = SteadyClock::now();
        res.cpu_warm_ms.push_back(elapsed_ms(c0, c1));
    }

#ifndef RUNELLE_HOST_TEST
    res.has_gpu = true;
    std::vector<LaneF32> gpu_out(num_dots);
    size_t free_before = 0, total_mem = 0, free_after = 0;
    CUDA_CHECK(cudaMemGetInfo(&free_before, &total_mem));
    auto g0 = SteadyClock::now();
    DeviceBuf<uint32_t> da, db;
    DeviceBuf<LaneF32> dout;
    if (!da.alloc(a.size()) || !db.alloc(b.size()) || !dout.alloc(num_dots)) return false;
    CUDA_CHECK(cudaMemGetInfo(&free_after, &total_mem));
    if (free_before > free_after) res.peak_vram_bytes = free_before - free_after;
    CUDA_CHECK(cudaMemcpy(da.ptr, a.data(), a.size() * sizeof(uint32_t), cudaMemcpyHostToDevice));
    CUDA_CHECK(cudaMemcpy(db.ptr, b.data(), b.size() * sizeof(uint32_t), cudaMemcpyHostToDevice));
    CUDA_CHECK(cudaMemset(dout.ptr, 0, num_dots * sizeof(LaneF32)));
    kernel_dot_f32_batch<<<blocks, DEFAULT_THREADS>>>(num_dots, len, da.ptr, db.ptr, dout.ptr);
    CUDA_CHECK(cudaGetLastError());
    CUDA_CHECK(cudaDeviceSynchronize());
    CUDA_CHECK(cudaMemcpy(gpu_out.data(), dout.ptr, num_dots * sizeof(LaneF32), cudaMemcpyDeviceToHost));
    auto g1 = SteadyClock::now();
    res.gpu_cold_ms = elapsed_ms(g0, g1);
    if (!verify_f32(gpu_out, cpu_out)) return false;

    cudaEvent_t ev0{}, ev1{};
    CUDA_CHECK(cudaEventCreate(&ev0));
    CUDA_CHECK(cudaEventCreate(&ev1));
    for (int t = 0; t < trials; ++t) {
        auto w0 = SteadyClock::now();
        CUDA_CHECK(cudaMemcpy(da.ptr, a.data(), a.size() * sizeof(uint32_t), cudaMemcpyHostToDevice));
        CUDA_CHECK(cudaMemcpy(db.ptr, b.data(), b.size() * sizeof(uint32_t), cudaMemcpyHostToDevice));
        CUDA_CHECK(cudaMemset(dout.ptr, 0, num_dots * sizeof(LaneF32)));
        CUDA_CHECK(cudaEventRecord(ev0));
        kernel_dot_f32_batch<<<blocks, DEFAULT_THREADS>>>(num_dots, len, da.ptr, db.ptr, dout.ptr);
        CUDA_CHECK(cudaEventRecord(ev1));
        CUDA_CHECK(cudaGetLastError());
        CUDA_CHECK(cudaDeviceSynchronize());
        CUDA_CHECK(cudaMemcpy(gpu_out.data(), dout.ptr, num_dots * sizeof(LaneF32), cudaMemcpyDeviceToHost));
        auto w1 = SteadyClock::now();
        float kms = 0.0f;
        CUDA_CHECK(cudaEventElapsedTime(&kms, ev0, ev1));
        res.gpu_warm_e2e_ms.push_back(elapsed_ms(w0, w1));
        res.gpu_warm_kernel_ms.push_back(static_cast<double>(kms));
        if (!verify_f32(gpu_out, cpu_out)) return false;
    }

    if (include_unchecked) {
        res.has_unchecked = true;
        res.unchecked_fma_used = true;
        dout.release();
        da.release();
        db.release();
        std::vector<uint32_t> unc_out(num_dots);
        CUDA_CHECK(cudaMemGetInfo(&free_before, &total_mem));
        auto u0 = SteadyClock::now();
        DeviceBuf<float> uda, udb, udout;
        if (!uda.alloc(a.size()) || !udb.alloc(b.size()) || !udout.alloc(num_dots)) return false;
        CUDA_CHECK(cudaMemGetInfo(&free_after, &total_mem));
        if (free_before > free_after) res.unchecked_peak_vram_bytes = free_before - free_after;
        CUDA_CHECK(cudaMemcpy(uda.ptr, a.data(), a.size() * sizeof(uint32_t), cudaMemcpyHostToDevice));
        CUDA_CHECK(cudaMemcpy(udb.ptr, b.data(), b.size() * sizeof(uint32_t), cudaMemcpyHostToDevice));
        unchecked_dot_f32_batch<<<blocks, DEFAULT_THREADS>>>(num_dots, len, uda.ptr, udb.ptr, udout.ptr);
        CUDA_CHECK(cudaGetLastError());
        CUDA_CHECK(cudaDeviceSynchronize());
        CUDA_CHECK(cudaMemcpy(unc_out.data(), udout.ptr, num_dots * sizeof(uint32_t), cudaMemcpyDeviceToHost));
        auto u1 = SteadyClock::now();
        res.unchecked_gpu_cold_ms = elapsed_ms(u0, u1);
        res.unchecked_matched_checked = unchecked_matches_f32(unc_out, cpu_out);
        for (int t = 0; t < trials; ++t) {
            auto w0 = SteadyClock::now();
            CUDA_CHECK(cudaMemcpy(uda.ptr, a.data(), a.size() * sizeof(uint32_t), cudaMemcpyHostToDevice));
            CUDA_CHECK(cudaMemcpy(udb.ptr, b.data(), b.size() * sizeof(uint32_t), cudaMemcpyHostToDevice));
            CUDA_CHECK(cudaEventRecord(ev0));
            unchecked_dot_f32_batch<<<blocks, DEFAULT_THREADS>>>(num_dots, len, uda.ptr, udb.ptr, udout.ptr);
            CUDA_CHECK(cudaEventRecord(ev1));
            CUDA_CHECK(cudaGetLastError());
            CUDA_CHECK(cudaDeviceSynchronize());
            CUDA_CHECK(cudaMemcpy(unc_out.data(), udout.ptr, num_dots * sizeof(uint32_t), cudaMemcpyDeviceToHost));
            auto w1 = SteadyClock::now();
            float kms = 0.0f;
            CUDA_CHECK(cudaEventElapsedTime(&kms, ev0, ev1));
            res.unchecked_gpu_warm_e2e_ms.push_back(elapsed_ms(w0, w1));
            res.unchecked_gpu_warm_kernel_ms.push_back(static_cast<double>(kms));
        }
    }
    cudaEventDestroy(ev1);
    cudaEventDestroy(ev0);
#else
    (void)include_unchecked;
    (void)blocks;
#endif
    return true;
}

static bool bench_matmul_i32_variant(bool tiled, bool include_unchecked, int trials, uint32_t seed, BenchResult& res) {
    constexpr MatmulShape sh{ 4, 32, 64, 32 };
    constexpr uint32_t total = 4u * 32u * 32u;
    constexpr int32_t blocks = (total + DEFAULT_THREADS - 1u) / DEFAULT_THREADS;
    res.kernel = tiled ? "matmul_i32_tiled" : "matmul_i32";
    res.shape_desc = "[4,32,64]x[4,64,32]";
    res.throughput_unit = "GIOP/s";
    res.elements = total;
    res.algo_bytes = static_cast<uint64_t>(sh.batches) * (sh.m * sh.k + sh.k * sh.n + sh.m * sh.n) * sizeof(int32_t);
    res.checked_bytes = static_cast<uint64_t>(sh.batches) * (sh.m * sh.k + sh.k * sh.n) * sizeof(int32_t) +
        static_cast<uint64_t>(total) * sizeof(LaneI32);
    res.ops = 2ull * static_cast<uint64_t>(sh.batches) * sh.m * sh.n * sh.k;

    std::vector<int32_t> a(4u * 32u * 64u), b(4u * 64u * 32u);
    uint32_t s = seed ^ 0x4444u;
    auto next = [&]() { s = s * 1664525u + 1013904223u; return s; };
    for (auto& x : a) x = static_cast<int32_t>(next() % 201u) - 100;
    for (auto& x : b) x = static_cast<int32_t>(next() % 201u) - 100;

    std::vector<LaneI32> cpu_out(total);
    auto t0 = SteadyClock::now();
    if (tiled) oracle_matmul_i32_tiled(sh, a.data(), b.data(), cpu_out.data());
    else oracle_matmul_i32(sh, a.data(), b.data(), cpu_out.data());
    auto t1 = SteadyClock::now();
    res.cpu_cold_ms = elapsed_ms(t0, t1);
    res.replay_hash = hash_i32_lanes(cpu_out);

    for (int t = 0; t < trials; ++t) {
        auto c0 = SteadyClock::now();
        if (tiled) oracle_matmul_i32_tiled(sh, a.data(), b.data(), cpu_out.data());
        else oracle_matmul_i32(sh, a.data(), b.data(), cpu_out.data());
        compiler_escape(cpu_out.data());
        auto c1 = SteadyClock::now();
        res.cpu_warm_ms.push_back(elapsed_ms(c0, c1));
    }

#ifndef RUNELLE_HOST_TEST
    dim3 block_tiled(static_cast<unsigned>(MATMUL_TILE), static_cast<unsigned>(MATMUL_TILE), 1u);
    dim3 grid_tiled(
        static_cast<unsigned>((sh.n + MATMUL_TILE - 1) / MATMUL_TILE),
        static_cast<unsigned>((sh.m + MATMUL_TILE - 1) / MATMUL_TILE),
        static_cast<unsigned>(sh.batches));
    res.has_gpu = true;
    std::vector<LaneI32> gpu_out(total);
    size_t free_before = 0, total_mem = 0, free_after = 0;
    CUDA_CHECK(cudaMemGetInfo(&free_before, &total_mem));
    auto g0 = SteadyClock::now();
    DeviceBuf<int32_t> da, db;
    DeviceBuf<LaneI32> dout;
    if (!da.alloc(a.size()) || !db.alloc(b.size()) || !dout.alloc(total)) return false;
    CUDA_CHECK(cudaMemGetInfo(&free_after, &total_mem));
    if (free_before > free_after) res.peak_vram_bytes = free_before - free_after;
    CUDA_CHECK(cudaMemcpy(da.ptr, a.data(), a.size() * sizeof(int32_t), cudaMemcpyHostToDevice));
    CUDA_CHECK(cudaMemcpy(db.ptr, b.data(), b.size() * sizeof(int32_t), cudaMemcpyHostToDevice));
    CUDA_CHECK(cudaMemset(dout.ptr, 0, total * sizeof(LaneI32)));
    if (tiled) kernel_matmul_i32_tiled<<<grid_tiled, block_tiled>>>(sh.batches, sh.m, sh.k, sh.n, da.ptr, db.ptr, dout.ptr);
    else kernel_matmul_i32<<<blocks, DEFAULT_THREADS>>>(sh.batches, sh.m, sh.k, sh.n, da.ptr, db.ptr, dout.ptr);
    CUDA_CHECK(cudaGetLastError());
    CUDA_CHECK(cudaDeviceSynchronize());
    CUDA_CHECK(cudaMemcpy(gpu_out.data(), dout.ptr, total * sizeof(LaneI32), cudaMemcpyDeviceToHost));
    auto g1 = SteadyClock::now();
    res.gpu_cold_ms = elapsed_ms(g0, g1);
    if (!verify_i32(gpu_out, cpu_out)) return false;

    cudaEvent_t ev0{}, ev1{};
    CUDA_CHECK(cudaEventCreate(&ev0));
    CUDA_CHECK(cudaEventCreate(&ev1));
    for (int t = 0; t < trials; ++t) {
        auto w0 = SteadyClock::now();
        CUDA_CHECK(cudaMemcpy(da.ptr, a.data(), a.size() * sizeof(int32_t), cudaMemcpyHostToDevice));
        CUDA_CHECK(cudaMemcpy(db.ptr, b.data(), b.size() * sizeof(int32_t), cudaMemcpyHostToDevice));
        CUDA_CHECK(cudaMemset(dout.ptr, 0, total * sizeof(LaneI32)));
        CUDA_CHECK(cudaEventRecord(ev0));
        if (tiled) kernel_matmul_i32_tiled<<<grid_tiled, block_tiled>>>(sh.batches, sh.m, sh.k, sh.n, da.ptr, db.ptr, dout.ptr);
        else kernel_matmul_i32<<<blocks, DEFAULT_THREADS>>>(sh.batches, sh.m, sh.k, sh.n, da.ptr, db.ptr, dout.ptr);
        CUDA_CHECK(cudaEventRecord(ev1));
        CUDA_CHECK(cudaGetLastError());
        CUDA_CHECK(cudaDeviceSynchronize());
        CUDA_CHECK(cudaMemcpy(gpu_out.data(), dout.ptr, total * sizeof(LaneI32), cudaMemcpyDeviceToHost));
        auto w1 = SteadyClock::now();
        float kms = 0.0f;
        CUDA_CHECK(cudaEventElapsedTime(&kms, ev0, ev1));
        res.gpu_warm_e2e_ms.push_back(elapsed_ms(w0, w1));
        res.gpu_warm_kernel_ms.push_back(static_cast<double>(kms));
        if (!verify_i32(gpu_out, cpu_out)) return false;
    }

    if (include_unchecked) {
        res.has_unchecked = true;
        res.unchecked_fma_used = false;
        dout.release();
        da.release();
        db.release();
        std::vector<int32_t> unc_out(total);
        CUDA_CHECK(cudaMemGetInfo(&free_before, &total_mem));
        auto u0 = SteadyClock::now();
        DeviceBuf<int32_t> uda, udb, udout;
        if (!uda.alloc(a.size()) || !udb.alloc(b.size()) || !udout.alloc(total)) return false;
        CUDA_CHECK(cudaMemGetInfo(&free_after, &total_mem));
        if (free_before > free_after) res.unchecked_peak_vram_bytes = free_before - free_after;
        CUDA_CHECK(cudaMemcpy(uda.ptr, a.data(), a.size() * sizeof(int32_t), cudaMemcpyHostToDevice));
        CUDA_CHECK(cudaMemcpy(udb.ptr, b.data(), b.size() * sizeof(int32_t), cudaMemcpyHostToDevice));
        if (tiled) unchecked_matmul_i32_tiled<<<grid_tiled, block_tiled>>>(sh.batches, sh.m, sh.k, sh.n, uda.ptr, udb.ptr, udout.ptr);
        else unchecked_matmul_i32<<<blocks, DEFAULT_THREADS>>>(sh.batches, sh.m, sh.k, sh.n, uda.ptr, udb.ptr, udout.ptr);
        CUDA_CHECK(cudaGetLastError());
        CUDA_CHECK(cudaDeviceSynchronize());
        CUDA_CHECK(cudaMemcpy(unc_out.data(), udout.ptr, total * sizeof(int32_t), cudaMemcpyDeviceToHost));
        auto u1 = SteadyClock::now();
        res.unchecked_gpu_cold_ms = elapsed_ms(u0, u1);
        res.unchecked_matched_checked = unchecked_matches_i32(unc_out, cpu_out);
        for (int t = 0; t < trials; ++t) {
            auto w0 = SteadyClock::now();
            CUDA_CHECK(cudaMemcpy(uda.ptr, a.data(), a.size() * sizeof(int32_t), cudaMemcpyHostToDevice));
            CUDA_CHECK(cudaMemcpy(udb.ptr, b.data(), b.size() * sizeof(int32_t), cudaMemcpyHostToDevice));
            CUDA_CHECK(cudaEventRecord(ev0));
            if (tiled) unchecked_matmul_i32_tiled<<<grid_tiled, block_tiled>>>(sh.batches, sh.m, sh.k, sh.n, uda.ptr, udb.ptr, udout.ptr);
            else unchecked_matmul_i32<<<blocks, DEFAULT_THREADS>>>(sh.batches, sh.m, sh.k, sh.n, uda.ptr, udb.ptr, udout.ptr);
            CUDA_CHECK(cudaEventRecord(ev1));
            CUDA_CHECK(cudaGetLastError());
            CUDA_CHECK(cudaDeviceSynchronize());
            CUDA_CHECK(cudaMemcpy(unc_out.data(), udout.ptr, total * sizeof(int32_t), cudaMemcpyDeviceToHost));
            auto w1 = SteadyClock::now();
            float kms = 0.0f;
            CUDA_CHECK(cudaEventElapsedTime(&kms, ev0, ev1));
            res.unchecked_gpu_warm_e2e_ms.push_back(elapsed_ms(w0, w1));
            res.unchecked_gpu_warm_kernel_ms.push_back(static_cast<double>(kms));
        }
    }
    cudaEventDestroy(ev1);
    cudaEventDestroy(ev0);
#else
    (void)include_unchecked;
    (void)blocks;
#endif
    return true;
}

static bool bench_matmul_f32_variant(bool tiled, bool include_unchecked, int trials, uint32_t seed, BenchResult& res) {
    constexpr MatmulShape sh{ 4, 32, 64, 32 };
    constexpr uint32_t total = 4u * 32u * 32u;
    constexpr int32_t blocks = (total + DEFAULT_THREADS - 1u) / DEFAULT_THREADS;
    res.kernel = tiled ? "matmul_f32_tiled" : "matmul_f32";
    res.shape_desc = "[4,32,64]x[4,64,32]";
    res.throughput_unit = "GFLOP/s";
    res.elements = total;
    res.algo_bytes = static_cast<uint64_t>(sh.batches) * (sh.m * sh.k + sh.k * sh.n + sh.m * sh.n) * sizeof(uint32_t);
    res.checked_bytes = static_cast<uint64_t>(sh.batches) * (sh.m * sh.k + sh.k * sh.n) * sizeof(uint32_t) +
        static_cast<uint64_t>(total) * sizeof(LaneF32);
    res.ops = 2ull * static_cast<uint64_t>(sh.batches) * sh.m * sh.n * sh.k;

    std::vector<uint32_t> a(4u * 32u * 64u), b(4u * 64u * 32u);
    uint32_t s = seed ^ 0x5555u;
    auto next = [&]() { s = s * 1664525u + 1013904223u; return s; };
    for (auto& x : a) {
        const uint32_t m1 = next();
        const uint32_t e1 = next();
        x = (m1 & 0x807fffffu) | ((120u + (e1 % 12u)) << 23);
    }
    for (auto& x : b) {
        const uint32_t m2 = next();
        const uint32_t e2 = next();
        x = (m2 & 0x807fffffu) | ((120u + (e2 % 12u)) << 23);
    }

    std::vector<LaneF32> cpu_out(total);
    auto t0 = SteadyClock::now();
    if (tiled) oracle_matmul_f32_tiled(sh, a.data(), b.data(), cpu_out.data());
    else oracle_matmul_f32(sh, a.data(), b.data(), cpu_out.data());
    auto t1 = SteadyClock::now();
    res.cpu_cold_ms = elapsed_ms(t0, t1);
    res.replay_hash = hash_f32_lanes(cpu_out);

    for (int t = 0; t < trials; ++t) {
        auto c0 = SteadyClock::now();
        if (tiled) oracle_matmul_f32_tiled(sh, a.data(), b.data(), cpu_out.data());
        else oracle_matmul_f32(sh, a.data(), b.data(), cpu_out.data());
        compiler_escape(cpu_out.data());
        auto c1 = SteadyClock::now();
        res.cpu_warm_ms.push_back(elapsed_ms(c0, c1));
    }

#ifndef RUNELLE_HOST_TEST
    const dim3 block_tiled(static_cast<unsigned>(MATMUL_TILE), static_cast<unsigned>(MATMUL_TILE), 1u);
    const dim3 grid_tiled(
        static_cast<unsigned>((sh.n + MATMUL_TILE - 1) / MATMUL_TILE),
        static_cast<unsigned>((sh.m + MATMUL_TILE - 1) / MATMUL_TILE),
        static_cast<unsigned>(sh.batches)
    );
    res.has_gpu = true;
    std::vector<LaneF32> gpu_out(total);
    size_t free_before = 0, total_mem = 0, free_after = 0;
    CUDA_CHECK(cudaMemGetInfo(&free_before, &total_mem));
    auto g0 = SteadyClock::now();
    DeviceBuf<uint32_t> da, db;
    DeviceBuf<LaneF32> dout;
    if (!da.alloc(a.size()) || !db.alloc(b.size()) || !dout.alloc(total)) return false;
    CUDA_CHECK(cudaMemGetInfo(&free_after, &total_mem));
    if (free_before > free_after) res.peak_vram_bytes = free_before - free_after;
    CUDA_CHECK(cudaMemcpy(da.ptr, a.data(), a.size() * sizeof(uint32_t), cudaMemcpyHostToDevice));
    CUDA_CHECK(cudaMemcpy(db.ptr, b.data(), b.size() * sizeof(uint32_t), cudaMemcpyHostToDevice));
    CUDA_CHECK(cudaMemset(dout.ptr, 0, total * sizeof(LaneF32)));
    if (tiled) kernel_matmul_f32_tiled<<<grid_tiled, block_tiled>>>(sh.batches, sh.m, sh.k, sh.n, da.ptr, db.ptr, dout.ptr);
    else kernel_matmul_f32<<<blocks, DEFAULT_THREADS>>>(sh.batches, sh.m, sh.k, sh.n, da.ptr, db.ptr, dout.ptr);
    CUDA_CHECK(cudaGetLastError());
    CUDA_CHECK(cudaDeviceSynchronize());
    CUDA_CHECK(cudaMemcpy(gpu_out.data(), dout.ptr, total * sizeof(LaneF32), cudaMemcpyDeviceToHost));
    auto g1 = SteadyClock::now();
    res.gpu_cold_ms = elapsed_ms(g0, g1);
    if (!verify_f32(gpu_out, cpu_out)) return false;

    cudaEvent_t ev0{}, ev1{};
    CUDA_CHECK(cudaEventCreate(&ev0));
    CUDA_CHECK(cudaEventCreate(&ev1));
    for (int t = 0; t < trials; ++t) {
        auto w0 = SteadyClock::now();
        CUDA_CHECK(cudaMemcpy(da.ptr, a.data(), a.size() * sizeof(uint32_t), cudaMemcpyHostToDevice));
        CUDA_CHECK(cudaMemcpy(db.ptr, b.data(), b.size() * sizeof(uint32_t), cudaMemcpyHostToDevice));
        CUDA_CHECK(cudaMemset(dout.ptr, 0, total * sizeof(LaneF32)));
        CUDA_CHECK(cudaEventRecord(ev0));
        if (tiled) kernel_matmul_f32_tiled<<<grid_tiled, block_tiled>>>(sh.batches, sh.m, sh.k, sh.n, da.ptr, db.ptr, dout.ptr);
        else kernel_matmul_f32<<<blocks, DEFAULT_THREADS>>>(sh.batches, sh.m, sh.k, sh.n, da.ptr, db.ptr, dout.ptr);
        CUDA_CHECK(cudaEventRecord(ev1));
        CUDA_CHECK(cudaGetLastError());
        CUDA_CHECK(cudaDeviceSynchronize());
        CUDA_CHECK(cudaMemcpy(gpu_out.data(), dout.ptr, total * sizeof(LaneF32), cudaMemcpyDeviceToHost));
        auto w1 = SteadyClock::now();
        float kms = 0.0f;
        CUDA_CHECK(cudaEventElapsedTime(&kms, ev0, ev1));
        res.gpu_warm_e2e_ms.push_back(elapsed_ms(w0, w1));
        res.gpu_warm_kernel_ms.push_back(static_cast<double>(kms));
        if (!verify_f32(gpu_out, cpu_out)) return false;
    }

    if (include_unchecked) {
        res.has_unchecked = true;
        res.unchecked_fma_used = true;
        dout.release();
        da.release();
        db.release();
        std::vector<uint32_t> unc_out(total);
        CUDA_CHECK(cudaMemGetInfo(&free_before, &total_mem));
        auto u0 = SteadyClock::now();
        DeviceBuf<float> uda, udb, udout;
        if (!uda.alloc(a.size()) || !udb.alloc(b.size()) || !udout.alloc(total)) return false;
        CUDA_CHECK(cudaMemGetInfo(&free_after, &total_mem));
        if (free_before > free_after) res.unchecked_peak_vram_bytes = free_before - free_after;
        CUDA_CHECK(cudaMemcpy(uda.ptr, a.data(), a.size() * sizeof(uint32_t), cudaMemcpyHostToDevice));
        CUDA_CHECK(cudaMemcpy(udb.ptr, b.data(), b.size() * sizeof(uint32_t), cudaMemcpyHostToDevice));
        if (tiled) unchecked_matmul_f32_tiled<<<grid_tiled, block_tiled>>>(sh.batches, sh.m, sh.k, sh.n, uda.ptr, udb.ptr, udout.ptr);
        else unchecked_matmul_f32<<<blocks, DEFAULT_THREADS>>>(sh.batches, sh.m, sh.k, sh.n, uda.ptr, udb.ptr, udout.ptr);
        CUDA_CHECK(cudaGetLastError());
        CUDA_CHECK(cudaDeviceSynchronize());
        CUDA_CHECK(cudaMemcpy(unc_out.data(), udout.ptr, total * sizeof(uint32_t), cudaMemcpyDeviceToHost));
        auto u1 = SteadyClock::now();
        res.unchecked_gpu_cold_ms = elapsed_ms(u0, u1);
        res.unchecked_matched_checked = unchecked_matches_f32(unc_out, cpu_out);
        for (int t = 0; t < trials; ++t) {
            auto w0 = SteadyClock::now();
            CUDA_CHECK(cudaMemcpy(uda.ptr, a.data(), a.size() * sizeof(uint32_t), cudaMemcpyHostToDevice));
            CUDA_CHECK(cudaMemcpy(udb.ptr, b.data(), b.size() * sizeof(uint32_t), cudaMemcpyHostToDevice));
            CUDA_CHECK(cudaEventRecord(ev0));
            if (tiled) unchecked_matmul_f32_tiled<<<grid_tiled, block_tiled>>>(sh.batches, sh.m, sh.k, sh.n, uda.ptr, udb.ptr, udout.ptr);
            else unchecked_matmul_f32<<<blocks, DEFAULT_THREADS>>>(sh.batches, sh.m, sh.k, sh.n, uda.ptr, udb.ptr, udout.ptr);
            CUDA_CHECK(cudaEventRecord(ev1));
            CUDA_CHECK(cudaGetLastError());
            CUDA_CHECK(cudaDeviceSynchronize());
            CUDA_CHECK(cudaMemcpy(unc_out.data(), udout.ptr, total * sizeof(uint32_t), cudaMemcpyDeviceToHost));
            auto w1 = SteadyClock::now();
            float kms = 0.0f;
            CUDA_CHECK(cudaEventElapsedTime(&kms, ev0, ev1));
            res.unchecked_gpu_warm_e2e_ms.push_back(elapsed_ms(w0, w1));
            res.unchecked_gpu_warm_kernel_ms.push_back(static_cast<double>(kms));
        }
    }
    cudaEventDestroy(ev1);
    cudaEventDestroy(ev0);
#else
    (void)include_unchecked;
    (void)blocks;
#endif
    return true;
}

int main(int argc, char** argv) {
    int trials = 6;
    uint32_t seed = 20261230u;
    bool include_unchecked = false;
    std::string mode = "quick";
    for (int i = 1; i < argc; ++i) {
        if (std::strcmp(argv[i], "--mode") == 0 && i + 1 < argc) {
            mode = argv[++i];
            if (mode == "quick") trials = 6;
            else if (mode == "confirm") trials = 15;
            else {
                std::fprintf(stderr, "Invalid --mode (expected quick or confirm)\n");
                return 1;
            }
        } else if (std::strcmp(argv[i], "--trials") == 0 && i + 1 < argc) {
            trials = std::atoi(argv[++i]);
            if (trials < 1 || trials > 200) {
                std::fprintf(stderr, "Invalid --trials (1..200)\n");
                return 1;
            }
        } else if (std::strcmp(argv[i], "--seed") == 0 && i + 1 < argc) {
            seed = static_cast<uint32_t>(std::strtoul(argv[++i], nullptr, 10));
        } else if (std::strcmp(argv[i], "--include-unchecked") == 0) {
            include_unchecked = true;
        } else {
            std::fprintf(stderr, "Unknown arg: %s\n", argv[i]);
            return 1;
        }
    }

    std::string device_name = "HOST_ONLY_CPU_ORACLE";
    std::string arch = "host";
    int rt_ver = 0, drv_ver = 0;
#ifndef RUNELLE_HOST_TEST
    int dev = 0;
    cudaDeviceProp caps{};
    cudaError_t err = cudaGetDevice(&dev);
    if (err != cudaSuccess) {
        std::fprintf(stderr, "UNVERIFIED: no CUDA device (%s)\n", cudaGetErrorString(err));
        return 2;
    }
    err = cudaGetDeviceProperties(&caps, dev);
    if (err != cudaSuccess) {
        std::fprintf(stderr, "cudaGetDeviceProperties failed: %s\n", cudaGetErrorString(err));
        return 2;
    }
    device_name = caps.name;
    arch = "sm_" + std::to_string(caps.major) + std::to_string(caps.minor);
    cudaRuntimeGetVersion(&rt_ver);
    cudaDriverGetVersion(&drv_ver);
#endif

    BenchResult results[8];
    if (!bench_add_i32_variant(false, include_unchecked, trials, seed, results[0]) ||
        !bench_add_i32_variant(true, include_unchecked, trials, seed, results[1]) ||
        !bench_row_sum_i32(include_unchecked, trials, seed, results[2]) ||
        !bench_dot_f32_batch(include_unchecked, trials, seed, results[3]) ||
        !bench_matmul_i32_variant(false, include_unchecked, trials, seed, results[4]) ||
        !bench_matmul_i32_variant(true, include_unchecked, trials, seed, results[5]) ||
        !bench_matmul_f32_variant(false, include_unchecked, trials, seed, results[6]) ||
        !bench_matmul_f32_variant(true, include_unchecked, trials, seed, results[7])) {
        return 1;
    }

    if (results[0].replay_hash != results[1].replay_hash) {
        std::fprintf(stderr, "Replay hash mismatch between add_i32 and add_i32_vec4!\n");
        return 1;
    }
    if (results[4].replay_hash != results[5].replay_hash) {
        std::fprintf(stderr, "Replay hash mismatch between matmul_i32 and matmul_i32_tiled!\n");
        return 1;
    }
    if (results[6].replay_hash != results[7].replay_hash) {
        std::fprintf(stderr, "Replay hash mismatch between matmul_f32 and matmul_f32_tiled!\n");
        return 1;
    }

    std::printf("{\n");
#ifdef RUNELLE_HOST_TEST
    std::printf("  \"target\":\"host-only\",\n");
    std::printf("  \"gpuVerified\":false,\n");
    std::printf("  \"includeUnchecked\":false,\n");
    std::printf("  \"includeUncheckedRequested\":%s,\n", include_unchecked ? "true" : "false");
#else
    std::printf("  \"target\":\"cuda\",\n");
    std::printf("  \"gpuVerified\":true,\n");
    std::printf("  \"includeUnchecked\":%s,\n", include_unchecked ? "true" : "false");
    std::printf("  \"uncheckedNote\":\"Unchecked CUDA omits overflow checks, NaN/Inf pre-validation, +0.0 canon, and per-lane status structs; f32 unchecked uses fmaf() to mirror default nvcc FMA contraction.\",\n");
#endif
    std::printf("  \"mode\":\"%s\",\n", mode.c_str());
    std::printf("  \"trials\":%d,\n", trials);
    std::printf("  \"seed\":%u,\n", seed);
    std::printf("  \"device\":\"%s\",\n", device_name.c_str());
    std::printf("  \"arch\":\"%s\",\n", arch.c_str());
    std::printf("  \"cudaRuntime\":\"%d.%d\",\n", rt_ver / 1000, (rt_ver % 1000) / 10);
    std::printf("  \"cudaDriver\":\"%d.%d\",\n", drv_ver / 1000, (drv_ver % 1000) / 10);
    std::printf("  \"peakRssKb\":%lld,\n", static_cast<long long>(get_peak_rss_kb()));
    std::printf("  \"benchmarks\":[\n");
    for (int i = 0; i < 8; ++i) {
        std::printf("    ");
        emit_bench_json(results[i], i < 7);
    }
    std::printf("  ]\n");
    std::printf("}\n");
    return 0;
}
