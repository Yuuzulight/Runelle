// Unified Runelle checked arithmetic CPU oracle & CUDA device kernels.
// Header-only C++17 / CUDA 12.8+ (sm_120 Blackwell compatible).
//
// Strict contracts:
// - i32: no signed wraparound; CPU oracle uses pre-op subtraction/division checks,
//   device kernels use widened int64_t with explicit [INT32_MIN, INT32_MAX] checks.
// - f32: IEEE 754 binary32 reject policy matching tools/float32-dot & runelle/types:
//   NaN (any sign/payload) -> STATUS_FLOAT_NAN, +/-Inf -> STATUS_FLOAT_INF,
//   -0.0 -> +0.0 (canonical zero), subnormals preserved (NO flush-to-zero),
//   separate non-fused RN multiply and add (__fmul_rn / __fadd_rn on device,
//   -ffp-contract=off on host).
// - All kernels write explicit status + fault_index to per-lane output structs so
//   missing writes (STATUS_UNWRITTEN == 0) cannot masquerade as a valid zero.
#ifndef RUNELLE_CUDA_KIT_ORACLE_H
#define RUNELLE_CUDA_KIT_ORACLE_H

#include <cstdint>
#include <cstring>
#include <limits>

#ifndef RUNELLE_HOST_TEST
#include <cuda_runtime.h>
#define RK_HOST_DEVICE __host__ __device__
#define RK_DEVICE __device__
#else
#define RK_HOST_DEVICE
#define RK_DEVICE
#endif

namespace runelle_cuda_kit {

constexpr int32_t DEFAULT_MAX_RANK = 4;
[[maybe_unused]] constexpr int32_t DEFAULT_MAX_ELEMENTS = 4096;
[[maybe_unused]] constexpr int64_t DEFAULT_MAX_FUEL = 1000000;
constexpr int32_t DEFAULT_THREADS = 128;
constexpr int32_t MATMUL_TILE = 16;

constexpr uint32_t F32_POS_ZERO = 0x00000000u;
constexpr uint32_t F32_NEG_ZERO = 0x80000000u;
constexpr uint32_t F32_EXP_MASK = 0x7f800000u;
constexpr uint32_t F32_FRAC_MASK = 0x007fffffu;

[[maybe_unused]] constexpr int32_t SENTINEL_I32 = 0x5a5a5a5a;
[[maybe_unused]] constexpr uint32_t SENTINEL_F32 = 0xdeadbeefu;

enum Status : int32_t {
    STATUS_UNWRITTEN = 0,
    STATUS_OK = 1,
    STATUS_OVERFLOW = 2,
    STATUS_FLOAT_NAN = 3,
    STATUS_FLOAT_INF = 4,
    STATUS_SHAPE_MISMATCH = 5,
    STATUS_DIMENSION_ERROR = 6,
    STATUS_RANK_LIMIT = 7,
    STATUS_ELEMENT_LIMIT = 8,
    STATUS_FUEL_EXHAUSTED = 9,
};

inline const char* status_name(int32_t s) {
    switch (s) {
        case STATUS_UNWRITTEN: return "Unwritten";
        case STATUS_OK: return "Ok";
        case STATUS_OVERFLOW: return "Overflow";
        case STATUS_FLOAT_NAN: return "FloatNaN";
        case STATUS_FLOAT_INF: return "FloatInfinity";
        case STATUS_SHAPE_MISMATCH: return "ShapeMismatch";
        case STATUS_DIMENSION_ERROR: return "DimensionError";
        case STATUS_RANK_LIMIT: return "RankLimit";
        case STATUS_ELEMENT_LIMIT: return "ElementLimit";
        case STATUS_FUEL_EXHAUSTED: return "FuelExhausted";
        default: return "UnknownStatus";
    }
}

struct LaneI32 {
    int32_t value;
    int32_t status;
    int32_t fault_index;
    int32_t pad;
};
static_assert(sizeof(LaneI32) == 16, "LaneI32 must be 16 bytes");

struct LaneF32 {
    uint32_t bits;
    int32_t status;
    int32_t fault_index;
    int32_t pad;
};
static_assert(sizeof(LaneF32) == 16, "LaneF32 must be 16 bytes");

struct MatmulShape {
    int32_t batches;
    int32_t m;
    int32_t k;
    int32_t n;
};

// ---------------------------------------------------------------------------
// Strict checked i32 primitives (two independent implementations)
// ---------------------------------------------------------------------------

// Independent oracle: pure pre-op subtraction/division checks, zero widening.
RK_HOST_DEVICE inline int32_t checked_add_i32_sub(int32_t a, int32_t b, int32_t* out) {
    if ((b > 0 && a > INT32_MAX - b) || (b < 0 && a < INT32_MIN - b)) {
        return STATUS_OVERFLOW;
    }
    *out = a + b;
    return STATUS_OK;
}

RK_HOST_DEVICE inline int32_t checked_mul_i32_sub(int32_t a, int32_t b, int32_t* out) {
    if (a == 0 || b == 0) {
        *out = 0;
        return STATUS_OK;
    }
    if ((a == -1 && b == INT32_MIN) || (b == -1 && a == INT32_MIN)) {
        return STATUS_OVERFLOW;
    }
    if (a > 0) {
        if (b > 0) {
            if (a > INT32_MAX / b) return STATUS_OVERFLOW;
        } else {
            if (b < INT32_MIN / a) return STATUS_OVERFLOW;
        }
    } else {
        if (b > 0) {
            if (a < INT32_MIN / b) return STATUS_OVERFLOW;
        } else {
            if (a < INT32_MAX / b) return STATUS_OVERFLOW;
        }
    }
    *out = a * b;
    return STATUS_OK;
}

// Kernel-side widened i32 checks (range-checked before narrowing back to int32_t).
RK_HOST_DEVICE inline int32_t checked_add_i32_wide(int32_t a, int32_t b, int32_t* out) {
    const int64_t sum = static_cast<int64_t>(a) + static_cast<int64_t>(b);
    if (sum < INT32_MIN || sum > INT32_MAX) return STATUS_OVERFLOW;
    *out = static_cast<int32_t>(sum);
    return STATUS_OK;
}

RK_HOST_DEVICE inline int32_t checked_mul_i32_wide(int32_t a, int32_t b, int32_t* out) {
    const int64_t prod = static_cast<int64_t>(a) * static_cast<int64_t>(b);
    if (prod < INT32_MIN || prod > INT32_MAX) return STATUS_OVERFLOW;
    *out = static_cast<int32_t>(prod);
    return STATUS_OK;
}

// ---------------------------------------------------------------------------
// Strict IEEE 754 binary32 checked primitives (non-fused, no FTZ, +0.0 canon)
// ---------------------------------------------------------------------------

RK_HOST_DEVICE inline float bits_to_f32(uint32_t bits) {
#if defined(__CUDA_ARCH__)
    return __uint_as_float(bits);
#else
    float v = 0.0f;
    std::memcpy(&v, &bits, sizeof(v));
    return v;
#endif
}

RK_HOST_DEVICE inline uint32_t f32_to_bits(float v) {
#if defined(__CUDA_ARCH__)
    return __float_as_uint(v);
#else
    uint32_t bits = 0u;
    std::memcpy(&bits, &v, sizeof(bits));
    return bits;
#endif
}

RK_HOST_DEVICE inline int32_t check_canon_f32_bits(uint32_t bits, uint32_t* out_bits) {
    const uint32_t exp = bits & F32_EXP_MASK;
    const uint32_t frac = bits & F32_FRAC_MASK;
    if (exp == F32_EXP_MASK) {
        return frac != 0u ? STATUS_FLOAT_NAN : STATUS_FLOAT_INF;
    }
    *out_bits = (bits == F32_NEG_ZERO) ? F32_POS_ZERO : bits;
    return STATUS_OK;
}

// Non-fused IEEE 754 binary32 round-to-nearest-even multiply and add.
RK_HOST_DEVICE inline float f32_mul_rn_nofma(float a, float b) {
#if defined(__CUDA_ARCH__)
    return __fmul_rn(a, b);
#else
    // Compiled with -ffp-contract=off; volatile prevents contraction/hoisting.
    volatile float r = a * b;
    return r;
#endif
}

RK_HOST_DEVICE inline float f32_add_rn_nofma(float a, float b) {
#if defined(__CUDA_ARCH__)
    return __fadd_rn(a, b);
#else
    volatile float r = a + b;
    return r;
#endif
}

RK_HOST_DEVICE inline int32_t checked_mul_f32_bits(uint32_t a_raw, uint32_t b_raw, uint32_t* out_bits) {
    uint32_t a = 0u, b = 0u;
    int32_t st = check_canon_f32_bits(a_raw, &a);
    if (st != STATUS_OK) return st;
    st = check_canon_f32_bits(b_raw, &b);
    if (st != STATUS_OK) return st;
    const uint32_t prod = f32_to_bits(f32_mul_rn_nofma(bits_to_f32(a), bits_to_f32(b)));
    return check_canon_f32_bits(prod, out_bits);
}

RK_HOST_DEVICE inline int32_t checked_add_f32_bits(uint32_t a_raw, uint32_t b_raw, uint32_t* out_bits) {
    uint32_t a = 0u, b = 0u;
    int32_t st = check_canon_f32_bits(a_raw, &a);
    if (st != STATUS_OK) return st;
    st = check_canon_f32_bits(b_raw, &b);
    if (st != STATUS_OK) return st;
    const uint32_t sum = f32_to_bits(f32_add_rn_nofma(bits_to_f32(a), bits_to_f32(b)));
    return check_canon_f32_bits(sum, out_bits);
}

RK_HOST_DEVICE inline int32_t checked_mul_finite_f32_bits(uint32_t a, uint32_t b, uint32_t* out_bits) {
    const uint32_t prod = f32_to_bits(f32_mul_rn_nofma(bits_to_f32(a), bits_to_f32(b)));
    return check_canon_f32_bits(prod, out_bits);
}

RK_HOST_DEVICE inline int32_t checked_add_finite_f32_bits(uint32_t a, uint32_t b, uint32_t* out_bits) {
    const uint32_t sum = f32_to_bits(f32_add_rn_nofma(bits_to_f32(a), bits_to_f32(b)));
    return check_canon_f32_bits(sum, out_bits);
}

// ---------------------------------------------------------------------------
// Shape validation helpers (matching runtime/tensor strict non-broadcast rules)
// ---------------------------------------------------------------------------

inline int32_t validate_tensor_shape(
    int32_t rank,
    const int32_t* dims,
    int32_t max_elements,
    int32_t* out_size
) {
    if (rank < 0 || rank > DEFAULT_MAX_RANK) return STATUS_RANK_LIMIT;
    if (max_elements < 1) return STATUS_ELEMENT_LIMIT;
    int32_t size = 1;
    for (int32_t i = 0; i < rank; ++i) {
        if (dims[i] < 1) return STATUS_DIMENSION_ERROR;
        if (size > max_elements / dims[i]) return STATUS_ELEMENT_LIMIT;
        size *= dims[i];
    }
    *out_size = size;
    return STATUS_OK;
}

inline int32_t validate_matmul_shapes(
    int32_t rank_a,
    const int32_t* dims_a,
    int32_t rank_b,
    const int32_t* dims_b,
    int32_t max_elements,
    int64_t max_fuel,
    MatmulShape* out_shape
) {
    if (rank_a < 2 || rank_a > DEFAULT_MAX_RANK || rank_b < 2 || rank_b > DEFAULT_MAX_RANK) {
        return rank_a > DEFAULT_MAX_RANK || rank_b > DEFAULT_MAX_RANK
            ? STATUS_RANK_LIMIT
            : STATUS_SHAPE_MISMATCH;
    }
    for (int32_t i = 0; i < rank_a; ++i) {
        if (dims_a[i] < 1) return STATUS_DIMENSION_ERROR;
    }
    for (int32_t i = 0; i < rank_b; ++i) {
        if (dims_b[i] < 1) return STATUS_DIMENSION_ERROR;
    }
    if (rank_a != rank_b) return STATUS_SHAPE_MISMATCH;
    int32_t batches = 1;
    for (int32_t i = 0; i < rank_a - 2; ++i) {
        // Strict matching batch dims (no silent broadcasting, matching runtime/tensor).
        if (dims_a[i] != dims_b[i]) return STATUS_SHAPE_MISMATCH;
        if (batches > INT32_MAX / dims_a[i]) return STATUS_ELEMENT_LIMIT;
        batches *= dims_a[i];
    }
    const int32_t m = dims_a[rank_a - 2];
    const int32_t k1 = dims_a[rank_a - 1];
    const int32_t k2 = dims_b[rank_b - 2];
    const int32_t n = dims_b[rank_b - 1];
    if (k1 != k2) return STATUS_SHAPE_MISMATCH;
    if (max_elements < 1) return STATUS_ELEMENT_LIMIT;
    if (batches > max_elements / m) return STATUS_ELEMENT_LIMIT;
    const int32_t bm = batches * m;
    if (bm > max_elements / n) return STATUS_ELEMENT_LIMIT;
    const int64_t ops = static_cast<int64_t>(bm) * static_cast<int64_t>(n) * static_cast<int64_t>(k1);
    if (max_fuel > 0 && ops > max_fuel) return STATUS_FUEL_EXHAUSTED;
    out_shape->batches = batches;
    out_shape->m = m;
    out_shape->k = k1;
    out_shape->n = n;
    return STATUS_OK;
}

// ---------------------------------------------------------------------------
// Kernel 1: Checked i32 elementwise add
// ---------------------------------------------------------------------------

RK_HOST_DEVICE inline void add_i32_at(
    uint32_t idx,
    uint32_t count,
    const int32_t* a,
    const int32_t* b,
    LaneI32* out
) {
    if (idx >= count) return;
    int32_t v = 0;
    const int32_t st = checked_add_i32_wide(a[idx], b[idx], &v);
    out[idx].value = (st == STATUS_OK) ? v : 0;
    out[idx].status = st;
    out[idx].fault_index = (st == STATUS_OK) ? -1 : static_cast<int32_t>(idx);
    out[idx].pad = 0;
}

inline void oracle_add_i32(
    uint32_t count,
    const int32_t* a,
    const int32_t* b,
    LaneI32* out
) {
    for (uint32_t i = 0; i < count; ++i) {
        int32_t v = 0;
        const int32_t st = checked_add_i32_sub(a[i], b[i], &v);
        out[i] = { (st == STATUS_OK) ? v : 0, st, (st == STATUS_OK) ? -1 : static_cast<int32_t>(i), 0 };
    }
}

// ---------------------------------------------------------------------------
// Kernel 1b: Checked i32 vectorized add (128-bit int4 loads, scalar tail,
// unaligned fallback; zero wraparound across all 4 lanes)
// ---------------------------------------------------------------------------

struct alignas(16) Vec4I32 {
    int32_t x;
    int32_t y;
    int32_t z;
    int32_t w;
};
static_assert(sizeof(Vec4I32) == 16, "Vec4I32 must be 16 bytes");

RK_HOST_DEVICE inline void store_checked_lane_i32(
    uint32_t idx,
    int32_t a_val,
    int32_t b_val,
    LaneI32* out
) {
    int32_t v = 0;
    const int32_t st = checked_add_i32_wide(a_val, b_val, &v);
    const int32_t val = (st == STATUS_OK) ? v : 0;
    const int32_t fi = (st == STATUS_OK) ? -1 : static_cast<int32_t>(idx);
#if defined(__CUDA_ARCH__)
    if ((reinterpret_cast<uintptr_t>(out) & 15u) == 0u) {
        reinterpret_cast<int4*>(out)[idx] = make_int4(val, st, fi, 0);
        return;
    }
#endif
    out[idx].value = val;
    out[idx].status = st;
    out[idx].fault_index = fi;
    out[idx].pad = 0;
}

RK_HOST_DEVICE inline void add_i32_vec4_at(
    uint32_t vec_idx,
    uint32_t count,
    const int32_t* a,
    const int32_t* b,
    LaneI32* out
) {
    const uint64_t base64 = static_cast<uint64_t>(vec_idx) * 4ull;
    if (base64 >= static_cast<uint64_t>(count)) return;
    const uint32_t base = static_cast<uint32_t>(base64);
    const bool aligned16 =
        ((reinterpret_cast<uintptr_t>(a) & 15u) == 0u) &&
        ((reinterpret_cast<uintptr_t>(b) & 15u) == 0u);
    if (base64 + 4ull <= static_cast<uint64_t>(count) && aligned16) {
#if defined(__CUDA_ARCH__)
        const int4 va = reinterpret_cast<const int4*>(a)[vec_idx];
        const int4 vb = reinterpret_cast<const int4*>(b)[vec_idx];
        store_checked_lane_i32(base + 0u, va.x, vb.x, out);
        store_checked_lane_i32(base + 1u, va.y, vb.y, out);
        store_checked_lane_i32(base + 2u, va.z, vb.z, out);
        store_checked_lane_i32(base + 3u, va.w, vb.w, out);
#else
        Vec4I32 va{};
        Vec4I32 vb{};
        std::memcpy(&va, a + base, sizeof(va));
        std::memcpy(&vb, b + base, sizeof(vb));
        store_checked_lane_i32(base + 0u, va.x, vb.x, out);
        store_checked_lane_i32(base + 1u, va.y, vb.y, out);
        store_checked_lane_i32(base + 2u, va.z, vb.z, out);
        store_checked_lane_i32(base + 3u, va.w, vb.w, out);
#endif
        return;
    }
    // Scalar fallback for unaligned pointers and non-multiple-of-4 tails.
    for (uint32_t j = 0; j < 4u && (base64 + static_cast<uint64_t>(j)) < static_cast<uint64_t>(count); ++j) {
        add_i32_at(base + j, count, a, b, out);
    }
}

inline void oracle_add_i32_vec4(
    uint32_t count,
    const int32_t* a,
    const int32_t* b,
    LaneI32* out
) {
    const uint32_t vec_count = (count + 3u) / 4u;
    for (uint32_t vi = 0; vi < vec_count; ++vi) {
        const uint32_t base = vi * 4u;
        for (uint32_t j = 0; j < 4u && (base + j) < count; ++j) {
            const uint32_t idx = base + j;
            int32_t v = 0;
            const int32_t st = checked_add_i32_sub(a[idx], b[idx], &v);
            out[idx] = { (st == STATUS_OK) ? v : 0, st, (st == STATUS_OK) ? -1 : static_cast<int32_t>(idx), 0 };
        }
    }
}

// ---------------------------------------------------------------------------
// Kernel 2: Checked i32 row sum (strict left-to-right prefix overflow check)
// ---------------------------------------------------------------------------

RK_HOST_DEVICE inline void row_sum_i32_at(
    uint32_t row,
    uint32_t rows,
    uint32_t cols,
    const int32_t* data,
    LaneI32* out
) {
    if (row >= rows) return;
    int32_t acc = 0;
    const uint64_t base = static_cast<uint64_t>(row) * static_cast<uint64_t>(cols);
    for (uint32_t col = 0; col < cols; ++col) {
        int32_t next = 0;
        const int32_t st = checked_add_i32_wide(acc, data[base + col], &next);
        if (st != STATUS_OK) {
            out[row] = { 0, st, static_cast<int32_t>(col), 0 };
            return;
        }
        acc = next;
    }
    out[row] = { acc, STATUS_OK, -1, 0 };
}

inline void oracle_row_sum_i32(
    uint32_t rows,
    uint32_t cols,
    const int32_t* data,
    LaneI32* out
) {
    for (uint32_t r = 0; r < rows; ++r) {
        int32_t acc = 0;
        int32_t st = STATUS_OK;
        int32_t fault_col = -1;
        const uint64_t base = static_cast<uint64_t>(r) * static_cast<uint64_t>(cols);
        for (uint32_t c = 0; c < cols; ++c) {
            int32_t next = 0;
            st = checked_add_i32_sub(acc, data[base + c], &next);
            if (st != STATUS_OK) {
                fault_col = static_cast<int32_t>(c);
                break;
            }
            acc = next;
        }
        out[r] = { (st == STATUS_OK) ? acc : 0, st, fault_col, 0 };
    }
}

// ---------------------------------------------------------------------------
// Kernel 3: Checked f32 ordered non-fused dot product
// NOTE: Parallel tree reduction or FMA violates tools/float32-dot contract
// (both exact bit rounding and immediate intermediate overflow precedence).
// One guarded thread executes each dot product sequentially in exact order.
// ---------------------------------------------------------------------------

RK_HOST_DEVICE inline void dot_f32_batch_at(
    uint32_t dot_idx,
    uint32_t num_dots,
    uint32_t len,
    const uint32_t* a_bits,
    const uint32_t* b_bits,
    LaneF32* out
) {
    if (dot_idx >= num_dots) return;
    const uint64_t base = static_cast<uint64_t>(dot_idx) * static_cast<uint64_t>(len);
    // Validate all inputs first (row order, left before right), matching tools/float32-dot.
    for (uint32_t i = 0; i < len; ++i) {
        uint32_t tmp = 0u;
        int32_t st = check_canon_f32_bits(a_bits[base + i], &tmp);
        if (st != STATUS_OK) {
            out[dot_idx] = { 0u, st, static_cast<int32_t>(i + 1u), 0 };
            return;
        }
        st = check_canon_f32_bits(b_bits[base + i], &tmp);
        if (st != STATUS_OK) {
            out[dot_idx] = { 0u, st, static_cast<int32_t>(i + 1u), 0 };
            return;
        }
    }
    uint32_t acc = F32_POS_ZERO;
    for (uint32_t i = 0; i < len; ++i) {
        uint32_t prod = F32_POS_ZERO;
        int32_t st = checked_mul_f32_bits(a_bits[base + i], b_bits[base + i], &prod);
        if (st != STATUS_OK) {
            out[dot_idx] = { 0u, st, static_cast<int32_t>(i + 1u), 0 };
            return;
        }
        uint32_t next = F32_POS_ZERO;
        st = checked_add_f32_bits(acc, prod, &next);
        if (st != STATUS_OK) {
            out[dot_idx] = { 0u, st, static_cast<int32_t>(i + 1u), 0 };
            return;
        }
        acc = next;
    }
    out[dot_idx] = { acc, STATUS_OK, -1, 0 };
}

inline void oracle_dot_f32_batch(
    uint32_t num_dots,
    uint32_t len,
    const uint32_t* a_bits,
    const uint32_t* b_bits,
    LaneF32* out
) {
    for (uint32_t d = 0; d < num_dots; ++d) {
        dot_f32_batch_at(d, num_dots, len, a_bits, b_bits, out);
    }
}

// ---------------------------------------------------------------------------
// Kernel 4a: Checked i32 batched matmul (strict deterministic b-i-j-k order)
// ---------------------------------------------------------------------------

RK_HOST_DEVICE inline void matmul_i32_at(
    uint32_t idx,
    int32_t batches,
    int32_t m,
    int32_t k,
    int32_t n,
    const int32_t* a,
    const int32_t* b,
    LaneI32* out
) {
    const uint64_t total = static_cast<uint64_t>(batches) * static_cast<uint64_t>(m) * static_cast<uint64_t>(n);
    if (static_cast<uint64_t>(idx) >= total) return;
    const uint32_t mn = static_cast<uint32_t>(m) * static_cast<uint32_t>(n);
    const uint32_t batch = idx / mn;
    const uint32_t rem = idx % mn;
    const uint32_t row = rem / static_cast<uint32_t>(n);
    const uint32_t col = rem % static_cast<uint32_t>(n);
    const uint64_t a_batch = static_cast<uint64_t>(batch) * static_cast<uint64_t>(m) * static_cast<uint64_t>(k);
    const uint64_t b_batch = static_cast<uint64_t>(batch) * static_cast<uint64_t>(k) * static_cast<uint64_t>(n);

    int32_t acc = 0;
    for (int32_t p = 0; p < k; ++p) {
        const int32_t lhs = a[a_batch + static_cast<uint64_t>(row) * static_cast<uint64_t>(k) + p];
        const int32_t rhs = b[b_batch + static_cast<uint64_t>(p) * static_cast<uint64_t>(n) + col];
        int32_t prod = 0;
        int32_t st = checked_mul_i32_wide(lhs, rhs, &prod);
        if (st != STATUS_OK) {
            out[idx] = { 0, st, p, 0 };
            return;
        }
        int32_t next = 0;
        st = checked_add_i32_wide(acc, prod, &next);
        if (st != STATUS_OK) {
            out[idx] = { 0, st, p, 0 };
            return;
        }
        acc = next;
    }
    out[idx] = { acc, STATUS_OK, -1, 0 };
}

inline void oracle_matmul_i32(
    const MatmulShape& s,
    const int32_t* a,
    const int32_t* b,
    LaneI32* out
) {
    uint32_t out_idx = 0;
    for (int32_t batch = 0; batch < s.batches; ++batch) {
        const uint64_t a_batch = static_cast<uint64_t>(batch) * s.m * s.k;
        const uint64_t b_batch = static_cast<uint64_t>(batch) * s.k * s.n;
        for (int32_t i = 0; i < s.m; ++i) {
            for (int32_t j = 0; j < s.n; ++j) {
                int32_t acc = 0;
                int32_t st = STATUS_OK;
                int32_t fault_k = -1;
                for (int32_t p = 0; p < s.k; ++p) {
                    int32_t prod = 0;
                    st = checked_mul_i32_sub(
                        a[a_batch + static_cast<uint64_t>(i) * s.k + p],
                        b[b_batch + static_cast<uint64_t>(p) * s.n + j],
                        &prod
                    );
                    if (st != STATUS_OK) {
                        fault_k = p;
                        break;
                    }
                    int32_t next = 0;
                    st = checked_add_i32_sub(acc, prod, &next);
                    if (st != STATUS_OK) {
                        fault_k = p;
                        break;
                    }
                    acc = next;
                }
                out[out_idx++] = { (st == STATUS_OK) ? acc : 0, st, fault_k, 0 };
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Kernel 4a-tiled: Checked i32 16x16 shared-memory tiled batched matmul
// Strict sequential k = 0..K-1 accumulation order with checked int64_t mul+add
// per k (bit-identical to matmul_i32, including canceling-intermediate traps).
// ---------------------------------------------------------------------------

inline void matmul_i32_tiled_block_host(
    int32_t bx,
    int32_t by,
    int32_t batch,
    int32_t batches,
    int32_t m,
    int32_t k,
    int32_t n,
    const int32_t* a,
    const int32_t* b,
    LaneI32* out
) {
    int32_t As[MATMUL_TILE][MATMUL_TILE];
    int32_t Bs[MATMUL_TILE][MATMUL_TILE];
    int32_t acc[MATMUL_TILE][MATMUL_TILE];
    int32_t status[MATMUL_TILE][MATMUL_TILE];
    int32_t fault_k[MATMUL_TILE][MATMUL_TILE];

    for (int32_t ty = 0; ty < MATMUL_TILE; ++ty) {
        for (int32_t tx = 0; tx < MATMUL_TILE; ++tx) {
            acc[ty][tx] = 0;
            status[ty][tx] = STATUS_OK;
            fault_k[ty][tx] = -1;
        }
    }

    const int32_t num_tiles = (k + MATMUL_TILE - 1) / MATMUL_TILE;
    const uint64_t a_batch = static_cast<uint64_t>(batch) * static_cast<uint64_t>(m) * static_cast<uint64_t>(k);
    const uint64_t b_batch = static_cast<uint64_t>(batch) * static_cast<uint64_t>(k) * static_cast<uint64_t>(n);

    for (int32_t t = 0; t < num_tiles; ++t) {
        const int32_t k_base = t * MATMUL_TILE;
        // Stage 16x16 tiles identically to device __shared__ loads.
        for (int32_t ty = 0; ty < MATMUL_TILE; ++ty) {
            const int32_t row = by * MATMUL_TILE + ty;
            const int32_t b_row = k_base + ty;
            for (int32_t tx = 0; tx < MATMUL_TILE; ++tx) {
                const int32_t a_col = k_base + tx;
                const int32_t col = bx * MATMUL_TILE + tx;
                As[ty][tx] = (batch < batches && row < m && a_col < k)
                    ? a[a_batch + static_cast<uint64_t>(row) * static_cast<uint64_t>(k) + static_cast<uint64_t>(a_col)]
                    : 0;
                Bs[ty][tx] = (batch < batches && b_row < k && col < n)
                    ? b[b_batch + static_cast<uint64_t>(b_row) * static_cast<uint64_t>(n) + static_cast<uint64_t>(col)]
                    : 0;
            }
        }
        const int32_t rem_k = k - k_base;
        const int32_t tile_k = (rem_k < MATMUL_TILE) ? rem_k : MATMUL_TILE;
        for (int32_t ty = 0; ty < MATMUL_TILE; ++ty) {
            const int32_t row = by * MATMUL_TILE + ty;
            for (int32_t tx = 0; tx < MATMUL_TILE; ++tx) {
                const int32_t col = bx * MATMUL_TILE + tx;
                const bool active = (batch < batches) && (row < m) && (col < n);
                if (!active || status[ty][tx] != STATUS_OK) continue;
                int32_t cur = acc[ty][tx];
                for (int32_t p = 0; p < tile_k; ++p) {
                    const int32_t global_k = k_base + p;
                    int32_t prod = 0;
                    int32_t st = checked_mul_i32_wide(As[ty][p], Bs[p][tx], &prod);
                    if (st != STATUS_OK) {
                        status[ty][tx] = st;
                        fault_k[ty][tx] = global_k;
                        break;
                    }
                    int32_t next = 0;
                    st = checked_add_i32_wide(cur, prod, &next);
                    if (st != STATUS_OK) {
                        status[ty][tx] = st;
                        fault_k[ty][tx] = global_k;
                        break;
                    }
                    cur = next;
                }
                acc[ty][tx] = cur;
            }
        }
    }

    for (int32_t ty = 0; ty < MATMUL_TILE; ++ty) {
        const int32_t row = by * MATMUL_TILE + ty;
        for (int32_t tx = 0; tx < MATMUL_TILE; ++tx) {
            const int32_t col = bx * MATMUL_TILE + tx;
            if (batch < batches && row < m && col < n) {
                const uint64_t idx =
                    static_cast<uint64_t>(batch) * static_cast<uint64_t>(m) * static_cast<uint64_t>(n) +
                    static_cast<uint64_t>(row) * static_cast<uint64_t>(n) +
                    static_cast<uint64_t>(col);
                out[idx] = { (status[ty][tx] == STATUS_OK) ? acc[ty][tx] : 0, status[ty][tx], fault_k[ty][tx], 0 };
            }
        }
    }
}

inline void oracle_matmul_i32_tiled(
    const MatmulShape& s,
    const int32_t* a,
    const int32_t* b,
    LaneI32* out
) {
    const int32_t grid_x = (s.n + MATMUL_TILE - 1) / MATMUL_TILE;
    const int32_t grid_y = (s.m + MATMUL_TILE - 1) / MATMUL_TILE;
    for (int32_t batch = 0; batch < s.batches; ++batch) {
        const uint64_t a_batch = static_cast<uint64_t>(batch) * static_cast<uint64_t>(s.m) * static_cast<uint64_t>(s.k);
        const uint64_t b_batch = static_cast<uint64_t>(batch) * static_cast<uint64_t>(s.k) * static_cast<uint64_t>(s.n);
        for (int32_t by = 0; by < grid_y; ++by) {
            for (int32_t bx = 0; bx < grid_x; ++bx) {
                for (int32_t ty = 0; ty < MATMUL_TILE; ++ty) {
                    const int32_t row = by * MATMUL_TILE + ty;
                    if (row >= s.m) continue;
                    for (int32_t tx = 0; tx < MATMUL_TILE; ++tx) {
                        const int32_t col = bx * MATMUL_TILE + tx;
                        if (col >= s.n) continue;
                        int32_t acc = 0;
                        int32_t st = STATUS_OK;
                        int32_t fk = -1;
                        for (int32_t p = 0; p < s.k; ++p) {
                            int32_t prod = 0;
                            st = checked_mul_i32_sub(
                                a[a_batch + static_cast<uint64_t>(row) * static_cast<uint64_t>(s.k) + static_cast<uint64_t>(p)],
                                b[b_batch + static_cast<uint64_t>(p) * static_cast<uint64_t>(s.n) + static_cast<uint64_t>(col)],
                                &prod
                            );
                            if (st != STATUS_OK) {
                                fk = p;
                                break;
                            }
                            int32_t next = 0;
                            st = checked_add_i32_sub(acc, prod, &next);
                            if (st != STATUS_OK) {
                                fk = p;
                                break;
                            }
                            acc = next;
                        }
                        const uint64_t idx =
                            static_cast<uint64_t>(batch) * static_cast<uint64_t>(s.m) * static_cast<uint64_t>(s.n) +
                            static_cast<uint64_t>(row) * static_cast<uint64_t>(s.n) +
                            static_cast<uint64_t>(col);
                        out[idx] = { (st == STATUS_OK) ? acc : 0, st, fk, 0 };
                    }
                }
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Kernel 4b: Checked f32 batched matmul (ordered non-fused, +0.0 canon)
// ---------------------------------------------------------------------------

RK_HOST_DEVICE inline void matmul_f32_at(
    uint32_t idx,
    int32_t batches,
    int32_t m,
    int32_t k,
    int32_t n,
    const uint32_t* a_bits,
    const uint32_t* b_bits,
    LaneF32* out
) {
    const uint64_t total = static_cast<uint64_t>(batches) * static_cast<uint64_t>(m) * static_cast<uint64_t>(n);
    if (static_cast<uint64_t>(idx) >= total) return;
    const uint32_t mn = static_cast<uint32_t>(m) * static_cast<uint32_t>(n);
    const uint32_t batch = idx / mn;
    const uint32_t rem = idx % mn;
    const uint32_t row = rem / static_cast<uint32_t>(n);
    const uint32_t col = rem % static_cast<uint32_t>(n);
    const uint64_t a_batch = static_cast<uint64_t>(batch) * static_cast<uint64_t>(m) * static_cast<uint64_t>(k);
    const uint64_t b_batch = static_cast<uint64_t>(batch) * static_cast<uint64_t>(k) * static_cast<uint64_t>(n);

    // Validate all inputs in this dot slice first (matching tools/float32-dot precedence).
    for (int32_t p = 0; p < k; ++p) {
        uint32_t tmp = 0u;
        int32_t st = check_canon_f32_bits(a_bits[a_batch + static_cast<uint64_t>(row) * k + p], &tmp);
        if (st != STATUS_OK) {
            out[idx] = { 0u, st, p, 0 };
            return;
        }
        st = check_canon_f32_bits(b_bits[b_batch + static_cast<uint64_t>(p) * n + col], &tmp);
        if (st != STATUS_OK) {
            out[idx] = { 0u, st, p, 0 };
            return;
        }
    }

    uint32_t acc = F32_POS_ZERO;
    for (int32_t p = 0; p < k; ++p) {
        uint32_t prod = F32_POS_ZERO;
        int32_t st = checked_mul_f32_bits(
            a_bits[a_batch + static_cast<uint64_t>(row) * k + p],
            b_bits[b_batch + static_cast<uint64_t>(p) * n + col],
            &prod
        );
        if (st != STATUS_OK) {
            out[idx] = { 0u, st, p, 0 };
            return;
        }
        uint32_t next = F32_POS_ZERO;
        st = checked_add_f32_bits(acc, prod, &next);
        if (st != STATUS_OK) {
            out[idx] = { 0u, st, p, 0 };
            return;
        }
        acc = next;
    }
    out[idx] = { acc, STATUS_OK, -1, 0 };
}

inline void oracle_matmul_f32(
    const MatmulShape& s,
    const uint32_t* a_bits,
    const uint32_t* b_bits,
    LaneF32* out
) {
    const uint32_t total = static_cast<uint32_t>(s.batches) * s.m * s.n;
    for (uint32_t idx = 0; idx < total; ++idx) {
        matmul_f32_at(idx, s.batches, s.m, s.k, s.n, a_bits, b_bits, out);
    }
}

// ---------------------------------------------------------------------------
// Kernel 4b-tiled: Checked f32 16x16 shared-memory tiled batched matmul
// Tracks input NaN/Inf fault state separately from arithmetic overflow so
// input validation strictly takes precedence across ALL k = 0..K-1 tiles,
// matching matmul_f32_at bit-identically in a single global-memory pass.
// ---------------------------------------------------------------------------

inline void matmul_f32_tiled_block_host(
    int32_t bx,
    int32_t by,
    int32_t batch,
    int32_t batches,
    int32_t m,
    int32_t k,
    int32_t n,
    const uint32_t* a_bits,
    const uint32_t* b_bits,
    LaneF32* out
) {
    uint32_t As[MATMUL_TILE][MATMUL_TILE];
    uint32_t Bs[MATMUL_TILE][MATMUL_TILE];
    uint32_t acc[MATMUL_TILE][MATMUL_TILE];
    int32_t input_status[MATMUL_TILE][MATMUL_TILE];
    int32_t input_fault_k[MATMUL_TILE][MATMUL_TILE];
    int32_t arith_status[MATMUL_TILE][MATMUL_TILE];
    int32_t arith_fault_k[MATMUL_TILE][MATMUL_TILE];

    for (int32_t ty = 0; ty < MATMUL_TILE; ++ty) {
        for (int32_t tx = 0; tx < MATMUL_TILE; ++tx) {
            acc[ty][tx] = F32_POS_ZERO;
            input_status[ty][tx] = STATUS_OK;
            input_fault_k[ty][tx] = -1;
            arith_status[ty][tx] = STATUS_OK;
            arith_fault_k[ty][tx] = -1;
        }
    }

    const int32_t num_tiles = (k + MATMUL_TILE - 1) / MATMUL_TILE;
    const uint64_t a_batch = static_cast<uint64_t>(batch) * static_cast<uint64_t>(m) * static_cast<uint64_t>(k);
    const uint64_t b_batch = static_cast<uint64_t>(batch) * static_cast<uint64_t>(k) * static_cast<uint64_t>(n);

    for (int32_t t = 0; t < num_tiles; ++t) {
        const int32_t k_base = t * MATMUL_TILE;
        for (int32_t ty = 0; ty < MATMUL_TILE; ++ty) {
            const int32_t row = by * MATMUL_TILE + ty;
            const int32_t b_row = k_base + ty;
            for (int32_t tx = 0; tx < MATMUL_TILE; ++tx) {
                const int32_t a_col = k_base + tx;
                const int32_t col = bx * MATMUL_TILE + tx;
                As[ty][tx] = (batch < batches && row < m && a_col < k)
                    ? a_bits[a_batch + static_cast<uint64_t>(row) * static_cast<uint64_t>(k) + static_cast<uint64_t>(a_col)]
                    : F32_POS_ZERO;
                Bs[ty][tx] = (batch < batches && b_row < k && col < n)
                    ? b_bits[b_batch + static_cast<uint64_t>(b_row) * static_cast<uint64_t>(n) + static_cast<uint64_t>(col)]
                    : F32_POS_ZERO;
            }
        }
        const int32_t rem_k = k - k_base;
        const int32_t tile_k = (rem_k < MATMUL_TILE) ? rem_k : MATMUL_TILE;
        for (int32_t ty = 0; ty < MATMUL_TILE; ++ty) {
            const int32_t row = by * MATMUL_TILE + ty;
            for (int32_t tx = 0; tx < MATMUL_TILE; ++tx) {
                const int32_t col = bx * MATMUL_TILE + tx;
                const bool active = (batch < batches) && (row < m) && (col < n);
                if (!active || input_status[ty][tx] != STATUS_OK) continue;
                uint32_t cur = acc[ty][tx];
                int32_t ast = arith_status[ty][tx];
                int32_t afk = arith_fault_k[ty][tx];
                for (int32_t p = 0; p < tile_k; ++p) {
                    const int32_t global_k = k_base + p;
                    uint32_t av = 0u, bv = 0u;
                    int32_t st = check_canon_f32_bits(As[ty][p], &av);
                    if (st != STATUS_OK) {
                        input_status[ty][tx] = st;
                        input_fault_k[ty][tx] = global_k;
                        break;
                    }
                    st = check_canon_f32_bits(Bs[p][tx], &bv);
                    if (st != STATUS_OK) {
                        input_status[ty][tx] = st;
                        input_fault_k[ty][tx] = global_k;
                        break;
                    }
                    if (ast == STATUS_OK) {
                        uint32_t prod = F32_POS_ZERO;
                        st = checked_mul_finite_f32_bits(av, bv, &prod);
                        if (st != STATUS_OK) {
                            ast = st;
                            afk = global_k;
                        } else {
                            uint32_t next = F32_POS_ZERO;
                            st = checked_add_finite_f32_bits(cur, prod, &next);
                            if (st != STATUS_OK) {
                                ast = st;
                                afk = global_k;
                            } else {
                                cur = next;
                            }
                        }
                    }
                }
                acc[ty][tx] = cur;
                arith_status[ty][tx] = ast;
                arith_fault_k[ty][tx] = afk;
            }
        }
    }

    for (int32_t ty = 0; ty < MATMUL_TILE; ++ty) {
        const int32_t row = by * MATMUL_TILE + ty;
        for (int32_t tx = 0; tx < MATMUL_TILE; ++tx) {
            const int32_t col = bx * MATMUL_TILE + tx;
            if (batch < batches && row < m && col < n) {
                const uint64_t idx =
                    static_cast<uint64_t>(batch) * static_cast<uint64_t>(m) * static_cast<uint64_t>(n) +
                    static_cast<uint64_t>(row) * static_cast<uint64_t>(n) +
                    static_cast<uint64_t>(col);
                if (input_status[ty][tx] != STATUS_OK) {
                    out[idx] = { 0u, input_status[ty][tx], input_fault_k[ty][tx], 0 };
                } else if (arith_status[ty][tx] != STATUS_OK) {
                    out[idx] = { 0u, arith_status[ty][tx], arith_fault_k[ty][tx], 0 };
                } else {
                    out[idx] = { acc[ty][tx], STATUS_OK, -1, 0 };
                }
            }
        }
    }
}

inline void oracle_matmul_f32_tiled(
    const MatmulShape& s,
    const uint32_t* a_bits,
    const uint32_t* b_bits,
    LaneF32* out
) {
    const int32_t grid_x = (s.n + MATMUL_TILE - 1) / MATMUL_TILE;
    const int32_t grid_y = (s.m + MATMUL_TILE - 1) / MATMUL_TILE;
    for (int32_t batch = 0; batch < s.batches; ++batch) {
        for (int32_t by = 0; by < grid_y; ++by) {
            for (int32_t bx = 0; bx < grid_x; ++bx) {
                matmul_f32_tiled_block_host(
                    bx, by, batch, s.batches, s.m, s.k, s.n, a_bits, b_bits, out
                );
            }
        }
    }
}

#ifndef RUNELLE_HOST_TEST
__global__ void kernel_add_i32(uint32_t count, const int32_t* a, const int32_t* b, LaneI32* out) {
    add_i32_at(blockIdx.x * blockDim.x + threadIdx.x, count, a, b, out);
}

__global__ void kernel_add_i32_vec4(uint32_t count, const int32_t* a, const int32_t* b, LaneI32* out) {
    __shared__ int4 smem[DEFAULT_THREADS / 32][32];
    const uint32_t tid = blockIdx.x * blockDim.x + threadIdx.x;
    const uint32_t lane = threadIdx.x & 31u;
    const uint32_t warp = threadIdx.x >> 5u;
    const uint32_t warp_base = (tid & ~31u) * 4u;
    const bool aligned16_all =
        ((reinterpret_cast<uintptr_t>(a) & 15u) == 0u) &&
        ((reinterpret_cast<uintptr_t>(b) & 15u) == 0u) &&
        ((reinterpret_cast<uintptr_t>(out) & 15u) == 0u);
    const bool full_warp_fast =
        (blockDim.x == DEFAULT_THREADS) &&
        (static_cast<uint64_t>(warp_base) + 128ull <= static_cast<uint64_t>(count)) &&
        aligned16_all;
    if (full_warp_fast) {
        const uint32_t base = tid * 4u;
        const int4 va = reinterpret_cast<const int4*>(a)[tid];
        const int4 vb = reinterpret_cast<const int4*>(b)[tid];
        int32_t v0 = 0, v1 = 0, v2 = 0, v3 = 0;
        const int32_t s0 = checked_add_i32_wide(va.x, vb.x, &v0);
        const int32_t s1 = checked_add_i32_wide(va.y, vb.y, &v1);
        const int32_t s2 = checked_add_i32_wide(va.z, vb.z, &v2);
        const int32_t s3 = checked_add_i32_wide(va.w, vb.w, &v3);
        const int4 r0 = make_int4(s0 == STATUS_OK ? v0 : 0, s0, s0 == STATUS_OK ? -1 : static_cast<int32_t>(base + 0u), 0);
        const int4 r1 = make_int4(s1 == STATUS_OK ? v1 : 0, s1, s1 == STATUS_OK ? -1 : static_cast<int32_t>(base + 1u), 0);
        const int4 r2 = make_int4(s2 == STATUS_OK ? v2 : 0, s2, s2 == STATUS_OK ? -1 : static_cast<int32_t>(base + 2u), 0);
        const int4 r3 = make_int4(s3 == STATUS_OK ? v3 : 0, s3, s3 == STATUS_OK ? -1 : static_cast<int32_t>(base + 3u), 0);
        int4* out4 = reinterpret_cast<int4*>(out);
        for (uint32_t phase = 0u; phase < 4u; ++phase) {
            if ((lane >> 3u) == phase) {
                const uint32_t slot = (lane & 7u) * 4u;
                smem[warp][slot + 0u] = r0;
                smem[warp][slot + 1u] = r1;
                smem[warp][slot + 2u] = r2;
                smem[warp][slot + 3u] = r3;
            }
            __syncwarp(0xffffffffu);
            out4[warp_base + phase * 32u + lane] = smem[warp][lane];
            __syncwarp(0xffffffffu);
        }
        return;
    }
    add_i32_vec4_at(tid, count, a, b, out);
}

__global__ void kernel_row_sum_i32(uint32_t rows, uint32_t cols, const int32_t* data, LaneI32* out) {
    row_sum_i32_at(blockIdx.x * blockDim.x + threadIdx.x, rows, cols, data, out);
}

__global__ void kernel_dot_f32_batch(
    uint32_t num_dots,
    uint32_t len,
    const uint32_t* a_bits,
    const uint32_t* b_bits,
    LaneF32* out
) {
    dot_f32_batch_at(blockIdx.x * blockDim.x + threadIdx.x, num_dots, len, a_bits, b_bits, out);
}

__global__ void kernel_matmul_i32(
    int32_t batches,
    int32_t m,
    int32_t k,
    int32_t n,
    const int32_t* a,
    const int32_t* b,
    LaneI32* out
) {
    matmul_i32_at(blockIdx.x * blockDim.x + threadIdx.x, batches, m, k, n, a, b, out);
}

__global__ void kernel_matmul_i32_tiled(
    int32_t batches,
    int32_t m,
    int32_t k,
    int32_t n,
    const int32_t* a,
    const int32_t* b,
    LaneI32* out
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

    int32_t acc = 0;
    int32_t status = STATUS_OK;
    int32_t fault_k = -1;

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

        if (active && status == STATUS_OK) {
            const int32_t rem_k = k - k_base;
            const int32_t tile_k = (rem_k < MATMUL_TILE) ? rem_k : MATMUL_TILE;
            for (int32_t p = 0; p < tile_k; ++p) {
                const int32_t global_k = k_base + p;
                int32_t prod = 0;
                int32_t st = checked_mul_i32_wide(As[ty][p], Bs[p][tx], &prod);
                if (st != STATUS_OK) {
                    status = st;
                    fault_k = global_k;
                    break;
                }
                int32_t next = 0;
                st = checked_add_i32_wide(acc, prod, &next);
                if (st != STATUS_OK) {
                    status = st;
                    fault_k = global_k;
                    break;
                }
                acc = next;
            }
        }
        __syncthreads();
    }

    if (active) {
        const uint64_t idx =
            static_cast<uint64_t>(batch) * static_cast<uint64_t>(m) * static_cast<uint64_t>(n) +
            static_cast<uint64_t>(row) * static_cast<uint64_t>(n) +
            static_cast<uint64_t>(col);
        out[idx] = { (status == STATUS_OK) ? acc : 0, status, fault_k, 0 };
    }
}

__global__ void kernel_matmul_f32(
    int32_t batches,
    int32_t m,
    int32_t k,
    int32_t n,
    const uint32_t* a_bits,
    const uint32_t* b_bits,
    LaneF32* out
) {
    matmul_f32_at(blockIdx.x * blockDim.x + threadIdx.x, batches, m, k, n, a_bits, b_bits, out);
}

__global__ void kernel_matmul_f32_tiled(
    int32_t batches,
    int32_t m,
    int32_t k,
    int32_t n,
    const uint32_t* a_bits,
    const uint32_t* b_bits,
    LaneF32* out
) {
    __shared__ uint32_t As[16][16], Bs[16][16];
    const int32_t tx = static_cast<int32_t>(threadIdx.x);
    const int32_t ty = static_cast<int32_t>(threadIdx.y);
    const int32_t batch = static_cast<int32_t>(blockIdx.z);
    const int32_t row = static_cast<int32_t>(blockIdx.y) * MATMUL_TILE + ty;
    const int32_t col = static_cast<int32_t>(blockIdx.x) * MATMUL_TILE + tx;
    const bool active = (batch < batches) && (row < m) && (col < n);

    const uint64_t a_batch = static_cast<uint64_t>(batch) * static_cast<uint64_t>(m) * static_cast<uint64_t>(k);
    const uint64_t b_batch = static_cast<uint64_t>(batch) * static_cast<uint64_t>(k) * static_cast<uint64_t>(n);
    const int32_t num_tiles = (k + MATMUL_TILE - 1) / MATMUL_TILE;

    uint32_t acc = F32_POS_ZERO;
    int32_t input_status = STATUS_OK;
    int32_t input_fault_k = -1;
    int32_t arith_status = STATUS_OK;
    int32_t arith_fault_k = -1;

    for (int32_t t = 0; t < num_tiles; ++t) {
        const int32_t k_base = t * MATMUL_TILE;
        const int32_t a_col = k_base + tx;
        const int32_t b_row = k_base + ty;
        As[ty][tx] = (batch < batches && row < m && a_col < k)
            ? a_bits[a_batch + static_cast<uint64_t>(row) * static_cast<uint64_t>(k) + static_cast<uint64_t>(a_col)]
            : F32_POS_ZERO;
        Bs[ty][tx] = (batch < batches && b_row < k && col < n)
            ? b_bits[b_batch + static_cast<uint64_t>(b_row) * static_cast<uint64_t>(n) + static_cast<uint64_t>(col)]
            : F32_POS_ZERO;
        __syncthreads();

        if (active && input_status == STATUS_OK) {
            const int32_t rem_k = k - k_base;
            const int32_t tile_k = (rem_k < MATMUL_TILE) ? rem_k : MATMUL_TILE;
            for (int32_t p = 0; p < tile_k; ++p) {
                const int32_t global_k = k_base + p;
                uint32_t av = 0u, bv = 0u;
                int32_t st = check_canon_f32_bits(As[ty][p], &av);
                if (st != STATUS_OK) {
                    input_status = st;
                    input_fault_k = global_k;
                    break;
                }
                st = check_canon_f32_bits(Bs[p][tx], &bv);
                if (st != STATUS_OK) {
                    input_status = st;
                    input_fault_k = global_k;
                    break;
                }
                if (arith_status == STATUS_OK) {
                    uint32_t prod = F32_POS_ZERO;
                    st = checked_mul_finite_f32_bits(av, bv, &prod);
                    if (st != STATUS_OK) {
                        arith_status = st;
                        arith_fault_k = global_k;
                    } else {
                        uint32_t next = F32_POS_ZERO;
                        st = checked_add_finite_f32_bits(acc, prod, &next);
                        if (st != STATUS_OK) {
                            arith_status = st;
                            arith_fault_k = global_k;
                        } else {
                            acc = next;
                        }
                    }
                }
            }
        }
        __syncthreads();
    }

    if (active) {
        const uint64_t idx =
            static_cast<uint64_t>(batch) * static_cast<uint64_t>(m) * static_cast<uint64_t>(n) +
            static_cast<uint64_t>(row) * static_cast<uint64_t>(n) +
            static_cast<uint64_t>(col);
        if (input_status != STATUS_OK) {
            out[idx] = { 0u, input_status, input_fault_k, 0 };
        } else if (arith_status != STATUS_OK) {
            out[idx] = { 0u, arith_status, arith_fault_k, 0 };
        } else {
            out[idx] = { acc, STATUS_OK, -1, 0 };
        }
    }
}
#endif

} // namespace runelle_cuda_kit

#endif // RUNELLE_CUDA_KIT_ORACLE_H
