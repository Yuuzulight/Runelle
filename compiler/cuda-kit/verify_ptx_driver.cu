// CUDA Driver API host verifier for pure-Runelle-emitted PTX 8.0+ kernels.
// Loads a .ptx file emitted by runellec-ptx via cuModuleLoadDataEx, launches all
// 12 library kernels + 2 general compiled @gpu user kernels (14 kernels total,
// including fault-injection cases for overflow, div0, fuel, bounds, geis, NaN/Inf)
// on real NVIDIA hardware, and compares every 16-byte lane (value/bits, status,
// fault_index, pad) against exact deterministic C++17 CPU oracles.
//
// Uses cuDevicePrimaryCtxRetain / cuDevicePrimaryCtxRelease for CUDA 12/13.0+
// compatibility.
//
// Build (requires CUDA toolkit + NVIDIA driver):
//   nvcc -std=c++17 -O2 -Xcompiler -Wall,-Wextra,-ffp-contract=off compiler/cuda-kit/verify_ptx_driver.cu -lcuda -o verify_ptx_driver
//
// Host-only oracle self-test (no GPU required):
//   g++ -std=c++17 -O2 -Wall -Wextra -Werror -ffp-contract=off -DRUNELLE_HOST_TEST -DRUNELLE_HOST_ORACLE_TEST -x c++ compiler/cuda-kit/verify_ptx_driver.cu -o verify_ptx_oracles
//
// Usage:
//   ./verify_ptx_driver <path/to/runelle_kernels.ptx>

#include "oracle.h"

#ifndef RUNELLE_HOST_ORACLE_TEST
#include <cuda.h>
#endif

#include <cmath>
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

static constexpr int32_t STATUS_DIV_ZERO = 10;
static constexpr int32_t STATUS_BOUNDS = 11;
static constexpr int32_t STATUS_GEIS = 12;

static int g_checks = 0;

// ---------------------------------------------------------------------------
// Strict non-fused IEEE 754 binary32 host oracle helpers (matches PTX 8.0+)
// ---------------------------------------------------------------------------

static inline float f32_sub_rn_nofma(float a, float b) {
    volatile float r = a - b;
    return r;
}

static inline float f32_div_rn_nofma(float a, float b) {
    volatile float r = a / b;
    return r;
}

static inline float f32_sqrt_rn_nofma(float a) {
    volatile float r = std::sqrt(a);
    return r;
}

// IEEE round-to-nearest-even float->int32 matching PTX cvt.rni.s32.f32 for |x| <= 2^23
static inline int32_t rni_f32_to_i32_exact(float x) {
    const uint32_t bits = f32_to_bits(x);
    const int32_t sign = (bits & 0x80000000u) ? -1 : 1;
    const int32_t exp = static_cast<int32_t>((bits >> 23) & 0xffu) - 127;
    if (exp < -1) return 0;
    const uint32_t mant = (bits & 0x007fffffu) | 0x00800000u;
    if (exp == -1) {
        // |x| in [0.5, 1.0): exact 0.5 ties to even (0), > 0.5 rounds to +/-1
        return (bits & 0x007fffffu) == 0u ? 0 : sign;
    }
    if (exp >= 23) {
        if (exp >= 31) return sign < 0 ? INT32_MIN : INT32_MAX;
        return sign * static_cast<int32_t>(mant << (exp - 23));
    }
    const int32_t shift = 23 - exp;
    const uint32_t int_part = mant >> shift;
    const uint32_t rem = mant & ((1u << shift) - 1u);
    const uint32_t half = 1u << (shift - 1);
    uint32_t mag = int_part;
    if (rem > half || (rem == half && (int_part & 1u) != 0u)) {
        mag += 1u;
    }
    return sign * static_cast<int32_t>(mag);
}

// Matches emit_exp_minimax_rn in bootstrap/linux/x64/stage4/runellec-ptx.runelle bit-for-bit.
static inline uint32_t oracle_exp_minimax_rn_bits(uint32_t z_bits) {
    const float z0 = bits_to_f32(z_bits);
    if (z0 < bits_to_f32(0xc2ae0000u)) { // -87.0f
        return F32_POS_ZERO;
    }
    const float t = f32_mul_rn_nofma(z0, bits_to_f32(0x3fb8aa3bu)); // LOG2E
    int32_t k = rni_f32_to_i32_exact(t);
    if (k > 0) k = 0;
    if (k < -126) return F32_POS_ZERO;
    const float fk = static_cast<float>(k);
    const float hi = f32_mul_rn_nofma(fk, bits_to_f32(0x3f317200u)); // LN2_HI
    float r = f32_sub_rn_nofma(z0, hi);
    const float lo = f32_mul_rn_nofma(fk, bits_to_f32(0x35bfbe8eu)); // LN2_LO
    r = f32_sub_rn_nofma(r, lo);
    float p = bits_to_f32(0x39500d01u); // 1/5040
    p = f32_add_rn_nofma(f32_mul_rn_nofma(p, r), bits_to_f32(0x3ab60b61u)); // 1/720
    p = f32_add_rn_nofma(f32_mul_rn_nofma(p, r), bits_to_f32(0x3c088889u)); // 1/120
    p = f32_add_rn_nofma(f32_mul_rn_nofma(p, r), bits_to_f32(0x3d2aaaabu)); // 1/24
    p = f32_add_rn_nofma(f32_mul_rn_nofma(p, r), bits_to_f32(0x3e2aaaabu)); // 1/6
    p = f32_add_rn_nofma(f32_mul_rn_nofma(p, r), bits_to_f32(0x3f000000u)); // 1/2
    p = f32_add_rn_nofma(f32_mul_rn_nofma(p, r), bits_to_f32(0x3f800000u)); // 1
    p = f32_add_rn_nofma(f32_mul_rn_nofma(p, r), bits_to_f32(0x3f800000u)); // 1
    const uint32_t scale_bits = static_cast<uint32_t>(k + 127) << 23;
    uint32_t out_bits = f32_to_bits(f32_mul_rn_nofma(p, bits_to_f32(scale_bits)));
    if (out_bits == F32_NEG_ZERO) out_bits = F32_POS_ZERO;
    return out_bits;
}

static inline void oracle_mul_i32(uint32_t count, const int32_t* a, const int32_t* b, LaneI32* out) {
    for (uint32_t i = 0; i < count; ++i) {
        int32_t v = 0;
        const int32_t st = checked_mul_i32_sub(a[i], b[i], &v);
        out[i] = { (st == STATUS_OK) ? v : 0, st, (st == STATUS_OK) ? -1 : static_cast<int32_t>(i), 0 };
    }
}

static inline void fill_row_fault_f32(uint32_t cols, LaneF32* row_out, int32_t st, int32_t fi) {
    for (uint32_t j = 0; j < cols; ++j) {
        row_out[j] = { F32_POS_ZERO, st, fi, 0 };
    }
}

static inline void oracle_rmsnorm_f32(
    uint32_t rows,
    uint32_t cols,
    const uint32_t* x,
    const uint32_t* weight,
    uint32_t eps_bits,
    LaneF32* out
) {
    for (uint32_t r = 0; r < rows; ++r) {
        if (cols == 0u) continue;
        const uint32_t* xr = x + static_cast<size_t>(r) * cols;
        LaneF32* outr = out + static_cast<size_t>(r) * cols;
        uint32_t eps = 0u;
        int32_t st = check_canon_f32_bits(eps_bits, &eps);
        if (st != STATUS_OK) { fill_row_fault_f32(cols, outr, st, -1); continue; }
        bool failed = false;
        for (uint32_t j = 0; j < cols; ++j) {
            uint32_t tmp = 0u;
            st = check_canon_f32_bits(xr[j], &tmp);
            if (st != STATUS_OK) { fill_row_fault_f32(cols, outr, st, static_cast<int32_t>(j)); failed = true; break; }
            st = check_canon_f32_bits(weight[j], &tmp);
            if (st != STATUS_OK) { fill_row_fault_f32(cols, outr, st, static_cast<int32_t>(j)); failed = true; break; }
        }
        if (failed) continue;
        uint32_t sum_sq = F32_POS_ZERO;
        for (uint32_t j = 0; j < cols; ++j) {
            uint32_t xv = 0u, sq = 0u;
            check_canon_f32_bits(xr[j], &xv);
            st = checked_mul_finite_f32_bits(xv, xv, &sq);
            if (st != STATUS_OK) { fill_row_fault_f32(cols, outr, st, static_cast<int32_t>(j)); failed = true; break; }
            st = checked_add_finite_f32_bits(sum_sq, sq, &sum_sq);
            if (st != STATUS_OK) { fill_row_fault_f32(cols, outr, st, static_cast<int32_t>(j)); failed = true; break; }
        }
        if (failed) continue;
        uint32_t mean_sq = 0u, mean_eps = 0u, denom = 0u;
        st = check_canon_f32_bits(f32_to_bits(f32_div_rn_nofma(bits_to_f32(sum_sq), static_cast<float>(cols))), &mean_sq);
        if (st != STATUS_OK) { fill_row_fault_f32(cols, outr, st, -1); continue; }
        st = checked_add_finite_f32_bits(mean_sq, eps, &mean_eps);
        if (st != STATUS_OK) { fill_row_fault_f32(cols, outr, st, -1); continue; }
        st = check_canon_f32_bits(f32_to_bits(f32_sqrt_rn_nofma(bits_to_f32(mean_eps))), &denom);
        if (st != STATUS_OK) { fill_row_fault_f32(cols, outr, st, -1); continue; }
        for (uint32_t j = 0; j < cols; ++j) {
            uint32_t xv = 0u, wv = 0u, normed = 0u, res = 0u;
            check_canon_f32_bits(xr[j], &xv);
            check_canon_f32_bits(weight[j], &wv);
            st = check_canon_f32_bits(f32_to_bits(f32_div_rn_nofma(bits_to_f32(xv), bits_to_f32(denom))), &normed);
            if (st != STATUS_OK) { fill_row_fault_f32(cols, outr, st, static_cast<int32_t>(j)); failed = true; break; }
            st = checked_mul_finite_f32_bits(normed, wv, &res);
            if (st != STATUS_OK) { fill_row_fault_f32(cols, outr, st, static_cast<int32_t>(j)); failed = true; break; }
            outr[j] = { res, STATUS_OK, -1, 0 };
        }
        (void)failed;
    }
}

static inline void oracle_softmax_f32(
    uint32_t rows,
    uint32_t cols,
    const uint32_t* x,
    LaneF32* out
) {
    for (uint32_t r = 0; r < rows; ++r) {
        if (cols == 0u) continue;
        const uint32_t* xr = x + static_cast<size_t>(r) * cols;
        LaneF32* outr = out + static_cast<size_t>(r) * cols;
        bool failed = false;
        uint32_t row_max = F32_POS_ZERO;
        for (uint32_t j = 0; j < cols; ++j) {
            uint32_t xv = 0u;
            const int32_t st = check_canon_f32_bits(xr[j], &xv);
            if (st != STATUS_OK) { fill_row_fault_f32(cols, outr, st, static_cast<int32_t>(j)); failed = true; break; }
            if (j == 0u || bits_to_f32(xv) > bits_to_f32(row_max)) row_max = xv;
        }
        if (failed) continue;
        uint32_t sum_exp = F32_POS_ZERO;
        for (uint32_t j = 0; j < cols; ++j) {
            uint32_t xv = 0u;
            check_canon_f32_bits(xr[j], &xv);
            const uint32_t z = f32_to_bits(f32_sub_rn_nofma(bits_to_f32(xv), bits_to_f32(row_max)));
            const uint32_t e = oracle_exp_minimax_rn_bits(z);
            const int32_t st = checked_add_finite_f32_bits(sum_exp, e, &sum_exp);
            if (st != STATUS_OK) { fill_row_fault_f32(cols, outr, st, static_cast<int32_t>(j)); failed = true; break; }
        }
        if (failed) continue;
        for (uint32_t j = 0; j < cols; ++j) {
            uint32_t xv = 0u, res = 0u;
            check_canon_f32_bits(xr[j], &xv);
            const uint32_t z = f32_to_bits(f32_sub_rn_nofma(bits_to_f32(xv), bits_to_f32(row_max)));
            const uint32_t e = oracle_exp_minimax_rn_bits(z);
            const int32_t st = check_canon_f32_bits(f32_to_bits(f32_div_rn_nofma(bits_to_f32(e), bits_to_f32(sum_exp))), &res);
            if (st != STATUS_OK) { fill_row_fault_f32(cols, outr, st, static_cast<int32_t>(j)); failed = true; break; }
            outr[j] = { res, STATUS_OK, -1, 0 };
        }
        (void)failed;
    }
}

static inline void oracle_q8_matvec_f32(
    uint32_t rows,
    uint32_t cols,
    const int8_t* w_q8,
    const uint32_t* row_scales,
    const uint32_t* x_f32,
    LaneF32* out
) {
    for (uint32_t r = 0; r < rows; ++r) {
        uint32_t scale = 0u;
        int32_t st = check_canon_f32_bits(row_scales[r], &scale);
        if (st != STATUS_OK) { out[r] = { F32_POS_ZERO, st, -1, 0 }; continue; }
        bool failed = false;
        for (uint32_t j = 0; j < cols; ++j) {
            uint32_t xv = 0u;
            st = check_canon_f32_bits(x_f32[j], &xv);
            if (st != STATUS_OK) { out[r] = { F32_POS_ZERO, st, static_cast<int32_t>(j), 0 }; failed = true; break; }
        }
        if (failed) continue;
        uint32_t acc = F32_POS_ZERO;
        const int8_t* wr = w_q8 + static_cast<size_t>(r) * cols;
        for (uint32_t j = 0; j < cols; ++j) {
            uint32_t xv = 0u, prod = 0u;
            check_canon_f32_bits(x_f32[j], &xv);
            const uint32_t wf = f32_to_bits(static_cast<float>(wr[j]));
            st = checked_mul_finite_f32_bits(wf, xv, &prod);
            if (st != STATUS_OK) { out[r] = { F32_POS_ZERO, st, static_cast<int32_t>(j), 0 }; failed = true; break; }
            st = checked_add_finite_f32_bits(acc, prod, &acc);
            if (st != STATUS_OK) { out[r] = { F32_POS_ZERO, st, static_cast<int32_t>(j), 0 }; failed = true; break; }
        }
        if (failed) continue;
        uint32_t res = 0u;
        st = checked_mul_finite_f32_bits(acc, scale, &res);
        if (st != STATUS_OK) { out[r] = { F32_POS_ZERO, st, -1, 0 }; continue; }
        out[r] = { res, STATUS_OK, -1, 0 };
    }
}

static inline void oracle_aq4_matvec_f32(
    uint32_t rows,
    uint32_t cols,
    const uint8_t* w_q4,
    const uint32_t* row_scales,
    const uint32_t* x_f32,
    LaneF32* out
) {
    const size_t row_bytes = (static_cast<size_t>(cols) + 1u) >> 1;
    for (uint32_t r = 0; r < rows; ++r) {
        uint32_t scale = 0u;
        int32_t st = check_canon_f32_bits(row_scales[r], &scale);
        if (st != STATUS_OK) { out[r] = { F32_POS_ZERO, st, -1, 0 }; continue; }
        bool failed = false;
        for (uint32_t j = 0; j < cols; ++j) {
            uint32_t xv = 0u;
            st = check_canon_f32_bits(x_f32[j], &xv);
            if (st != STATUS_OK) { out[r] = { F32_POS_ZERO, st, static_cast<int32_t>(j), 0 }; failed = true; break; }
        }
        if (failed) continue;
        uint32_t acc = F32_POS_ZERO;
        const uint8_t* wr = w_q4 + static_cast<size_t>(r) * row_bytes;
        for (uint32_t j = 0; j < cols; ++j) {
            uint32_t xv = 0u, prod = 0u;
            check_canon_f32_bits(x_f32[j], &xv);
            const uint8_t packed = wr[j >> 1];
            const uint32_t nib = ((j & 1u) != 0u) ? ((packed >> 4) & 0x0fu) : (packed & 0x0fu);
            const int32_t q = (nib >= 8u) ? (static_cast<int32_t>(nib) - 16) : static_cast<int32_t>(nib);
            const uint32_t wf = f32_to_bits(static_cast<float>(q));
            st = checked_mul_finite_f32_bits(wf, xv, &prod);
            if (st != STATUS_OK) { out[r] = { F32_POS_ZERO, st, static_cast<int32_t>(j), 0 }; failed = true; break; }
            st = checked_add_finite_f32_bits(acc, prod, &acc);
            if (st != STATUS_OK) { out[r] = { F32_POS_ZERO, st, static_cast<int32_t>(j), 0 }; failed = true; break; }
        }
        if (failed) continue;
        uint32_t res = 0u;
        st = checked_mul_finite_f32_bits(acc, scale, &res);
        if (st != STATUS_OK) { out[r] = { F32_POS_ZERO, st, -1, 0 }; continue; }
        out[r] = { res, STATUS_OK, -1, 0 };
    }
}

static inline void oracle_fwht256_f32(
    uint32_t rows,
    const uint32_t* x,
    LaneF32* out
) {
    static constexpr uint32_t N = 256u;
    static constexpr uint32_t SCALE_BITS = 0x3d800000u; // 1/sqrt(256) = 0.0625f exact power of 2
    for (uint32_t r = 0; r < rows; ++r) {
        const uint32_t* xr = x + static_cast<size_t>(r) * N;
        LaneF32* outr = out + static_cast<size_t>(r) * N;
        uint32_t buf[N];
        uint32_t next_buf[N];
        bool failed = false;
        for (uint32_t j = 0; j < N; ++j) {
            const int32_t st = check_canon_f32_bits(xr[j], &buf[j]);
            if (st != STATUS_OK) {
                fill_row_fault_f32(N, outr, st, static_cast<int32_t>(j));
                failed = true;
                break;
            }
        }
        if (failed) continue;
        for (uint32_t s = 1u; s < N; s <<= 1) {
            int32_t first_st = 0;
            int32_t first_idx = -1;
            for (uint32_t t = 0; t < N; ++t) {
                const uint32_t partner = t ^ s;
                const float self_v = bits_to_f32(buf[t]);
                const float part_v = bits_to_f32(buf[partner]);
                const float res_f = ((t & s) == 0u)
                    ? f32_add_rn_nofma(self_v, part_v)
                    : f32_sub_rn_nofma(part_v, self_v);
                uint32_t canon = F32_POS_ZERO;
                const int32_t st = check_canon_f32_bits(f32_to_bits(res_f), &canon);
                if (st != STATUS_OK) {
                    if (first_st == 0) {
                        first_st = st;
                        first_idx = static_cast<int32_t>(t);
                    }
                    next_buf[t] = F32_POS_ZERO;
                } else {
                    next_buf[t] = canon;
                }
            }
            if (first_st != 0) {
                fill_row_fault_f32(N, outr, first_st, first_idx);
                failed = true;
                break;
            }
            for (uint32_t t = 0; t < N; ++t) {
                buf[t] = next_buf[t];
            }
        }
        if (failed) continue;
        for (uint32_t t = 0; t < N; ++t) {
            uint32_t scaled = F32_POS_ZERO;
            const int32_t st = checked_mul_finite_f32_bits(buf[t], SCALE_BITS, &scaled);
            if (st != STATUS_OK) {
                fill_row_fault_f32(N, outr, st, static_cast<int32_t>(t));
                failed = true;
                break;
            }
            outr[t] = { scaled, STATUS_OK, -1, 0 };
        }
        (void)failed;
    }
}

static inline int32_t checked_sub_i32_wide(int32_t a, int32_t b, int32_t* out) {
    const int64_t d = static_cast<int64_t>(a) - static_cast<int64_t>(b);
    if (d < INT32_MIN || d > INT32_MAX) return STATUS_OVERFLOW;
    *out = static_cast<int32_t>(d);
    return STATUS_OK;
}

static inline int32_t checked_div_i32(int32_t a, int32_t b, int32_t* out) {
    if (b == 0 || (a == INT32_MIN && b == -1)) return STATUS_DIV_ZERO;
    *out = a / b;
    return STATUS_OK;
}

static inline int32_t checked_rem_i32(int32_t a, int32_t b, int32_t* out) {
    if (b == 0 || (a == INT32_MIN && b == -1)) return STATUS_DIV_ZERO;
    *out = a % b;
    return STATUS_OK;
}

static inline void oracle_user_affine_div(
    uint32_t count,
    const int32_t* a,
    int32_t n,
    int32_t denom,
    int32_t scale,
    LaneI32* out
) {
    for (uint32_t uid = 0; uid < count; ++uid) {
        const int32_t id = static_cast<int32_t>(uid);
        if (!(scale > 0)) { out[uid] = { 0, STATUS_GEIS, id, 0 }; continue; }
        if (id < 0 || id >= n) { out[uid] = { 0, STATUS_BOUNDS, id, 0 }; continue; }
        const int32_t x = a[id];
        int32_t scaled = 0;
        int32_t st = checked_mul_i32_wide(x, scale, &scaled);
        if (st != STATUS_OK) { out[uid] = { 0, st, id, 0 }; continue; }
        if ((x & 1) == 0) {
            int32_t q = 0, t1 = 0, r = 0, t2 = 0;
            st = checked_div_i32(scaled, denom, &q);
            if (st != STATUS_OK) { out[uid] = { 0, st, id, 0 }; continue; }
            const int32_t shl = static_cast<int32_t>(static_cast<uint32_t>(x) << 1) ^ 3;
            st = checked_add_i32_wide(q, shl, &t1);
            if (st != STATUS_OK) { out[uid] = { 0, st, id, 0 }; continue; }
            st = checked_rem_i32(scaled, denom, &r);
            if (st != STATUS_OK) { out[uid] = { 0, st, id, 0 }; continue; }
            st = checked_sub_i32_wide(t1, r, &t2);
            if (st != STATUS_OK) { out[uid] = { 0, st, id, 0 }; continue; }
            out[uid] = { t2, STATUS_OK, -1, 0 };
        } else {
            int32_t q = 0, t2 = 0;
            st = checked_div_i32(scaled, denom, &q);
            if (st != STATUS_OK) { out[uid] = { 0, st, id, 0 }; continue; }
            st = checked_sub_i32_wide(q, x >> 1, &t2);
            if (st != STATUS_OK) { out[uid] = { 0, st, id, 0 }; continue; }
            out[uid] = { t2, STATUS_OK, -1, 0 };
        }
    }
}

static inline void oracle_user_loop_sum(
    uint32_t count,
    uint32_t fuel_budget,
    const int32_t* data,
    int32_t n,
    int32_t limit,
    LaneI32* out
) {
    for (uint32_t uid = 0; uid < count; ++uid) {
        const int32_t id = static_cast<int32_t>(uid);
        if (!(limit >= 0)) { out[uid] = { 0, STATUS_GEIS, id, 0 }; continue; }
        uint32_t fuel = fuel_budget;
        int32_t acc = 0;
        int32_t i = 0;
        bool faulted = false;
        while (i < limit) {
            if (fuel == 0u) {
                out[uid] = { 0, STATUS_FUEL_EXHAUSTED, static_cast<int32_t>(fuel_budget), 0 };
                faulted = true;
                break;
            }
            fuel -= 1u;
            if (i >= n) break;
            if (i < 0) {
                out[uid] = { 0, STATUS_BOUNDS, i, 0 };
                faulted = true;
                break;
            }
            const int32_t v = data[i];
            if (v == 0) {
                const int32_t st = checked_add_i32_wide(i, 1, &i);
                if (st != STATUS_OK) { out[uid] = { 0, st, id, 0 }; faulted = true; break; }
                continue;
            }
            int32_t st = checked_add_i32_wide(acc, v, &acc);
            if (st != STATUS_OK) { out[uid] = { 0, st, id, 0 }; faulted = true; break; }
            st = checked_add_i32_wide(i, 1, &i);
            if (st != STATUS_OK) { out[uid] = { 0, st, id, 0 }; faulted = true; break; }
        }
        if (faulted) continue;
        int32_t res = 0;
        const int32_t st = checked_add_i32_wide(acc, id, &res);
        if (st != STATUS_OK) { out[uid] = { 0, st, id, 0 }; continue; }
        out[uid] = { res, STATUS_OK, -1, 0 };
    }
}

[[maybe_unused]] static void fill_sentinel_i32(std::vector<LaneI32>& buf) {
    for (auto& lane : buf) {
        lane.value = SENTINEL_I32;
        lane.status = STATUS_UNWRITTEN;
        lane.fault_index = -99;
        lane.pad = 0x11223344;
    }
}

[[maybe_unused]] static void fill_sentinel_f32(std::vector<LaneF32>& buf) {
    for (auto& lane : buf) {
        lane.bits = SENTINEL_F32;
        lane.status = STATUS_UNWRITTEN;
        lane.fault_index = -99;
        lane.pad = 0x11223344;
    }
}

[[maybe_unused]] static void verify_lanes_i32(const char* name, const std::vector<LaneI32>& actual, const std::vector<LaneI32>& exp) {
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

#ifdef RUNELLE_HOST_ORACLE_TEST
int main() {
    // Verify all new host oracle helpers compile strictly under -Wall -Wextra -Werror
    // and produce exact deterministic outputs for OK + fault cases.
    std::vector<uint32_t> x = { 0x3f800000u, 0x40000000u, 0x40400000u, 0x7fc00001u, 0x3f800000u, 0x00000000u };
    std::vector<uint32_t> w = { 0x3f800000u, 0x3f000000u, 0x40000000u };
    std::vector<LaneF32> rms_out(6);
    oracle_rmsnorm_f32(2, 3, x.data(), w.data(), 0x3727c5acu, rms_out.data());
    if (rms_out[0].status != STATUS_OK || rms_out[3].status != STATUS_FLOAT_NAN || rms_out[3].fault_index != 0) {
        std::fprintf(stderr, "FAIL: rmsnorm host oracle\n");
        return 1;
    }
    ++g_checks;

    std::vector<LaneF32> sm_out(6);
    oracle_softmax_f32(2, 3, x.data(), sm_out.data());
    if (sm_out[0].status != STATUS_OK || sm_out[3].status != STATUS_FLOAT_NAN || sm_out[3].fault_index != 0) {
        std::fprintf(stderr, "FAIL: softmax host oracle\n");
        return 1;
    }
    const float sm_sum = bits_to_f32(sm_out[0].bits) + bits_to_f32(sm_out[1].bits) + bits_to_f32(sm_out[2].bits);
    if (std::fabs(sm_sum - 1.0f) > 1e-5f) {
        std::fprintf(stderr, "FAIL: softmax sum=%f\n", sm_sum);
        return 1;
    }
    ++g_checks;

    std::vector<int8_t> wq = { 1, -2, 3, -128, 0, 127 };
    std::vector<uint32_t> scales = { 0x3f000000u, 0x3e800000u };
    std::vector<uint32_t> xv = { 0x40000000u, 0x40400000u, 0xbf800000u };
    std::vector<LaneF32> q8_out(2);
    oracle_q8_matvec_f32(2, 3, wq.data(), scales.data(), xv.data(), q8_out.data());
    if (q8_out[0].status != STATUS_OK || q8_out[0].bits != f32_to_bits(-3.5f)) {
        std::fprintf(stderr, "FAIL: q8_matvec host oracle row 0\n");
        return 1;
    }
    ++g_checks;

    std::vector<int32_t> ua = { 4, 5, INT32_MAX, INT32_MIN };
    std::vector<LaneI32> ua_out(5);
    oracle_user_affine_div(5, ua.data(), 4, 2, 1, ua_out.data());
    if (ua_out[0].status != STATUS_OK || ua_out[4].status != STATUS_BOUNDS || ua_out[4].fault_index != 4) {
        std::fprintf(stderr, "FAIL: user_affine_div host oracle\n");
        return 1;
    }
    oracle_user_affine_div(1, ua.data() + 3, 1, -1, 1, ua_out.data());
    if (ua_out[0].status != STATUS_DIV_ZERO) {
        std::fprintf(stderr, "FAIL: user_affine_div INT_MIN/-1 oracle\n");
        return 1;
    }
    oracle_user_affine_div(1, ua.data(), 1, 1, 0, ua_out.data());
    if (ua_out[0].status != STATUS_GEIS) {
        std::fprintf(stderr, "FAIL: user_affine_div geis oracle\n");
        return 1;
    }
    ++g_checks;

    std::vector<int32_t> ldata = { 3, 0, 4, 5 };
    std::vector<LaneI32> lout(2);
    oracle_user_loop_sum(2, 10, ldata.data(), 4, 6, lout.data());
    if (lout[0].status != STATUS_OK || lout[0].value != 12 || lout[1].value != 13) {
        std::fprintf(stderr, "FAIL: user_loop_sum ok oracle\n");
        return 1;
    }
    oracle_user_loop_sum(1, 2, ldata.data(), 4, 4, lout.data());
    if (lout[0].status != STATUS_FUEL_EXHAUSTED || lout[0].fault_index != 2) {
        std::fprintf(stderr, "FAIL: user_loop_sum fuel oracle\n");
        return 1;
    }
    ++g_checks;

    // Reference check that exp_minimax_rn(0.0f) == 1.0f exactly
    if (oracle_exp_minimax_rn_bits(F32_POS_ZERO) != 0x3f800000u) {
        std::fprintf(stderr, "FAIL: exp_minimax_rn(0.0) != 1.0\n");
        return 1;
    }
    ++g_checks;

    // Smoke-check existing vec4 & tiled matmul oracles from oracle.h
    std::vector<int32_t> va = { 1, 2, 3, 4, INT32_MAX };
    std::vector<int32_t> vb = { 10, 20, 30, 40, 1 };
    std::vector<LaneI32> vout(5);
    oracle_add_i32_vec4(5, va.data(), vb.data(), vout.data());
    if (vout[0].value != 11 || vout[4].status != STATUS_OVERFLOW || vout[4].fault_index != 4) {
        std::fprintf(stderr, "FAIL: vec4 oracle\n");
        return 1;
    }
    ++g_checks;

    // Verify 16x16 tiled f32 oracle agrees with scalar f32 oracle
    MatmulShape ms = { 1, 2, 2, 2 };
    std::vector<uint32_t> ma = { 0x3f800001u, 0xbf800000u, 0x00000003u, 0x80000000u };
    std::vector<uint32_t> mb = { 0x3f7fffffu, 0x3f000000u, 0x3f800000u, 0x3f800000u };
    std::vector<LaneF32> o1(4), o2(4);
    oracle_matmul_f32(ms, ma.data(), mb.data(), o1.data());
    oracle_matmul_f32_tiled(ms, ma.data(), mb.data(), o2.data());
    verify_lanes_f32("oracle_matmul_f32_tiled", o2, o1);

    // Verify aq4_matvec_f32 (low nibble = even col, high nibble = odd col, [-8..7])
    // Row 0: [7, -7, 1, -1] => bytes 0x97, 0xF1; scale 0.5
    // Row 1: [-8, 0, 7, -8] => bytes 0x08, 0x87; scale 0.25
    // Row 2: [1, 1, 1, 1]   => bytes 0x11, 0x11; scale NaN
    std::vector<uint8_t> aq4_w = { 0x97u, 0xF1u, 0x08u, 0x87u, 0x11u, 0x11u };
    std::vector<uint32_t> aq4_s = { f32_to_bits(0.5f), f32_to_bits(0.25f), 0x7fc00001u };
    std::vector<uint32_t> aq4_x = { f32_to_bits(2.0f), f32_to_bits(1.0f), f32_to_bits(3.0f), f32_to_bits(-2.0f) };
    std::vector<LaneF32> aq4_out(3);
    oracle_aq4_matvec_f32(3, 4, aq4_w.data(), aq4_s.data(), aq4_x.data(), aq4_out.data());
    // Row 0: (7*2 + (-7)*1 + 1*3 + (-1)*(-2)) * 0.5 = (14 - 7 + 3 + 2) * 0.5 = 6.0
    // Row 1: ((-8)*2 + 0 + 7*3 + (-8)*(-2)) * 0.25 = (-16 + 21 + 16) * 0.25 = 5.25
    if (aq4_out[0].status != STATUS_OK || aq4_out[0].bits != f32_to_bits(6.0f) ||
        aq4_out[1].status != STATUS_OK || aq4_out[1].bits != f32_to_bits(5.25f) ||
        aq4_out[2].status != STATUS_FLOAT_NAN || aq4_out[2].fault_index != -1) {
        std::fprintf(stderr, "FAIL: aq4_matvec_f32 host oracle\n");
        return 1;
    }
    ++g_checks;

    // Verify fwht256_f32 involution: FWHT(FWHT(v)) == v exactly on dyadic values + NaN fault
    std::vector<uint32_t> fw_in(512, F32_POS_ZERO);
    fw_in[0] = f32_to_bits(1.0f);
    fw_in[1] = f32_to_bits(-2.0f);
    fw_in[5] = f32_to_bits(3.5f);
    fw_in[255] = f32_to_bits(0.5f);
    fw_in[256 + 17] = 0x7fc00003u; // NaN fault at col=17 in row 1
    std::vector<LaneF32> fw_mid(512), fw_rt(256);
    oracle_fwht256_f32(2, fw_in.data(), fw_mid.data());
    std::vector<uint32_t> fw_mid_bits(256);
    for (uint32_t i = 0; i < 256u; ++i) {
        if (fw_mid[i].status != STATUS_OK) {
            std::fprintf(stderr, "FAIL: fwht256 row 0 status\n");
            return 1;
        }
        if (fw_mid[256u + i].status != STATUS_FLOAT_NAN || fw_mid[256u + i].fault_index != 17) {
            std::fprintf(stderr, "FAIL: fwht256 row 1 NaN fault\n");
            return 1;
        }
        fw_mid_bits[i] = fw_mid[i].bits;
    }
    oracle_fwht256_f32(1, fw_mid_bits.data(), fw_rt.data());
    for (uint32_t i = 0; i < 256u; ++i) {
        if (fw_rt[i].status != STATUS_OK || fw_rt[i].bits != fw_in[i]) {
            std::fprintf(stderr, "FAIL: fwht256 involution mismatch at %u\n", i);
            return 1;
        }
    }
    ++g_checks;

    std::printf("Host oracle check passed (%d checks)\n", g_checks);
    return 0;
}
#else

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

    cuMemFree(da); cuMemFree(db); cuMemFree(dout);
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

    cuMemFree(da); cuMemFree(db); cuMemFree(dout);
    verify_lanes_i32("runelle_mul_i32", got, exp);
}

static void run_row_sum_i32(CUmodule mod) {
    const int32_t min_i = std::numeric_limits<int32_t>::min();
    const int32_t max_i = std::numeric_limits<int32_t>::max();
    uint32_t rows = 4, cols = 3;
    std::vector<int32_t> data = {
        1, -2, 3,
        max_i, 1, -1,
        min_i, -1, 1,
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

    cuMemFree(ddata); cuMemFree(dout);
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

    cuMemFree(da); cuMemFree(db); cuMemFree(dout);
    verify_lanes_i32("runelle_matmul_i32", got, exp);
}

static void run_matmul_f32(CUmodule mod) {
    MatmulShape s = { 1, 2, 3, 2 };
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

    cuMemFree(da); cuMemFree(db); cuMemFree(dout);
    verify_lanes_f32("runelle_matmul_f32", got, exp);
}

static void run_add_i32_vec4(CUmodule mod) {
    const int32_t min_i = std::numeric_limits<int32_t>::min();
    const int32_t max_i = std::numeric_limits<int32_t>::max();
    // 11 elements = 2 full 128-bit vec4 groups + 3 scalar tail elements
    std::vector<int32_t> a = { 5, max_i, max_i, min_i, min_i, 0, -7, 100, 1, max_i, -5 };
    std::vector<int32_t> b = { -2, 0, 1, 0, -1, 0, 7, -200, 2, 1, 5 };
    uint32_t count = static_cast<uint32_t>(a.size());
    std::vector<LaneI32> exp(count), got(count);
    oracle_add_i32_vec4(count, a.data(), b.data(), exp.data());
    fill_sentinel_i32(got);

    CUdeviceptr da = 0, db = 0, dout = 0;
    check_cu(cuMemAlloc(&da, count * sizeof(int32_t)), "cuMemAlloc da");
    check_cu(cuMemAlloc(&db, count * sizeof(int32_t)), "cuMemAlloc db");
    check_cu(cuMemAlloc(&dout, count * sizeof(LaneI32)), "cuMemAlloc dout");
    check_cu(cuMemcpyHtoD(da, a.data(), count * sizeof(int32_t)), "HtoD a");
    check_cu(cuMemcpyHtoD(db, b.data(), count * sizeof(int32_t)), "HtoD b");
    check_cu(cuMemcpyHtoD(dout, got.data(), count * sizeof(LaneI32)), "HtoD sentinel");

    CUfunction fn = load_kernel(mod, "runelle_add_i32_vec4");
    void* args[] = { &count, &da, &db, &dout };
    uint32_t vecs = (count + 3u) / 4u;
    check_cu(cuLaunchKernel(fn, (vecs + 31u) / 32u, 1, 1, 32, 1, 1, 0, nullptr, args, nullptr), "launch add_i32_vec4");
    check_cu(cuCtxSynchronize(), "sync add_i32_vec4");
    check_cu(cuMemcpyDtoH(got.data(), dout, count * sizeof(LaneI32)), "DtoH out");

    cuMemFree(da); cuMemFree(db); cuMemFree(dout);
    verify_lanes_i32("runelle_add_i32_vec4", got, exp);
}

static void run_matmul_f32_tiled(CUmodule mod) {
    // 2 batches x 17 x 18 x 17 exercises multiple 16x16 tiles + partial edge tiles
    MatmulShape s = { 2, 17, 18, 17 };
    std::vector<uint32_t> a(static_cast<size_t>(s.batches * s.m * s.k), 0x3f000000u);
    std::vector<uint32_t> b(static_cast<size_t>(s.batches * s.k * s.n), 0x3e800000u);
    // Inject non-fused FMA counterexample in batch 0, row 0, col 0
    a[0] = 0x3f800001u; a[1] = 0xbf800000u; for (int k = 2; k < s.k; ++k) a[k] = 0u;
    b[0] = 0x3f7fffffu; b[s.n] = 0x3f800000u;
    // Inject input NaN precedence over arithmetic overflow in batch 1, row 16, col 16
    const size_t a_off = static_cast<size_t>(s.m * s.k + 16 * s.k);
    const size_t b_off = static_cast<size_t>(s.k * s.n);
    a[a_off + 0] = 0x7f7fffffu; a[a_off + 1] = 0x7f7fffffu; a[a_off + 17] = 0x7fc01234u;
    b[b_off + 0 * s.n + 16] = 0x40000000u;
    b[b_off + 1 * s.n + 16] = 0x40000000u;
    b[b_off + 17 * s.n + 16] = 0x3f800000u;

    uint32_t total = static_cast<uint32_t>(s.batches * s.m * s.n);
    std::vector<LaneF32> exp(total), got(total);
    oracle_matmul_f32_tiled(s, a.data(), b.data(), exp.data());
    fill_sentinel_f32(got);

    CUdeviceptr da = 0, db = 0, dout = 0;
    check_cu(cuMemAlloc(&da, a.size() * sizeof(uint32_t)), "cuMemAlloc da");
    check_cu(cuMemAlloc(&db, b.size() * sizeof(uint32_t)), "cuMemAlloc db");
    check_cu(cuMemAlloc(&dout, total * sizeof(LaneF32)), "cuMemAlloc dout");
    check_cu(cuMemcpyHtoD(da, a.data(), a.size() * sizeof(uint32_t)), "HtoD a");
    check_cu(cuMemcpyHtoD(db, b.data(), b.size() * sizeof(uint32_t)), "HtoD b");
    check_cu(cuMemcpyHtoD(dout, got.data(), total * sizeof(LaneF32)), "HtoD sentinel");

    CUfunction fn = load_kernel(mod, "runelle_matmul_f32_tiled");
    void* args[] = { &s.batches, &s.m, &s.k, &s.n, &da, &db, &dout };
    uint32_t gx = static_cast<uint32_t>((s.n + 15) / 16);
    uint32_t gy = static_cast<uint32_t>((s.m + 15) / 16);
    check_cu(cuLaunchKernel(fn, gx, gy, static_cast<uint32_t>(s.batches), 16, 16, 1, 0, nullptr, args, nullptr), "launch matmul_f32_tiled");
    check_cu(cuCtxSynchronize(), "sync matmul_f32_tiled");
    check_cu(cuMemcpyDtoH(got.data(), dout, total * sizeof(LaneF32)), "DtoH out");

    cuMemFree(da); cuMemFree(db); cuMemFree(dout);
    verify_lanes_f32("runelle_matmul_f32_tiled", got, exp);
}

static void run_rmsnorm_f32(CUmodule mod) {
    uint32_t rows = 3, cols = 4;
    uint32_t eps_bits = 0x3727c5acu; // 1e-5f
    std::vector<uint32_t> x = {
        f32_to_bits(1.0f), f32_to_bits(-2.0f), f32_to_bits(3.0f), f32_to_bits(-4.0f),
        f32_to_bits(0.5f), 0x7fc00001u, f32_to_bits(1.0f), f32_to_bits(2.0f), // NaN fault at col=1
        0x80000000u, 0x00000003u, f32_to_bits(2.0f), f32_to_bits(0.0f)         // -0.0 + subnormal
    };
    std::vector<uint32_t> w = { f32_to_bits(1.0f), f32_to_bits(0.5f), f32_to_bits(-1.5f), f32_to_bits(2.0f) };
    uint32_t total = rows * cols;
    std::vector<LaneF32> exp(total), got(total);
    oracle_rmsnorm_f32(rows, cols, x.data(), w.data(), eps_bits, exp.data());
    fill_sentinel_f32(got);

    CUdeviceptr dx = 0, dw = 0, dout = 0;
    check_cu(cuMemAlloc(&dx, x.size() * sizeof(uint32_t)), "cuMemAlloc dx");
    check_cu(cuMemAlloc(&dw, w.size() * sizeof(uint32_t)), "cuMemAlloc dw");
    check_cu(cuMemAlloc(&dout, total * sizeof(LaneF32)), "cuMemAlloc dout");
    check_cu(cuMemcpyHtoD(dx, x.data(), x.size() * sizeof(uint32_t)), "HtoD x");
    check_cu(cuMemcpyHtoD(dw, w.data(), w.size() * sizeof(uint32_t)), "HtoD w");
    check_cu(cuMemcpyHtoD(dout, got.data(), total * sizeof(LaneF32)), "HtoD sentinel");

    CUfunction fn = load_kernel(mod, "runelle_rmsnorm_f32");
    void* args[] = { &rows, &cols, &dx, &dw, &eps_bits, &dout };
    check_cu(cuLaunchKernel(fn, 1, 1, 1, 32, 1, 1, 0, nullptr, args, nullptr), "launch rmsnorm_f32");
    check_cu(cuCtxSynchronize(), "sync rmsnorm_f32");
    check_cu(cuMemcpyDtoH(got.data(), dout, total * sizeof(LaneF32)), "DtoH out");

    cuMemFree(dx); cuMemFree(dw); cuMemFree(dout);
    verify_lanes_f32("runelle_rmsnorm_f32", got, exp);
}

static void run_softmax_f32(CUmodule mod) {
    uint32_t rows = 3, cols = 4;
    std::vector<uint32_t> x = {
        f32_to_bits(-2.0f), f32_to_bits(0.0f), f32_to_bits(1.5f), f32_to_bits(-100.0f),
        f32_to_bits(1.0f), f32_to_bits(2.0f), 0x7f800000u, f32_to_bits(3.0f), // +Inf fault at col=2
        f32_to_bits(-5.0f), f32_to_bits(-2.0f), f32_to_bits(-10.0f), 0x80000000u
    };
    uint32_t total = rows * cols;
    std::vector<LaneF32> exp(total), got(total);
    oracle_softmax_f32(rows, cols, x.data(), exp.data());
    fill_sentinel_f32(got);

    CUdeviceptr dx = 0, dout = 0;
    check_cu(cuMemAlloc(&dx, x.size() * sizeof(uint32_t)), "cuMemAlloc dx");
    check_cu(cuMemAlloc(&dout, total * sizeof(LaneF32)), "cuMemAlloc dout");
    check_cu(cuMemcpyHtoD(dx, x.data(), x.size() * sizeof(uint32_t)), "HtoD x");
    check_cu(cuMemcpyHtoD(dout, got.data(), total * sizeof(LaneF32)), "HtoD sentinel");

    CUfunction fn = load_kernel(mod, "runelle_softmax_f32");
    void* args[] = { &rows, &cols, &dx, &dout };
    check_cu(cuLaunchKernel(fn, 1, 1, 1, 32, 1, 1, 0, nullptr, args, nullptr), "launch softmax_f32");
    check_cu(cuCtxSynchronize(), "sync softmax_f32");
    check_cu(cuMemcpyDtoH(got.data(), dout, total * sizeof(LaneF32)), "DtoH out");

    cuMemFree(dx); cuMemFree(dout);
    verify_lanes_f32("runelle_softmax_f32", got, exp);
}

static void run_q8_matvec_f32(CUmodule mod) {
    uint32_t rows = 4, cols = 4;
    std::vector<int8_t> w = {
        1, -2, 3, -4,
        -128, 0, 127, 1,
        5, 5, 5, 5,
        2, -2, 2, -2
    };
    std::vector<uint32_t> scales = { f32_to_bits(0.5f), f32_to_bits(0.25f), 0x7fc00002u, 0x7f7fffffu };
    std::vector<uint32_t> x = { f32_to_bits(2.0f), f32_to_bits(-3.0f), f32_to_bits(1.5f), 0x80000000u };
    std::vector<LaneF32> exp(rows), got(rows);
    oracle_q8_matvec_f32(rows, cols, w.data(), scales.data(), x.data(), exp.data());
    fill_sentinel_f32(got);

    CUdeviceptr dw = 0, ds = 0, dx = 0, dout = 0;
    check_cu(cuMemAlloc(&dw, w.size() * sizeof(int8_t)), "cuMemAlloc dw");
    check_cu(cuMemAlloc(&ds, scales.size() * sizeof(uint32_t)), "cuMemAlloc ds");
    check_cu(cuMemAlloc(&dx, x.size() * sizeof(uint32_t)), "cuMemAlloc dx");
    check_cu(cuMemAlloc(&dout, rows * sizeof(LaneF32)), "cuMemAlloc dout");
    check_cu(cuMemcpyHtoD(dw, w.data(), w.size() * sizeof(int8_t)), "HtoD w");
    check_cu(cuMemcpyHtoD(ds, scales.data(), scales.size() * sizeof(uint32_t)), "HtoD scales");
    check_cu(cuMemcpyHtoD(dx, x.data(), x.size() * sizeof(uint32_t)), "HtoD x");
    check_cu(cuMemcpyHtoD(dout, got.data(), rows * sizeof(LaneF32)), "HtoD sentinel");

    CUfunction fn = load_kernel(mod, "runelle_q8_matvec_f32");
    void* args[] = { &rows, &cols, &dw, &ds, &dx, &dout };
    check_cu(cuLaunchKernel(fn, 1, 1, 1, 32, 1, 1, 0, nullptr, args, nullptr), "launch q8_matvec_f32");
    check_cu(cuCtxSynchronize(), "sync q8_matvec_f32");
    check_cu(cuMemcpyDtoH(got.data(), dout, rows * sizeof(LaneF32)), "DtoH out");

    cuMemFree(dw); cuMemFree(ds); cuMemFree(dx); cuMemFree(dout);
    verify_lanes_f32("runelle_q8_matvec_f32", got, exp);
}

static void run_aq4_matvec_f32(CUmodule mod) {
    uint32_t rows = 4, cols = 5; // odd cols exercises trailing half-byte nibble cleanly
    std::vector<uint8_t> w = {
        0x97u, 0xF1u, 0x03u, // [7, -7, 1, -1, 3]
        0x08u, 0x87u, 0x0Au, // [-8, 0, 7, -8, -6]
        0x55u, 0x55u, 0x05u, // scale NaN
        0x22u, 0x22u, 0x02u  // scale FLT_MAX overflow
    };
    std::vector<uint32_t> scales = { f32_to_bits(0.5f), f32_to_bits(0.25f), 0x7fc00002u, 0x7f7fffffu };
    std::vector<uint32_t> x = { f32_to_bits(2.0f), f32_to_bits(-3.0f), f32_to_bits(1.5f), 0x80000000u, f32_to_bits(1.0f) };
    std::vector<LaneF32> exp(rows), got(rows);
    oracle_aq4_matvec_f32(rows, cols, w.data(), scales.data(), x.data(), exp.data());
    fill_sentinel_f32(got);

    CUdeviceptr dw = 0, ds = 0, dx = 0, dout = 0;
    check_cu(cuMemAlloc(&dw, w.size() * sizeof(uint8_t)), "cuMemAlloc dw");
    check_cu(cuMemAlloc(&ds, scales.size() * sizeof(uint32_t)), "cuMemAlloc ds");
    check_cu(cuMemAlloc(&dx, x.size() * sizeof(uint32_t)), "cuMemAlloc dx");
    check_cu(cuMemAlloc(&dout, rows * sizeof(LaneF32)), "cuMemAlloc dout");
    check_cu(cuMemcpyHtoD(dw, w.data(), w.size() * sizeof(uint8_t)), "HtoD w");
    check_cu(cuMemcpyHtoD(ds, scales.data(), scales.size() * sizeof(uint32_t)), "HtoD scales");
    check_cu(cuMemcpyHtoD(dx, x.data(), x.size() * sizeof(uint32_t)), "HtoD x");
    check_cu(cuMemcpyHtoD(dout, got.data(), rows * sizeof(LaneF32)), "HtoD sentinel");

    CUfunction fn = load_kernel(mod, "runelle_aq4_matvec_f32");
    void* args[] = { &rows, &cols, &dw, &ds, &dx, &dout };
    check_cu(cuLaunchKernel(fn, 1, 1, 1, 32, 1, 1, 0, nullptr, args, nullptr), "launch aq4_matvec_f32");
    check_cu(cuCtxSynchronize(), "sync aq4_matvec_f32");
    check_cu(cuMemcpyDtoH(got.data(), dout, rows * sizeof(LaneF32)), "DtoH out");

    cuMemFree(dw); cuMemFree(ds); cuMemFree(dx); cuMemFree(dout);
    verify_lanes_f32("runelle_aq4_matvec_f32", got, exp);
}

static void run_fwht256_f32(CUmodule mod) {
    uint32_t rows = 2;
    uint32_t total = rows * 256u;
    std::vector<uint32_t> x(total, F32_POS_ZERO);
    x[0] = f32_to_bits(1.0f);
    x[1] = f32_to_bits(-2.0f);
    x[3] = 0x80000000u;
    x[17] = f32_to_bits(3.5f);
    x[255] = f32_to_bits(0.5f);
    x[256u + 42u] = 0x7fc00003u; // NaN fault at col=42 in row 1
    std::vector<LaneF32> exp(total), got(total);
    oracle_fwht256_f32(rows, x.data(), exp.data());
    fill_sentinel_f32(got);

    CUdeviceptr dx = 0, dout = 0;
    check_cu(cuMemAlloc(&dx, x.size() * sizeof(uint32_t)), "cuMemAlloc dx");
    check_cu(cuMemAlloc(&dout, total * sizeof(LaneF32)), "cuMemAlloc dout");
    check_cu(cuMemcpyHtoD(dx, x.data(), x.size() * sizeof(uint32_t)), "HtoD x");
    check_cu(cuMemcpyHtoD(dout, got.data(), total * sizeof(LaneF32)), "HtoD sentinel");

    CUfunction fn = load_kernel(mod, "runelle_fwht256_f32");
    void* args[] = { &rows, &dx, &dout };
    check_cu(cuLaunchKernel(fn, rows, 1, 1, 256, 1, 1, 0, nullptr, args, nullptr), "launch fwht256_f32");
    check_cu(cuCtxSynchronize(), "sync fwht256_f32");
    check_cu(cuMemcpyDtoH(got.data(), dout, total * sizeof(LaneF32)), "DtoH out");

    cuMemFree(dx); cuMemFree(dout);
    verify_lanes_f32("runelle_fwht256_f32", got, exp);
}

static void launch_user_affine_div(
    CUfunction fn,
    const char* label,
    uint32_t count,
    uint32_t fuel,
    const std::vector<int32_t>& a,
    int32_t n,
    int32_t denom,
    int32_t scale
) {
    std::vector<LaneI32> exp(count), got(count);
    oracle_user_affine_div(count, a.data(), n, denom, scale, exp.data());
    fill_sentinel_i32(got);

    CUdeviceptr da = 0, dout = 0;
    check_cu(cuMemAlloc(&da, a.size() * sizeof(int32_t)), "cuMemAlloc da");
    check_cu(cuMemAlloc(&dout, count * sizeof(LaneI32)), "cuMemAlloc dout");
    check_cu(cuMemcpyHtoD(da, a.data(), a.size() * sizeof(int32_t)), "HtoD a");
    check_cu(cuMemcpyHtoD(dout, got.data(), count * sizeof(LaneI32)), "HtoD sentinel");

    void* args[] = { &count, &fuel, &da, &n, &denom, &scale, &dout };
    check_cu(cuLaunchKernel(fn, 1, 1, 1, 32, 1, 1, 0, nullptr, args, nullptr), label);
    check_cu(cuCtxSynchronize(), label);
    check_cu(cuMemcpyDtoH(got.data(), dout, count * sizeof(LaneI32)), "DtoH out");
    cuMemFree(da); cuMemFree(dout);
    verify_lanes_i32(label, got, exp);
}

static void launch_user_loop_sum(
    CUfunction fn,
    const char* label,
    uint32_t count,
    uint32_t fuel,
    const std::vector<int32_t>& data,
    int32_t n,
    int32_t limit
) {
    std::vector<LaneI32> exp(count), got(count);
    oracle_user_loop_sum(count, fuel, data.data(), n, limit, exp.data());
    fill_sentinel_i32(got);

    CUdeviceptr dd = 0, dout = 0;
    check_cu(cuMemAlloc(&dd, data.size() * sizeof(int32_t)), "cuMemAlloc dd");
    check_cu(cuMemAlloc(&dout, count * sizeof(LaneI32)), "cuMemAlloc dout");
    check_cu(cuMemcpyHtoD(dd, data.data(), data.size() * sizeof(int32_t)), "HtoD data");
    check_cu(cuMemcpyHtoD(dout, got.data(), count * sizeof(LaneI32)), "HtoD sentinel");

    void* args[] = { &count, &fuel, &dd, &n, &limit, &dout };
    check_cu(cuLaunchKernel(fn, 1, 1, 1, 32, 1, 1, 0, nullptr, args, nullptr), label);
    check_cu(cuCtxSynchronize(), label);
    check_cu(cuMemcpyDtoH(got.data(), dout, count * sizeof(LaneI32)), "DtoH out");
    cuMemFree(dd); cuMemFree(dout);
    verify_lanes_i32(label, got, exp);
}

static void run_user_gpu_kernels(CUmodule mod) {
    CUfunction fn_aff = load_kernel(mod, "runelle_user_affine_div");
    std::vector<int32_t> a = { 4, 5, -6, 7 };
    launch_user_affine_div(fn_aff, "runelle_user_affine_div[ok+oob]", 5, 16, a, 4, 3, 2);
    launch_user_affine_div(fn_aff, "runelle_user_affine_div[div0]", 2, 16, a, 4, 0, 1);
    launch_user_affine_div(fn_aff, "runelle_user_affine_div[geis]", 2, 16, a, 4, 1, 0);
    std::vector<int32_t> a_ov = { INT32_MAX, INT32_MIN };
    launch_user_affine_div(fn_aff, "runelle_user_affine_div[overflow]", 1, 16, a_ov, 2, 1, 2);
    std::vector<int32_t> a_min = { INT32_MIN };
    launch_user_affine_div(fn_aff, "runelle_user_affine_div[intmin_div_neg1]", 1, 16, a_min, 1, -1, 1);

    CUfunction fn_loop = load_kernel(mod, "runelle_user_loop_sum");
    std::vector<int32_t> ldata = { 3, 0, 4, 5 };
    launch_user_loop_sum(fn_loop, "runelle_user_loop_sum[ok]", 4, 16, ldata, 4, 6);
    launch_user_loop_sum(fn_loop, "runelle_user_loop_sum[fuel]", 2, 2, ldata, 4, 4);
    launch_user_loop_sum(fn_loop, "runelle_user_loop_sum[geis]", 2, 16, ldata, 4, -1);
    std::vector<int32_t> lov = { INT32_MAX, 1 };
    launch_user_loop_sum(fn_loop, "runelle_user_loop_sum[overflow]", 1, 16, lov, 2, 2);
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
    run_add_i32_vec4(mod);
    run_matmul_f32_tiled(mod);
    run_rmsnorm_f32(mod);
    run_softmax_f32(mod);
    run_q8_matvec_f32(mod);
    run_aq4_matvec_f32(mod);
    run_fwht256_f32(mod);
    run_user_gpu_kernels(mod);

    check_cu(cuModuleUnload(mod), "cuModuleUnload");
    check_cu(cuDevicePrimaryCtxRelease(dev), "cuDevicePrimaryCtxRelease");

    std::printf("Pure-Runelle PTX GPU check passed (14 kernels, %d lane checks) on %s\n", g_checks, dev_name);
    return 0;
}
#endif
