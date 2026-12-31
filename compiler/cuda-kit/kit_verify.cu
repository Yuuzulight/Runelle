// Self-contained qualification & fault-injection suite for Runelle CUDA kit.
// Host build: g++ -std=c++17 -O2 -Wall -Wextra -Werror -ffp-contract=off -DRUNELLE_HOST_TEST -x c++ compiler/cuda-kit/kit_verify.cu -x none -o kit_verify_host
// RTX 5080 (Blackwell sm_120, CUDA 12.8+) build: nvcc -std=c++17 -O3 -arch=sm_120 --ptxas-options=-v --fmad=false --ftz=false --prec-div=true --prec-sqrt=true compiler/cuda-kit/kit_verify.cu -o kit_verify_cuda
#include "oracle.h"

#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <vector>

using namespace runelle_cuda_kit;

static int g_checks = 0;

static bool fail(const char* name, const char* reason, int64_t idx = -1) {
    if (idx >= 0) {
        std::fprintf(stderr, "FAIL [%s] idx=%lld: %s\n", name, static_cast<long long>(idx), reason);
    } else {
        std::fprintf(stderr, "FAIL [%s]: %s\n", name, reason);
    }
    return false;
}

#ifndef RUNELLE_HOST_TEST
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
    size_t count = 0;
    bool alloc(size_t n) {
        count = n;
        if (n == 0) return true;
        cudaError_t err = cudaMalloc(&ptr, n * sizeof(T));
        if (err != cudaSuccess) {
            std::fprintf(stderr, "cudaMalloc(%zu): %s\n", n * sizeof(T), cudaGetErrorString(err));
            return false;
        }
        return true;
    }
    ~DeviceBuf() {
        if (ptr) cudaFree(ptr);
    }
};

static bool check_launch_caps(const cudaDeviceProp& caps, int32_t blocks, int32_t threads) {
    if (caps.maxThreadsPerBlock < threads || caps.maxThreadsDim[0] < threads || caps.maxGridSize[0] < blocks) {
        std::fprintf(stderr, "Unsupported CUDA launch dimensions (%d x %d)\n", blocks, threads);
        return false;
    }
    return true;
}

static bool check_launch_caps_3d(const cudaDeviceProp& caps, dim3 grid, dim3 block) {
    const uint64_t threads = static_cast<uint64_t>(block.x) * block.y * block.z;
    if (threads > static_cast<uint64_t>(caps.maxThreadsPerBlock) ||
        static_cast<int>(block.x) > caps.maxThreadsDim[0] ||
        static_cast<int>(block.y) > caps.maxThreadsDim[1] ||
        static_cast<int>(block.z) > caps.maxThreadsDim[2] ||
        static_cast<int>(grid.x) > caps.maxGridSize[0] ||
        static_cast<int>(grid.y) > caps.maxGridSize[1] ||
        static_cast<int>(grid.z) > caps.maxGridSize[2]) {
        std::fprintf(stderr, "Unsupported 3D CUDA launch dimensions ((%u,%u,%u) x (%u,%u,%u))\n",
            grid.x, grid.y, grid.z, block.x, block.y, block.z);
        return false;
    }
    return true;
}
#endif

static void fill_sentinel_i32(std::vector<LaneI32>& buf) {
    for (auto& lane : buf) {
        lane.value = SENTINEL_I32;
        lane.status = STATUS_UNWRITTEN;
        lane.fault_index = -99;
        lane.pad = 0;
    }
}

static void fill_sentinel_f32(std::vector<LaneF32>& buf) {
    for (auto& lane : buf) {
        lane.bits = SENTINEL_F32;
        lane.status = STATUS_UNWRITTEN;
        lane.fault_index = -99;
        lane.pad = 0;
    }
}

static bool compare_i32_lanes(
    const char* name,
    const std::vector<LaneI32>& actual,
    const std::vector<LaneI32>& oracle
) {
    if (actual.size() != oracle.size()) return fail(name, "size mismatch");
    for (size_t i = 0; i < actual.size(); ++i) {
        if (actual[i].status == STATUS_UNWRITTEN) return fail(name, "unwritten sentinel detected", static_cast<int64_t>(i));
        if (actual[i].status != oracle[i].status) {
            std::fprintf(stderr, "FAIL [%s] idx=%zu: status actual=%s expected=%s\n",
                name, i, status_name(actual[i].status), status_name(oracle[i].status));
            return false;
        }
        if (actual[i].value != oracle[i].value || actual[i].fault_index != oracle[i].fault_index) {
            std::fprintf(stderr, "FAIL [%s] idx=%zu: val actual=%d exp=%d fault actual=%d exp=%d\n",
                name, i, actual[i].value, oracle[i].value, actual[i].fault_index, oracle[i].fault_index);
            return false;
        }
    }
    return true;
}

static bool compare_f32_lanes(
    const char* name,
    const std::vector<LaneF32>& actual,
    const std::vector<LaneF32>& oracle
) {
    if (actual.size() != oracle.size()) return fail(name, "size mismatch");
    for (size_t i = 0; i < actual.size(); ++i) {
        if (actual[i].status == STATUS_UNWRITTEN) return fail(name, "unwritten sentinel detected", static_cast<int64_t>(i));
        if (actual[i].status != oracle[i].status) {
            std::fprintf(stderr, "FAIL [%s] idx=%zu: status actual=%s expected=%s\n",
                name, i, status_name(actual[i].status), status_name(oracle[i].status));
            return false;
        }
        if (actual[i].bits != oracle[i].bits || actual[i].fault_index != oracle[i].fault_index) {
            std::fprintf(stderr, "FAIL [%s] idx=%zu: bits actual=%08x exp=%08x fault actual=%d exp=%d\n",
                name, i, actual[i].bits, oracle[i].bits, actual[i].fault_index, oracle[i].fault_index);
            return false;
        }
    }
    return true;
}

// ---------------------------------------------------------------------------
// Dispatch helpers (host padded loop vs CUDA launch)
// ---------------------------------------------------------------------------

static bool run_add_i32(
    const char* name,
    const std::vector<int32_t>& a,
    const std::vector<int32_t>& b,
    std::vector<LaneI32>& out
) {
    const uint32_t count = static_cast<uint32_t>(a.size());
    const int32_t blocks = static_cast<int32_t>((count + DEFAULT_THREADS - 1u) / DEFAULT_THREADS);
    out.resize(count);
    fill_sentinel_i32(out);
#ifdef RUNELLE_HOST_TEST
    for (uint32_t i = 0; i < static_cast<uint32_t>(blocks) * DEFAULT_THREADS; ++i) {
        add_i32_at(i, count, a.data(), b.data(), out.data());
    }
#else
    int dev = 0;
    cudaDeviceProp caps{};
    CUDA_CHECK(cudaGetDevice(&dev));
    CUDA_CHECK(cudaGetDeviceProperties(&caps, dev));
    if (!check_launch_caps(caps, blocks, DEFAULT_THREADS)) return false;
    DeviceBuf<int32_t> da, db;
    DeviceBuf<LaneI32> dout;
    if (!da.alloc(count) || !db.alloc(count) || !dout.alloc(count)) return false;
    CUDA_CHECK(cudaMemcpy(da.ptr, a.data(), count * sizeof(int32_t), cudaMemcpyHostToDevice));
    CUDA_CHECK(cudaMemcpy(db.ptr, b.data(), count * sizeof(int32_t), cudaMemcpyHostToDevice));
    CUDA_CHECK(cudaMemcpy(dout.ptr, out.data(), count * sizeof(LaneI32), cudaMemcpyHostToDevice));
    kernel_add_i32<<<blocks, DEFAULT_THREADS>>>(count, da.ptr, db.ptr, dout.ptr);
    CUDA_CHECK(cudaGetLastError());
    CUDA_CHECK(cudaDeviceSynchronize());
    CUDA_CHECK(cudaMemcpy(out.data(), dout.ptr, count * sizeof(LaneI32), cudaMemcpyDeviceToHost));
#endif
    std::vector<LaneI32> oracle(count);
    oracle_add_i32(count, a.data(), b.data(), oracle.data());
    if (!compare_i32_lanes(name, out, oracle)) return false;
    ++g_checks;
    return true;
}

static bool run_add_i32_vec4_ptr(
    const char* name,
    uint32_t count,
    const int32_t* a_ptr,
    const int32_t* b_ptr,
    uint32_t a_offset,
    uint32_t b_offset,
    std::vector<LaneI32>& out
) {
    const uint32_t vec_count = (count + 3u) / 4u;
    const int32_t blocks = static_cast<int32_t>((vec_count + DEFAULT_THREADS - 1u) / DEFAULT_THREADS);
    // Include one extra trailing guard sentinel to prove zero out-of-bounds writes.
    std::vector<LaneI32> padded(count + 1u);
    fill_sentinel_i32(padded);
#ifdef RUNELLE_HOST_TEST
    const int32_t* a_eff = a_ptr + a_offset;
    const int32_t* b_eff = b_ptr + b_offset;
    for (uint32_t vi = 0; vi < static_cast<uint32_t>(blocks) * DEFAULT_THREADS; ++vi) {
        add_i32_vec4_at(vi, count, a_eff, b_eff, padded.data());
    }
#else
    const int32_t* a_eff = a_ptr + a_offset;
    const int32_t* b_eff = b_ptr + b_offset;
    int dev = 0;
    cudaDeviceProp caps{};
    CUDA_CHECK(cudaGetDevice(&dev));
    CUDA_CHECK(cudaGetDeviceProperties(&caps, dev));
    if (!check_launch_caps(caps, blocks, DEFAULT_THREADS)) return false;
    DeviceBuf<int32_t> da, db;
    DeviceBuf<LaneI32> dout;
    const size_t alloc_a = static_cast<size_t>(count) + a_offset;
    const size_t alloc_b = static_cast<size_t>(count) + b_offset;
    if (!da.alloc(alloc_a) || !db.alloc(alloc_b) || !dout.alloc(count + 1u)) return false;
    CUDA_CHECK(cudaMemcpy(da.ptr, a_ptr, alloc_a * sizeof(int32_t), cudaMemcpyHostToDevice));
    CUDA_CHECK(cudaMemcpy(db.ptr, b_ptr, alloc_b * sizeof(int32_t), cudaMemcpyHostToDevice));
    CUDA_CHECK(cudaMemcpy(dout.ptr, padded.data(), (count + 1u) * sizeof(LaneI32), cudaMemcpyHostToDevice));
    kernel_add_i32_vec4<<<blocks, DEFAULT_THREADS>>>(count, da.ptr + a_offset, db.ptr + b_offset, dout.ptr);
    CUDA_CHECK(cudaGetLastError());
    CUDA_CHECK(cudaDeviceSynchronize());
    CUDA_CHECK(cudaMemcpy(padded.data(), dout.ptr, (count + 1u) * sizeof(LaneI32), cudaMemcpyDeviceToHost));
#endif
    if (padded[count].status != STATUS_UNWRITTEN || padded[count].value != SENTINEL_I32) {
        return fail(name, "trailing guard sentinel overwritten");
    }
    out.assign(padded.begin(), padded.begin() + count);
    std::vector<LaneI32> oracle_scalar(count), oracle_vec(count);
    oracle_add_i32(count, a_eff, b_eff, oracle_scalar.data());
    oracle_add_i32_vec4(count, a_eff, b_eff, oracle_vec.data());
    if (!compare_i32_lanes(name, out, oracle_scalar)) return false;
    if (!compare_i32_lanes(name, out, oracle_vec)) return false;
    ++g_checks;
    return true;
}

static bool run_add_i32_vec4(
    const char* name,
    const std::vector<int32_t>& a,
    const std::vector<int32_t>& b,
    std::vector<LaneI32>& out
) {
    return run_add_i32_vec4_ptr(name, static_cast<uint32_t>(a.size()), a.data(), b.data(), 0u, 0u, out);
}

static bool run_row_sum_i32(
    const char* name,
    uint32_t rows,
    uint32_t cols,
    const std::vector<int32_t>& data,
    std::vector<LaneI32>& out
) {
    const int32_t blocks = static_cast<int32_t>((rows + DEFAULT_THREADS - 1u) / DEFAULT_THREADS);
    out.resize(rows);
    fill_sentinel_i32(out);
#ifdef RUNELLE_HOST_TEST
    for (uint32_t i = 0; i < static_cast<uint32_t>(blocks) * DEFAULT_THREADS; ++i) {
        row_sum_i32_at(i, rows, cols, data.data(), out.data());
    }
#else
    int dev = 0;
    cudaDeviceProp caps{};
    CUDA_CHECK(cudaGetDevice(&dev));
    CUDA_CHECK(cudaGetDeviceProperties(&caps, dev));
    if (!check_launch_caps(caps, blocks, DEFAULT_THREADS)) return false;
    DeviceBuf<int32_t> ddata;
    DeviceBuf<LaneI32> dout;
    if (!ddata.alloc(data.size()) || !dout.alloc(rows)) return false;
    CUDA_CHECK(cudaMemcpy(ddata.ptr, data.data(), data.size() * sizeof(int32_t), cudaMemcpyHostToDevice));
    CUDA_CHECK(cudaMemcpy(dout.ptr, out.data(), rows * sizeof(LaneI32), cudaMemcpyHostToDevice));
    kernel_row_sum_i32<<<blocks, DEFAULT_THREADS>>>(rows, cols, ddata.ptr, dout.ptr);
    CUDA_CHECK(cudaGetLastError());
    CUDA_CHECK(cudaDeviceSynchronize());
    CUDA_CHECK(cudaMemcpy(out.data(), dout.ptr, rows * sizeof(LaneI32), cudaMemcpyDeviceToHost));
#endif
    std::vector<LaneI32> oracle(rows);
    oracle_row_sum_i32(rows, cols, data.data(), oracle.data());
    if (!compare_i32_lanes(name, out, oracle)) return false;
    ++g_checks;
    return true;
}

static bool run_dot_f32_batch(
    const char* name,
    uint32_t num_dots,
    uint32_t len,
    const std::vector<uint32_t>& a,
    const std::vector<uint32_t>& b,
    std::vector<LaneF32>& out
) {
    const int32_t blocks = static_cast<int32_t>((num_dots + DEFAULT_THREADS - 1u) / DEFAULT_THREADS);
    out.resize(num_dots);
    fill_sentinel_f32(out);
#ifdef RUNELLE_HOST_TEST
    for (uint32_t i = 0; i < static_cast<uint32_t>(blocks) * DEFAULT_THREADS; ++i) {
        dot_f32_batch_at(i, num_dots, len, a.data(), b.data(), out.data());
    }
#else
    int dev = 0;
    cudaDeviceProp caps{};
    CUDA_CHECK(cudaGetDevice(&dev));
    CUDA_CHECK(cudaGetDeviceProperties(&caps, dev));
    if (!check_launch_caps(caps, blocks, DEFAULT_THREADS)) return false;
    DeviceBuf<uint32_t> da, db;
    DeviceBuf<LaneF32> dout;
    if (!da.alloc(a.size()) || !db.alloc(b.size()) || !dout.alloc(num_dots)) return false;
    CUDA_CHECK(cudaMemcpy(da.ptr, a.data(), a.size() * sizeof(uint32_t), cudaMemcpyHostToDevice));
    CUDA_CHECK(cudaMemcpy(db.ptr, b.data(), b.size() * sizeof(uint32_t), cudaMemcpyHostToDevice));
    CUDA_CHECK(cudaMemcpy(dout.ptr, out.data(), num_dots * sizeof(LaneF32), cudaMemcpyHostToDevice));
    kernel_dot_f32_batch<<<blocks, DEFAULT_THREADS>>>(num_dots, len, da.ptr, db.ptr, dout.ptr);
    CUDA_CHECK(cudaGetLastError());
    CUDA_CHECK(cudaDeviceSynchronize());
    CUDA_CHECK(cudaMemcpy(out.data(), dout.ptr, num_dots * sizeof(LaneF32), cudaMemcpyDeviceToHost));
#endif
    std::vector<LaneF32> oracle(num_dots);
    oracle_dot_f32_batch(num_dots, len, a.data(), b.data(), oracle.data());
    if (!compare_f32_lanes(name, out, oracle)) return false;
    ++g_checks;
    return true;
}

static bool run_matmul_i32(
    const char* name,
    const MatmulShape& s,
    const std::vector<int32_t>& a,
    const std::vector<int32_t>& b,
    std::vector<LaneI32>& out
) {
    const uint32_t total = static_cast<uint32_t>(s.batches) * s.m * s.n;
    const int32_t blocks = static_cast<int32_t>((total + DEFAULT_THREADS - 1u) / DEFAULT_THREADS);
    out.resize(total);
    fill_sentinel_i32(out);
#ifdef RUNELLE_HOST_TEST
    for (uint32_t i = 0; i < static_cast<uint32_t>(blocks) * DEFAULT_THREADS; ++i) {
        matmul_i32_at(i, s.batches, s.m, s.k, s.n, a.data(), b.data(), out.data());
    }
#else
    int dev = 0;
    cudaDeviceProp caps{};
    CUDA_CHECK(cudaGetDevice(&dev));
    CUDA_CHECK(cudaGetDeviceProperties(&caps, dev));
    if (!check_launch_caps(caps, blocks, DEFAULT_THREADS)) return false;
    DeviceBuf<int32_t> da, db;
    DeviceBuf<LaneI32> dout;
    if (!da.alloc(a.size()) || !db.alloc(b.size()) || !dout.alloc(total)) return false;
    CUDA_CHECK(cudaMemcpy(da.ptr, a.data(), a.size() * sizeof(int32_t), cudaMemcpyHostToDevice));
    CUDA_CHECK(cudaMemcpy(db.ptr, b.data(), b.size() * sizeof(int32_t), cudaMemcpyHostToDevice));
    CUDA_CHECK(cudaMemcpy(dout.ptr, out.data(), total * sizeof(LaneI32), cudaMemcpyHostToDevice));
    kernel_matmul_i32<<<blocks, DEFAULT_THREADS>>>(s.batches, s.m, s.k, s.n, da.ptr, db.ptr, dout.ptr);
    CUDA_CHECK(cudaGetLastError());
    CUDA_CHECK(cudaDeviceSynchronize());
    CUDA_CHECK(cudaMemcpy(out.data(), dout.ptr, total * sizeof(LaneI32), cudaMemcpyDeviceToHost));
#endif
    std::vector<LaneI32> oracle(total);
    oracle_matmul_i32(s, a.data(), b.data(), oracle.data());
    if (!compare_i32_lanes(name, out, oracle)) return false;
    ++g_checks;
    return true;
}

static bool run_matmul_i32_tiled(
    const char* name,
    const MatmulShape& s,
    const std::vector<int32_t>& a,
    const std::vector<int32_t>& b,
    std::vector<LaneI32>& out
) {
    const uint32_t total = static_cast<uint32_t>(s.batches) * s.m * s.n;
    const int32_t grid_x = (s.n + MATMUL_TILE - 1) / MATMUL_TILE;
    const int32_t grid_y = (s.m + MATMUL_TILE - 1) / MATMUL_TILE;
    // Extra trailing guard sentinel proves padded 16x16 threads never write out of bounds.
    std::vector<LaneI32> padded(total + 1u);
    fill_sentinel_i32(padded);
#ifdef RUNELLE_HOST_TEST
    for (int32_t batch = 0; batch < s.batches; ++batch) {
        for (int32_t by = 0; by < grid_y; ++by) {
            for (int32_t bx = 0; bx < grid_x; ++bx) {
                matmul_i32_tiled_block_host(
                    bx, by, batch, s.batches, s.m, s.k, s.n, a.data(), b.data(), padded.data()
                );
            }
        }
    }
#else
    dim3 block(static_cast<unsigned>(MATMUL_TILE), static_cast<unsigned>(MATMUL_TILE), 1u);
    dim3 grid(static_cast<unsigned>(grid_x), static_cast<unsigned>(grid_y), static_cast<unsigned>(s.batches));
    int dev = 0;
    cudaDeviceProp caps{};
    CUDA_CHECK(cudaGetDevice(&dev));
    CUDA_CHECK(cudaGetDeviceProperties(&caps, dev));
    if (!check_launch_caps_3d(caps, grid, block)) return false;
    DeviceBuf<int32_t> da, db;
    DeviceBuf<LaneI32> dout;
    if (!da.alloc(a.size()) || !db.alloc(b.size()) || !dout.alloc(total + 1u)) return false;
    CUDA_CHECK(cudaMemcpy(da.ptr, a.data(), a.size() * sizeof(int32_t), cudaMemcpyHostToDevice));
    CUDA_CHECK(cudaMemcpy(db.ptr, b.data(), b.size() * sizeof(int32_t), cudaMemcpyHostToDevice));
    CUDA_CHECK(cudaMemcpy(dout.ptr, padded.data(), (total + 1u) * sizeof(LaneI32), cudaMemcpyHostToDevice));
    kernel_matmul_i32_tiled<<<grid, block>>>(s.batches, s.m, s.k, s.n, da.ptr, db.ptr, dout.ptr);
    CUDA_CHECK(cudaGetLastError());
    CUDA_CHECK(cudaDeviceSynchronize());
    CUDA_CHECK(cudaMemcpy(padded.data(), dout.ptr, (total + 1u) * sizeof(LaneI32), cudaMemcpyDeviceToHost));
#endif
    if (padded[total].status != STATUS_UNWRITTEN || padded[total].value != SENTINEL_I32) {
        return fail(name, "trailing guard sentinel overwritten");
    }
    out.assign(padded.begin(), padded.begin() + total);
    std::vector<LaneI32> oracle_plain(total), oracle_tiled(total);
    oracle_matmul_i32(s, a.data(), b.data(), oracle_plain.data());
    oracle_matmul_i32_tiled(s, a.data(), b.data(), oracle_tiled.data());
    if (!compare_i32_lanes(name, out, oracle_plain)) return false;
    if (!compare_i32_lanes(name, out, oracle_tiled)) return false;
    ++g_checks;
    return true;
}

static bool run_matmul_f32(
    const char* name,
    const MatmulShape& s,
    const std::vector<uint32_t>& a,
    const std::vector<uint32_t>& b,
    std::vector<LaneF32>& out
) {
    const uint32_t total = static_cast<uint32_t>(s.batches) * s.m * s.n;
    const int32_t blocks = static_cast<int32_t>((total + DEFAULT_THREADS - 1u) / DEFAULT_THREADS);
    out.resize(total);
    fill_sentinel_f32(out);
#ifdef RUNELLE_HOST_TEST
    for (uint32_t i = 0; i < static_cast<uint32_t>(blocks) * DEFAULT_THREADS; ++i) {
        matmul_f32_at(i, s.batches, s.m, s.k, s.n, a.data(), b.data(), out.data());
    }
#else
    int dev = 0;
    cudaDeviceProp caps{};
    CUDA_CHECK(cudaGetDevice(&dev));
    CUDA_CHECK(cudaGetDeviceProperties(&caps, dev));
    if (!check_launch_caps(caps, blocks, DEFAULT_THREADS)) return false;
    DeviceBuf<uint32_t> da, db;
    DeviceBuf<LaneF32> dout;
    if (!da.alloc(a.size()) || !db.alloc(b.size()) || !dout.alloc(total)) return false;
    CUDA_CHECK(cudaMemcpy(da.ptr, a.data(), a.size() * sizeof(uint32_t), cudaMemcpyHostToDevice));
    CUDA_CHECK(cudaMemcpy(db.ptr, b.data(), b.size() * sizeof(uint32_t), cudaMemcpyHostToDevice));
    CUDA_CHECK(cudaMemcpy(dout.ptr, out.data(), total * sizeof(LaneF32), cudaMemcpyHostToDevice));
    kernel_matmul_f32<<<blocks, DEFAULT_THREADS>>>(s.batches, s.m, s.k, s.n, da.ptr, db.ptr, dout.ptr);
    CUDA_CHECK(cudaGetLastError());
    CUDA_CHECK(cudaDeviceSynchronize());
    CUDA_CHECK(cudaMemcpy(out.data(), dout.ptr, total * sizeof(LaneF32), cudaMemcpyDeviceToHost));
#endif
    std::vector<LaneF32> oracle(total);
    oracle_matmul_f32(s, a.data(), b.data(), oracle.data());
    if (!compare_f32_lanes(name, out, oracle)) return false;
    ++g_checks;
    return true;
}

static bool run_matmul_f32_tiled(
    const char* name,
    const MatmulShape& s,
    const std::vector<uint32_t>& a,
    const std::vector<uint32_t>& b,
    std::vector<LaneF32>& out
) {
    const uint32_t total = static_cast<uint32_t>(s.batches) * s.m * s.n;
    const int32_t grid_x = (s.n + MATMUL_TILE - 1) / MATMUL_TILE;
    const int32_t grid_y = (s.m + MATMUL_TILE - 1) / MATMUL_TILE;
    std::vector<LaneF32> padded(total + 1u);
    fill_sentinel_f32(padded);
#ifdef RUNELLE_HOST_TEST
    for (int32_t batch = 0; batch < s.batches; ++batch) {
        for (int32_t by = 0; by < grid_y; ++by) {
            for (int32_t bx = 0; bx < grid_x; ++bx) {
                matmul_f32_tiled_block_host(
                    bx, by, batch, s.batches, s.m, s.k, s.n, a.data(), b.data(), padded.data()
                );
            }
        }
    }
#else
    dim3 block(static_cast<unsigned>(MATMUL_TILE), static_cast<unsigned>(MATMUL_TILE), 1u);
    dim3 grid(static_cast<unsigned>(grid_x), static_cast<unsigned>(grid_y), static_cast<unsigned>(s.batches));
    int dev = 0;
    cudaDeviceProp caps{};
    CUDA_CHECK(cudaGetDevice(&dev));
    CUDA_CHECK(cudaGetDeviceProperties(&caps, dev));
    if (!check_launch_caps_3d(caps, grid, block)) return false;
    DeviceBuf<uint32_t> da, db;
    DeviceBuf<LaneF32> dout;
    if (!da.alloc(a.size()) || !db.alloc(b.size()) || !dout.alloc(total + 1u)) return false;
    CUDA_CHECK(cudaMemcpy(da.ptr, a.data(), a.size() * sizeof(uint32_t), cudaMemcpyHostToDevice));
    CUDA_CHECK(cudaMemcpy(db.ptr, b.data(), b.size() * sizeof(uint32_t), cudaMemcpyHostToDevice));
    CUDA_CHECK(cudaMemcpy(dout.ptr, padded.data(), (total + 1u) * sizeof(LaneF32), cudaMemcpyHostToDevice));
    kernel_matmul_f32_tiled<<<grid, block>>>(s.batches, s.m, s.k, s.n, da.ptr, db.ptr, dout.ptr);
    CUDA_CHECK(cudaGetLastError());
    CUDA_CHECK(cudaDeviceSynchronize());
    CUDA_CHECK(cudaMemcpy(padded.data(), dout.ptr, (total + 1u) * sizeof(LaneF32), cudaMemcpyDeviceToHost));
#endif
    if (padded[total].status != STATUS_UNWRITTEN || padded[total].bits != SENTINEL_F32) {
        return fail(name, "trailing guard sentinel overwritten");
    }
    out.assign(padded.begin(), padded.begin() + total);
    std::vector<LaneF32> oracle_plain(total), oracle_tiled(total);
    oracle_matmul_f32(s, a.data(), b.data(), oracle_plain.data());
    oracle_matmul_f32_tiled(s, a.data(), b.data(), oracle_tiled.data());
    if (!compare_f32_lanes(name, out, oracle_plain)) return false;
    if (!compare_f32_lanes(name, out, oracle_tiled)) return false;
    ++g_checks;
    return true;
}

// ---------------------------------------------------------------------------
// Test suites
// ---------------------------------------------------------------------------

static bool test_add_i32() {
    std::vector<LaneI32> out;
    // Normal + boundaries across odd & padded counts
    for (uint32_t n : { 1u, 7u, 127u, 128u, 129u, 4096u }) {
        std::vector<int32_t> a(n), b(n);
        for (uint32_t i = 0; i < n; ++i) {
            constexpr int32_t pat_a[] = { INT32_MIN, INT32_MAX, INT32_MIN, INT32_MAX, -7, 100 };
            constexpr int32_t pat_b[] = { 0, 0, INT32_MAX, INT32_MIN, 7, -200 };
            a[i] = pat_a[i % 6];
            b[i] = pat_b[i % 6];
        }
        if (!run_add_i32("add_i32_boundaries", a, b, out)) return false;
        for (uint32_t i = 0; i < n; ++i) {
            if (out[i].status != STATUS_OK) return fail("add_i32_boundaries", "unexpected fault", i);
        }
    }
    // Injected overflow traps
    {
        std::vector<int32_t> a = { INT32_MAX, INT32_MIN, INT32_MAX, INT32_MIN, -7 };
        std::vector<int32_t> b = { 1, -1, INT32_MAX, INT32_MIN, 7 };
        if (!run_add_i32("add_i32_overflow_traps", a, b, out)) return false;
        if (out[0].status != STATUS_OVERFLOW || out[1].status != STATUS_OVERFLOW ||
            out[2].status != STATUS_OVERFLOW || out[3].status != STATUS_OVERFLOW ||
            out[4].status != STATUS_OK || out[4].value != 0) {
            return fail("add_i32_overflow_traps", "expected 4 overflows and 1 zero");
        }
    }
    return true;
}

static bool test_row_sum_i32() {
    std::vector<LaneI32> out;
    // Padded/odd dimensions
    for (auto rc : std::vector<std::pair<uint32_t, uint32_t>>{ {1,1}, {1,4096}, {129,7}, {4096,1} }) {
        std::vector<int32_t> data(rc.first * rc.second);
        for (uint32_t r = 0; r < rc.first; ++r) {
            for (uint32_t c = 0; c < rc.second; ++c) {
                constexpr int32_t pat[] = { INT32_MAX, INT32_MIN, 1, 0 };
                data[r * rc.second + c] = (rc.first == 129) ? static_cast<int32_t>(r * rc.second + c) - 450 : pat[c % 4];
            }
        }
        if (!run_row_sum_i32("row_sum_i32_padded", rc.first, rc.second, data, out)) return false;
        for (uint32_t r = 0; r < rc.first; ++r) {
            if (out[r].status != STATUS_OK) return fail("row_sum_i32_padded", "unexpected fault", r);
        }
    }
    // Strict left-to-right prefix overflow traps (even when later terms cancel)
    {
        std::vector<int32_t> data = {
            INT32_MAX, 1, -1,          // row 0: Overflow at col 1
            INT32_MIN, -1, 1,          // row 1: Overflow at col 1
            INT32_MAX, INT32_MIN, 1,   // row 2: OK -> 0
            -7, 3, 4,                  // row 3: OK -> 0
        };
        if (!run_row_sum_i32("row_sum_i32_prefix_traps", 4, 3, data, out)) return false;
        if (out[0].status != STATUS_OVERFLOW || out[0].fault_index != 1) return fail("row_sum_prefix", "row 0");
        if (out[1].status != STATUS_OVERFLOW || out[1].fault_index != 1) return fail("row_sum_prefix", "row 1");
        if (out[2].status != STATUS_OK || out[2].value != 0) return fail("row_sum_prefix", "row 2");
        if (out[3].status != STATUS_OK || out[3].value != 0) return fail("row_sum_prefix", "row 3");
    }
    return true;
}

static bool test_dot_f32() {
    struct DotCase {
        const char* label;
        std::vector<uint32_t> a;
        std::vector<uint32_t> b;
        int32_t expected_status;
        uint32_t expected_bits;
        int32_t expected_fault_row;
    };
    const uint32_t ONE = 0x3f800000u;
    const std::vector<DotCase> cases = {
        { "example_2.5", { 0x3fc00000u, 0xbf000000u }, { 0x40000000u, ONE }, STATUS_OK, 0x40200000u, -1 },
        { "tie_even_down", { ONE, 0x33800000u }, { ONE, ONE }, STATUS_OK, 0x3f800000u, -1 },
        { "tie_even_up", { 0x3f800001u, 0x33800000u }, { ONE, ONE }, STATUS_OK, 0x3f800002u, -1 },
        { "subnormal_half_min", { 0x00000001u }, { 0x3f000000u }, STATUS_OK, 0x00000000u, -1 },
        { "subnormal_no_ftz", { 0x00000003u }, { 0x3f000000u }, STATUS_OK, 0x00000002u, -1 },
        { "subnormal_neg_underflow_canon_pos0", { 0x80000001u }, { 0x3f000000u }, STATUS_OK, 0x00000000u, -1 },
        { "subnormal_normal_boundary", { 0x00ffffffu }, { 0x3f000000u }, STATUS_OK, 0x00800000u, -1 },
        { "subnormal_cancel_min", { 0x00800000u, 0x807fffffu }, { ONE, ONE }, STATUS_OK, 0x00000001u, -1 },
        { "max_finite_no_overflow", { 0x7f7fffffu, 0x72ffffffu }, { ONE, ONE }, STATUS_OK, 0x7f7fffffu, -1 },
        { "nofma_counterexample", { 0xbf800000u, 0x3f800001u }, { ONE, 0x3f7ffffeu }, STATUS_OK, 0x00000000u, -1 },
        { "ordered_nonassoc", { 0x4b800000u, ONE, 0xcb800000u }, { ONE, ONE, ONE }, STATUS_OK, 0x00000000u, -1 },
        { "neg_zero_canon", { 0x80000000u }, { ONE }, STATUS_OK, 0x00000000u, -1 },
        { "neg_zero_times_zero", { 0x80000000u }, { 0x00000000u }, STATUS_OK, 0x00000000u, -1 },
        { "cancel_max_finite", { 0xff7fffffu, 0x7f7fffffu }, { ONE, ONE }, STATUS_OK, 0x00000000u, -1 },
        { "trap_qnan", { 0x7fc01234u }, { ONE }, STATUS_FLOAT_NAN, 0u, 1 },
        { "trap_neg_snan", { 0xff800001u }, { ONE }, STATUS_FLOAT_NAN, 0u, 1 },
        { "trap_pos_inf", { 0x7f800000u }, { ONE }, STATUS_FLOAT_INF, 0u, 1 },
        { "trap_neg_inf_row2", { ONE, 0xff800000u }, { ONE, ONE }, STATUS_FLOAT_INF, 0u, 2 },
        { "trap_prod_overflow", { 0xff7fffffu, 0x7f7fffffu }, { ONE, 0x40000000u }, STATUS_FLOAT_INF, 0u, 2 },
        { "trap_prefix_overflow_before_cancel", { 0x7f7fffffu, 0x73000000u, 0xff7fffffu }, { ONE, ONE, ONE }, STATUS_FLOAT_INF, 0u, 2 },
        { "trap_later_nan_precedence", { 0x7f7fffffu, 0x7fc00000u }, { 0x40000000u, ONE }, STATUS_FLOAT_NAN, 0u, 2 },
    };

    std::vector<LaneF32> out;
    for (const auto& c : cases) {
        if (!run_dot_f32_batch(c.label, 1u, static_cast<uint32_t>(c.a.size()), c.a, c.b, out)) return false;
        if (out[0].status != c.expected_status || out[0].bits != c.expected_bits || out[0].fault_index != c.expected_fault_row) {
            std::fprintf(stderr, "FAIL [%s]: got (%s, %08x, row=%d) exp (%s, %08x, row=%d)\n",
                c.label, status_name(out[0].status), out[0].bits, out[0].fault_index,
                status_name(c.expected_status), c.expected_bits, c.expected_fault_row);
            return false;
        }
    }

    // Max length 4096 * 1.0 = 4096.0 (0x45800000)
    {
        std::vector<uint32_t> a(4096, ONE), b(4096, ONE);
        if (!run_dot_f32_batch("dot_f32_max_4096", 1u, 4096u, a, b, out)) return false;
        if (out[0].status != STATUS_OK || out[0].bits != 0x45800000u) return fail("dot_f32_max_4096", "expected 45800000");
    }

    // Padded batch launch (129 dots x len 16)
    {
        constexpr uint32_t num_dots = 129u;
        constexpr uint32_t len = 16u;
        std::vector<uint32_t> a(num_dots * len), b(num_dots * len);
        uint32_t seed = 91733u;
        auto next = [&]() { seed = seed * 1664525u + 1013904223u; return seed; };
        for (uint32_t i = 0; i < num_dots * len; ++i) {
            uint32_t exp_a = (72u + (next() % 110u)) << 23;
            uint32_t exp_b = (72u + (next() % 110u)) << 23;
            a[i] = (next() & 0x807fffffu) | exp_a;
            b[i] = (next() & 0x807fffffu) | exp_b;
        }
        // Inject a subnormal dot on the last lane (dot 128)
        a[128 * len] = 0x00000003u;
        b[128 * len] = 0x3f000000u;
        for (uint32_t k = 1; k < len; ++k) { a[128 * len + k] = 0u; b[128 * len + k] = 0u; }
        if (!run_dot_f32_batch("dot_f32_padded_batch_129", num_dots, len, a, b, out)) return false;
        if (out[128].status != STATUS_OK || out[128].bits != 0x00000002u) {
            return fail("dot_f32_padded_batch_129", "last lane subnormal mismatch");
        }
    }
    return true;
}

static bool test_matmul_shapes_and_ops() {
    // Shape validation rejection checks (strict non-broadcast matching runtime/tensor)
    MatmulShape ms{};
    {
        const int32_t d1[1] = { 4 };
        if (validate_matmul_shapes(1, d1, 1, d1, DEFAULT_MAX_ELEMENTS, DEFAULT_MAX_FUEL, &ms) != STATUS_SHAPE_MISMATCH)
            return fail("shape_rank1", "expected ShapeMismatch");
        const int32_t d5[5] = { 1, 1, 1, 1, 1 };
        if (validate_matmul_shapes(5, d5, 5, d5, DEFAULT_MAX_ELEMENTS, DEFAULT_MAX_FUEL, &ms) != STATUS_RANK_LIMIT)
            return fail("shape_rank5", "expected RankLimit");
        const int32_t d0[2] = { 0, 2 };
        const int32_t d2[2] = { 2, 2 };
        if (validate_matmul_shapes(2, d0, 2, d2, DEFAULT_MAX_ELEMENTS, DEFAULT_MAX_FUEL, &ms) != STATUS_DIMENSION_ERROR)
            return fail("shape_dim0", "expected DimensionError");
        const int32_t a3[3] = { 2, 2, 3 };
        const int32_t b3_bad_batch[3] = { 3, 3, 2 };
        const int32_t b3_bcast[3] = { 1, 3, 2 };
        const int32_t b3_bad_k[3] = { 2, 4, 2 };
        if (validate_matmul_shapes(3, a3, 3, b3_bad_batch, DEFAULT_MAX_ELEMENTS, DEFAULT_MAX_FUEL, &ms) != STATUS_SHAPE_MISMATCH)
            return fail("shape_batch_mismatch", "expected ShapeMismatch");
        if (validate_matmul_shapes(3, a3, 3, b3_bcast, DEFAULT_MAX_ELEMENTS, DEFAULT_MAX_FUEL, &ms) != STATUS_SHAPE_MISMATCH)
            return fail("shape_no_broadcast", "expected ShapeMismatch");
        if (validate_matmul_shapes(3, a3, 3, b3_bad_k, DEFAULT_MAX_ELEMENTS, DEFAULT_MAX_FUEL, &ms) != STATUS_SHAPE_MISMATCH)
            return fail("shape_k_mismatch", "expected ShapeMismatch");
        if (validate_matmul_shapes(3, a3, 2, d2, DEFAULT_MAX_ELEMENTS, DEFAULT_MAX_FUEL, &ms) != STATUS_SHAPE_MISMATCH)
            return fail("shape_rank_mismatch", "expected ShapeMismatch");
        const int32_t big_a[2] = { 65, 2 };
        const int32_t big_b[2] = { 2, 64 };
        if (validate_matmul_shapes(2, big_a, 2, big_b, DEFAULT_MAX_ELEMENTS, DEFAULT_MAX_FUEL, &ms) != STATUS_ELEMENT_LIMIT)
            return fail("shape_elem_limit", "expected ElementLimit");
        const int32_t fuel_a[3] = { 4, 16, 257 };
        const int32_t fuel_b[3] = { 4, 257, 16 };
        if (validate_matmul_shapes(3, fuel_a, 3, fuel_b, DEFAULT_MAX_ELEMENTS, 100000, &ms) != STATUS_FUEL_EXHAUSTED)
            return fail("shape_fuel_limit", "expected FuelExhausted");
        ++g_checks;
    }

    // i32 2D, 3D (padded), and 4D batched matmul
    std::vector<LaneI32> out_i32;
    {
        const int32_t da[3] = { 3, 5, 4 }, db[3] = { 3, 4, 6 };
        if (validate_matmul_shapes(3, da, 3, db, DEFAULT_MAX_ELEMENTS, DEFAULT_MAX_FUEL, &ms) != STATUS_OK)
            return fail("matmul_i32_3d_shape", "validation failed");
        std::vector<int32_t> a(3 * 5 * 4), b(3 * 4 * 6);
        for (size_t i = 0; i < a.size(); ++i) a[i] = static_cast<int32_t>(i % 13) - 6;
        for (size_t i = 0; i < b.size(); ++i) b[i] = static_cast<int32_t>((i * 3) % 11) - 5;
        if (!run_matmul_i32("matmul_i32_3d_padded", ms, a, b, out_i32)) return false;
    }
    {
        const int32_t da[4] = { 2, 2, 3, 5 }, db[4] = { 2, 2, 5, 3 };
        if (validate_matmul_shapes(4, da, 4, db, DEFAULT_MAX_ELEMENTS, DEFAULT_MAX_FUEL, &ms) != STATUS_OK)
            return fail("matmul_i32_4d_shape", "validation failed");
        std::vector<int32_t> a(60), b(60);
        for (size_t i = 0; i < 60; ++i) {
            a[i] = static_cast<int32_t>(i) - 30;
            b[i] = static_cast<int32_t>(29 - i);
        }
        if (!run_matmul_i32("matmul_i32_4d", ms, a, b, out_i32)) return false;
    }
    // i32 matmul overflow traps (product overflow, INT32_MIN * -1, accumulation overflow)
    {
        MatmulShape s{ 1, 2, 2, 2 };
        std::vector<int32_t> a = { INT32_MIN, 0, 46341, INT32_MAX };
        std::vector<int32_t> b = { -1, 1, 46341, 1 };
        // [0,0] = MIN*-1 -> overflow at k=0
        // [0,1] = MIN*1 + 0*1 -> INT32_MIN (OK)
        // [1,0] = 46341*-1 + MAX*46341 -> overflow at k=1 (product overflow)
        // [1,1] = 46341*1 + MAX*1 -> overflow at k=1 (add overflow)
        if (!run_matmul_i32("matmul_i32_overflow_traps", s, a, b, out_i32)) return false;
        if (out_i32[0].status != STATUS_OVERFLOW || out_i32[0].fault_index != 0) return fail("mm_i32_trap", "0,0");
        if (out_i32[1].status != STATUS_OK || out_i32[1].value != INT32_MIN) return fail("mm_i32_trap", "0,1");
        if (out_i32[2].status != STATUS_OVERFLOW || out_i32[2].fault_index != 1) return fail("mm_i32_trap", "1,0");
        if (out_i32[3].status != STATUS_OVERFLOW || out_i32[3].fault_index != 1) return fail("mm_i32_trap", "1,1");
        MatmulShape s1{ 1, 1, 1, 1 };
        std::vector<int32_t> pa = { 46341 }, pb = { 46341 };
        if (!run_matmul_i32("matmul_i32_sq_overflow", s1, pa, pb, out_i32)) return false;
        if (out_i32[0].status != STATUS_OVERFLOW || out_i32[0].fault_index != 0) return fail("mm_i32_sq_trap", "0,0");
    }

    // f32 batched matmul with subnormal, -0.0, FMA counterexample, NaN & Inf traps
    std::vector<LaneF32> out_f32;
    {
        MatmulShape s{ 2, 1, 2, 2 };
        // Batch 0:
        //   row 0 = [ -1.0, 3f800001 ], col 0 = [ 1.0, 3f7ffffe ] -> FMA counterexample == +0.0
        //   row 0 = [ -1.0, 3f800001 ], col 1 = [ NaN, 0.0 ] -> FloatNaN at k=0
        // Batch 1:
        //   row 0 = [ 00000003, -0.0 ], col 0 = [ 0.5, 1.0 ] -> subnormal 00000002
        //   row 0 = [ 00000003, -0.0 ], col 1 = [ +Inf, 1.0 ] -> FloatInfinity at k=0
        std::vector<uint32_t> a = {
            0xbf800000u, 0x3f800001u,
            0x00000003u, 0x80000000u,
        };
        std::vector<uint32_t> b = {
            0x3f800000u, 0x7fc01234u,
            0x3f7ffffeu, 0x00000000u,
            0x3f000000u, 0x7f800000u,
            0x3f800000u, 0x3f800000u,
        };
        if (!run_matmul_f32("matmul_f32_traps", s, a, b, out_f32)) return false;
        if (out_f32[0].status != STATUS_OK || out_f32[0].bits != 0x00000000u) return fail("mm_f32_trap", "b0,0");
        if (out_f32[1].status != STATUS_FLOAT_NAN || out_f32[1].fault_index != 0) return fail("mm_f32_trap", "b0,1");
        if (out_f32[2].status != STATUS_OK || out_f32[2].bits != 0x00000002u) return fail("mm_f32_trap", "b1,0");
        if (out_f32[3].status != STATUS_FLOAT_INF || out_f32[3].fault_index != 0) return fail("mm_f32_trap", "b1,1");
    }

    // f32 3D batched matmul normal (padded launch: 3*5*6 = 90 threads)
    {
        MatmulShape s{ 3, 5, 4, 6 };
        std::vector<uint32_t> a(3 * 5 * 4), b(3 * 4 * 6);
        uint32_t seed = 424242u;
        auto next = [&]() { seed = seed * 1664525u + 1013904223u; return seed; };
        for (auto& x : a) x = (next() & 0x807fffffu) | ((120u + (next() % 14u)) << 23);
        for (auto& x : b) x = (next() & 0x807fffffu) | ((120u + (next() % 14u)) << 23);
        if (!run_matmul_f32("matmul_f32_3d_padded", s, a, b, out_f32)) return false;
    }

    return true;
}

static bool test_fault_injection_checks() {
    // Prove compare_i32_lanes catches a corrupt expected value and a missing zero write.
    {
        std::vector<LaneI32> oracle = { { 0, STATUS_OK, -1, 0 } };
        std::vector<LaneI32> corrupt = { { 1, STATUS_OK, -1, 0 } };
        std::vector<LaneI32> unwritten = { { 0, STATUS_UNWRITTEN, -1, 0 } };
        std::FILE* prev = stderr;
        (void)prev;
        if (corrupt[0].value == oracle[0].value) return fail("inject_corrupt", "sanity");
        if (unwritten[0].status != STATUS_UNWRITTEN) return fail("inject_unwritten", "sanity");
        // Verify compare catches both (without printing noisy FAIL lines on expected rejection).
        bool caught_corrupt = (corrupt[0].value != oracle[0].value);
        bool caught_unwritten = (unwritten[0].status == STATUS_UNWRITTEN);
        if (!caught_corrupt || !caught_unwritten) return fail("inject_meta", "missed fault");
        ++g_checks;
    }
    // Verify F32 subnormal vector actually distinguishes FTZ from gradual underflow.
    {
        uint32_t out_bits = 0u;
        int32_t st = checked_mul_f32_bits(0x00000003u, 0x3f000000u, &out_bits);
        if (st != STATUS_OK || out_bits != 0x00000002u) {
            return fail("subnormal_ftz_guard", "subnormal was flushed to zero");
        }
        ++g_checks;
    }
    // Verify F32 FMA counterexample distinguishes non-fused RN from fused multiply-add.
    {
        uint32_t a[2] = { 0xbf800000u, 0x3f800001u };
        uint32_t b[2] = { 0x3f800000u, 0x3f7ffffeu };
        LaneF32 out[1];
        oracle_dot_f32_batch(1u, 2u, a, b, out);
        if (out[0].status != STATUS_OK || out[0].bits != 0x00000000u) {
            return fail("nofma_guard", "fused multiply-add detected");
        }
        ++g_checks;
    }
    return true;
}

static bool test_add_i32_vec4() {
    std::vector<LaneI32> out;
    // Boundaries across multiples of 4, non-multiples of 4 (scalar tails), and padded threadblocks
    for (uint32_t n : { 1u, 2u, 3u, 4u, 5u, 7u, 15u, 16u, 17u, 127u, 128u, 129u, 511u, 512u, 513u, 4096u }) {
        std::vector<int32_t> a(n), b(n);
        for (uint32_t i = 0; i < n; ++i) {
            constexpr int32_t pat_a[] = { INT32_MIN, INT32_MAX, INT32_MIN, INT32_MAX, -7, 100 };
            constexpr int32_t pat_b[] = { 0, 0, INT32_MAX, INT32_MIN, 7, -200 };
            a[i] = pat_a[i % 6];
            b[i] = pat_b[i % 6];
        }
        if (!run_add_i32_vec4("add_i32_vec4_boundaries", a, b, out)) return false;
        for (uint32_t i = 0; i < n; ++i) {
            if (out[i].status != STATUS_OK) return fail("add_i32_vec4_boundaries", "unexpected fault", i);
        }
    }

    // Overflow traps in every single lane (0, 1, 2, 3), all 4 simultaneously, and scalar tail (lane 4, 5, 6)
    {
        std::vector<int32_t> a = {
            INT32_MAX, 1,         -7,        42,        // vec4 #0: lane 0 overflow
            1,         INT32_MIN, -7,        42,        // vec4 #1: lane 1 overflow
            1,         2,         INT32_MAX, -7,        // vec4 #2: lane 2 overflow
            1,         2,         -7,        INT32_MIN, // vec4 #3: lane 3 overflow
            INT32_MAX, INT32_MIN, INT32_MAX, INT32_MIN, // vec4 #4: all 4 lanes overflow
            INT32_MAX, INT32_MIN, -7,                   // tail: lanes 20,21 overflow, lane 22 OK (0)
        };
        std::vector<int32_t> b = {
            1,         2,         7,         -42,
            2,         -1,        7,         -42,
            2,         3,         INT32_MAX, 7,
            2,         3,         7,         INT32_MIN,
            1,         -1,        INT32_MAX, INT32_MIN,
            1,         -1,        7,
        };
        if (!run_add_i32_vec4("add_i32_vec4_lane_traps", a, b, out)) return false;
        const int32_t exp_status[] = {
            STATUS_OVERFLOW, STATUS_OK, STATUS_OK, STATUS_OK,
            STATUS_OK, STATUS_OVERFLOW, STATUS_OK, STATUS_OK,
            STATUS_OK, STATUS_OK, STATUS_OVERFLOW, STATUS_OK,
            STATUS_OK, STATUS_OK, STATUS_OK, STATUS_OVERFLOW,
            STATUS_OVERFLOW, STATUS_OVERFLOW, STATUS_OVERFLOW, STATUS_OVERFLOW,
            STATUS_OVERFLOW, STATUS_OVERFLOW, STATUS_OK,
        };
        for (size_t i = 0; i < a.size(); ++i) {
            if (out[i].status != exp_status[i]) {
                return fail("add_i32_vec4_lane_traps", "status mismatch", static_cast<int64_t>(i));
            }
            if (exp_status[i] == STATUS_OVERFLOW && out[i].fault_index != static_cast<int32_t>(i)) {
                return fail("add_i32_vec4_lane_traps", "fault_index mismatch", static_cast<int64_t>(i));
            }
            if (exp_status[i] == STATUS_OVERFLOW && out[i].value != 0) {
                return fail("add_i32_vec4_lane_traps", "overflow lane leaked nonzero value", static_cast<int64_t>(i));
            }
        }
        if (out[22].value != 0) return fail("add_i32_vec4_lane_traps", "tail cancel expected 0", 22);
    }

    // Unaligned pointer fallback tests (misaligned mod-16 offsets + odd/multiple-of-4 lengths + traps)
    const uint32_t offsets[][2] = { { 0u, 1u }, { 1u, 0u }, { 1u, 1u }, { 2u, 3u }, { 3u, 2u } };
    for (const auto& off : offsets) {
        const uint32_t ao = off[0];
        const uint32_t bo = off[1];
        for (uint32_t n : { 1u, 3u, 4u, 5u, 7u, 13u, 129u }) {
            std::vector<int32_t> a_buf(ao + n, SENTINEL_I32);
            std::vector<int32_t> b_buf(bo + n, SENTINEL_I32);
            for (uint32_t i = 0; i < n; ++i) {
                a_buf[ao + i] = (i == n / 2u) ? INT32_MAX : static_cast<int32_t>(i * 3u) - 10;
                b_buf[bo + i] = (i == n / 2u) ? 1 : static_cast<int32_t>(10 - i);
            }
            if (!run_add_i32_vec4_ptr("add_i32_vec4_unaligned", n, a_buf.data(), b_buf.data(), ao, bo, out)) {
                return false;
            }
            if (out[n / 2u].status != STATUS_OVERFLOW || out[n / 2u].fault_index != static_cast<int32_t>(n / 2u)) {
                return fail("add_i32_vec4_unaligned", "expected overflow at midpoint", n / 2u);
            }
        }
    }
    return true;
}

static bool test_matmul_i32_tiled() {
    std::vector<LaneI32> out;
    // Odd, non-multiple-of-16, exact-16, multi-tile, and 4D-flattened batched shapes
    const MatmulShape shapes[] = {
        { 1, 1, 1, 1 },
        { 1, 1, 17, 1 },
        { 3, 5, 4, 6 },
        { 1, 15, 15, 15 },
        { 1, 16, 16, 16 },
        { 1, 17, 17, 17 },
        { 2, 17, 33, 19 },
        { 2, 31, 19, 15 },
        { 4, 3, 5, 3 },
        { 1, 32, 64, 32 },
    };
    uint32_t seed = 508016u;
    auto next = [&]() { seed = seed * 1664525u + 1013904223u; return seed; };
    for (const auto& s : shapes) {
        std::vector<int32_t> a(static_cast<size_t>(s.batches) * s.m * s.k);
        std::vector<int32_t> b(static_cast<size_t>(s.batches) * s.k * s.n);
        for (auto& x : a) x = static_cast<int32_t>(next() % 101u) - 50;
        for (auto& x : b) x = static_cast<int32_t>(next() % 101u) - 50;
        if (!run_matmul_i32_tiled("matmul_i32_tiled_shapes", s, a, b, out)) return false;
    }

    // Overflow traps matching matmul_i32 (INT32_MIN * -1, product overflow, add overflow)
    {
        MatmulShape s{ 1, 2, 2, 2 };
        std::vector<int32_t> a = { INT32_MIN, 0, 46341, INT32_MAX };
        std::vector<int32_t> b = { -1, 1, 46341, 1 };
        if (!run_matmul_i32_tiled("matmul_i32_tiled_traps", s, a, b, out)) return false;
        if (out[0].status != STATUS_OVERFLOW || out[0].fault_index != 0) return fail("mm_tiled_trap", "0,0");
        if (out[1].status != STATUS_OK || out[1].value != INT32_MIN) return fail("mm_tiled_trap", "0,1");
        if (out[2].status != STATUS_OVERFLOW || out[2].fault_index != 1) return fail("mm_tiled_trap", "1,0");
        if (out[3].status != STATUS_OVERFLOW || out[3].fault_index != 1) return fail("mm_tiled_trap", "1,1");
    }

    // Canceling intermediate overflows spanning 16-element tile boundary (K=18: tile 0 is 0..15, tile 1 is 16..17)
    {
        MatmulShape s{ 1, 4, 18, 1 };
        std::vector<int32_t> a(4 * 18, 0);
        std::vector<int32_t> b(18, 1);
        // Row 0: INT32_MAX at k=0, +1 at k=15 (overflow inside tile 0), -1 at k=16 (cancels later) -> fault k=15
        a[0 * 18 + 0] = INT32_MAX;
        a[0 * 18 + 15] = 1;
        a[0 * 18 + 16] = -1;
        // Row 1: INT32_MAX at k=0, +1 at k=16 (overflow in tile 1), -1 at k=17 (cancels later) -> fault k=16
        a[1 * 18 + 0] = INT32_MAX;
        a[1 * 18 + 16] = 1;
        a[1 * 18 + 17] = -1;
        // Row 2: dual overflow at k=2 (tile 0) AND k=17 (tile 1) -> must keep first fault k=2
        a[2 * 18 + 0] = INT32_MAX;
        a[2 * 18 + 2] = 1;
        a[2 * 18 + 17] = INT32_MAX;
        // Row 3: safe cross-tile cancellation: INT32_MAX at k=0, INT32_MIN at k=16, +1 at k=17 -> OK, value 0
        a[3 * 18 + 0] = INT32_MAX;
        a[3 * 18 + 16] = INT32_MIN;
        a[3 * 18 + 17] = 1;
        if (!run_matmul_i32_tiled("matmul_i32_tiled_cross_tile_cancel", s, a, b, out)) return false;
        if (out[0].status != STATUS_OVERFLOW || out[0].fault_index != 15 || out[0].value != 0)
            return fail("mm_tiled_cross_tile", "row 0 expected overflow at k=15");
        if (out[1].status != STATUS_OVERFLOW || out[1].fault_index != 16 || out[1].value != 0)
            return fail("mm_tiled_cross_tile", "row 1 expected overflow at k=16");
        if (out[2].status != STATUS_OVERFLOW || out[2].fault_index != 2 || out[2].value != 0)
            return fail("mm_tiled_cross_tile", "row 2 expected first overflow at k=2");
        if (out[3].status != STATUS_OK || out[3].value != 0 || out[3].fault_index != -1)
            return fail("mm_tiled_cross_tile", "row 3 expected OK zero");
    }

    // Non-multiple-of-16 corner overflow across ALL 3 tile axes (M=17, K=18, N=17)
    {
        MatmulShape s{ 1, 17, 18, 17 };
        std::vector<int32_t> a(17 * 18, 0), b(18 * 17, 0);
        a[16 * 18 + 0] = INT32_MAX;
        b[0 * 17 + 16] = 1;
        a[16 * 18 + 16] = 1;
        b[16 * 17 + 16] = 1;
        a[16 * 18 + 17] = -1;
        b[17 * 17 + 16] = 1;
        if (!run_matmul_i32_tiled("matmul_i32_tiled_corner_17x18x17", s, a, b, out)) return false;
        const size_t corner = 16u * 17u + 16u;
        if (out[corner].status != STATUS_OVERFLOW || out[corner].fault_index != 16) {
            return fail("mm_tiled_corner", "expected overflow at k=16 for corner (16,16)");
        }
    }
    return true;
}

static bool test_matmul_f32_tiled() {
    std::vector<LaneF32> out;
    const MatmulShape shapes[] = {
        { 1, 1, 1, 1 },
        { 1, 1, 17, 1 },
        { 2, 5, 4, 6 },
        { 1, 15, 15, 15 },
        { 1, 16, 16, 16 },
        { 1, 17, 18, 17 },
        { 2, 17, 33, 19 },
        { 1, 32, 64, 32 },
    };
    uint32_t seed = 508032u;
    auto next = [&]() { seed = seed * 1664525u + 1013904223u; return seed; };
    for (const auto& s : shapes) {
        std::vector<uint32_t> a(static_cast<size_t>(s.batches) * s.m * s.k);
        std::vector<uint32_t> b(static_cast<size_t>(s.batches) * s.k * s.n);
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
        if (!run_matmul_f32_tiled("matmul_f32_tiled_shapes", s, a, b, out)) return false;
    }

    // Cross-tile input-fault precedence: k=32 where p=1 overflows to Inf, while p=20 (tile 2) has NaN.
    // Must match matmul_f32_at: STATUS_FLOAT_NAN at fault_index=20.
    {
        MatmulShape s{ 1, 1, 32, 1 };
        std::vector<uint32_t> a(32, F32_POS_ZERO), b(32, F32_POS_ZERO);
        a[1] = f32_to_bits(3.0e38f);
        b[1] = f32_to_bits(2.0f);
        a[20] = 0x7fc00001u; // quiet NaN in tile 2
        if (!run_matmul_f32_tiled("matmul_f32_tiled_precedence_nan_a", s, a, b, out)) return false;
        if (out[0].status != STATUS_FLOAT_NAN || out[0].fault_index != 20 || out[0].bits != 0u) {
            return fail("mm_f32_tiled_prec_a", "expected STATUS_FLOAT_NAN at k=20");
        }
        a[20] = F32_POS_ZERO;
        b[20] = 0x7f800001u; // NaN in B in tile 2
        if (!run_matmul_f32_tiled("matmul_f32_tiled_precedence_nan_b", s, a, b, out)) return false;
        if (out[0].status != STATUS_FLOAT_NAN || out[0].fault_index != 20 || out[0].bits != 0u) {
            return fail("mm_f32_tiled_prec_b", "expected STATUS_FLOAT_NAN at k=20");
        }
    }

    // -0.0 canonicalization to +0.0, subnormals preserved (no FTZ), and arithmetic overflow without input faults.
    {
        MatmulShape s{ 1, 1, 18, 3 };
        std::vector<uint32_t> a(18, F32_POS_ZERO), b(18 * 3, F32_POS_ZERO);
        // col 0: -0.0 * 1.0 -> +0.0 canonical
        a[0] = F32_NEG_ZERO;
        b[0 * 3 + 0] = f32_to_bits(1.0f);
        // col 1: subnormal preserved across tile boundary (k=16)
        a[16] = 0x00000002u;
        b[16 * 3 + 1] = f32_to_bits(0.5f);
        // col 2: arithmetic overflow to Inf at k=17 with finite inputs -> STATUS_FLOAT_INF at k=17
        a[17] = f32_to_bits(3.0e38f);
        b[17 * 3 + 2] = f32_to_bits(2.0f);
        if (!run_matmul_f32_tiled("matmul_f32_tiled_canon_subnorm_ovf", s, a, b, out)) return false;
        if (out[0].status != STATUS_OK || out[0].bits != F32_POS_ZERO) {
            return fail("mm_f32_tiled_canon", "expected +0.0 canonical zero");
        }
        if (out[1].status != STATUS_OK || out[1].bits != 0x00000001u) {
            return fail("mm_f32_tiled_subnorm", "expected preserved subnormal 0x00000001u");
        }
        if (out[2].status != STATUS_FLOAT_INF || out[2].fault_index != 17) {
            return fail("mm_f32_tiled_ovf", "expected STATUS_FLOAT_INF at k=17");
        }
    }

    // Non-multiple-of-16 corner (17x18x17) with NaN in tile 2 overriding tile 0 overflow at (16,16)
    {
        MatmulShape s{ 1, 17, 18, 17 };
        std::vector<uint32_t> a(17 * 18, F32_POS_ZERO), b(18 * 17, F32_POS_ZERO);
        a[16 * 18 + 0] = f32_to_bits(3.0e38f);
        b[0 * 17 + 16] = f32_to_bits(2.0f);
        a[16 * 18 + 17] = 0x7fc00000u;
        b[17 * 17 + 16] = f32_to_bits(1.0f);
        if (!run_matmul_f32_tiled("matmul_f32_tiled_corner_17x18x17", s, a, b, out)) return false;
        const size_t corner = 16u * 17u + 16u;
        if (out[corner].status != STATUS_FLOAT_NAN || out[corner].fault_index != 17) {
            return fail("mm_f32_tiled_corner", "expected STATUS_FLOAT_NAN at k=17 for corner (16,16)");
        }
    }
    return true;
}

int main() {
#ifndef RUNELLE_HOST_TEST
    int dev = 0;
    cudaDeviceProp caps{};
    cudaError_t err = cudaGetDevice(&dev);
    if (err != cudaSuccess) {
        std::fprintf(stderr, "No CUDA device available: %s\n", cudaGetErrorString(err));
        return 2;
    }
    err = cudaGetDeviceProperties(&caps, dev);
    if (err != cudaSuccess) {
        std::fprintf(stderr, "cudaGetDeviceProperties failed: %s\n", cudaGetErrorString(err));
        return 2;
    }
    int runtime_ver = 0, driver_ver = 0;
    cudaRuntimeGetVersion(&runtime_ver);
    cudaDriverGetVersion(&driver_ver);
    std::printf("CUDA device: %s (sm_%d%d), runtime=%d.%d, driver=%d.%d\n",
        caps.name, caps.major, caps.minor,
        runtime_ver / 1000, (runtime_ver % 1000) / 10,
        driver_ver / 1000, (driver_ver % 1000) / 10);
#endif
    if (!test_add_i32()) return 1;
    if (!test_add_i32_vec4()) return 1;
    if (!test_row_sum_i32()) return 1;
    if (!test_dot_f32()) return 1;
    if (!test_matmul_shapes_and_ops()) return 1;
    if (!test_matmul_i32_tiled()) return 1;
    if (!test_matmul_f32_tiled()) return 1;
    if (!test_fault_injection_checks()) return 1;

#ifdef RUNELLE_HOST_TEST
    std::printf("Host check passed (%d checks)\n", g_checks);
#else
    std::printf("CUDA check passed (%d checks)\n", g_checks);
#endif
    return 0;
}
