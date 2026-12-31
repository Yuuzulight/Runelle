// Standalone checked C++17 CPU competitor benchmark matching all 7 Runelle CUDA-kit kernels.
// Build: g++ -std=c++17 -O3 -march=native -ffp-contract=off -Wall -Wextra -Werror compiler/cuda-kit/competitors_cpu.cpp -o competitors_cpu
//
// Strict contracts preserved:
// - i32: checked int64_t range check (zero signed wraparound), exact status + fault_index
// - f32: IEEE 754 binary32 non-fused RN (-ffp-contract=off), NaN/Inf reject,
//        -0.0 -> +0.0 canonicalization, subnormal preservation (no FTZ)
// - Replay hashes match kit_bench.cu FNV-1a 64-bit output bit-for-bit.

#include <chrono>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <limits>
#include <string>
#include <vector>

#if defined(__linux__) || defined(__unix__) || defined(__APPLE__)
#include <sys/resource.h>
#endif

using SteadyClock = std::chrono::steady_clock;

namespace {

constexpr int32_t MATMUL_TILE = 16;
constexpr uint32_t F32_POS_ZERO = 0x00000000u;
constexpr uint32_t F32_NEG_ZERO = 0x80000000u;
constexpr uint32_t F32_EXP_MASK = 0x7f800000u;
constexpr uint32_t F32_FRAC_MASK = 0x007fffffu;

enum Status : int32_t {
    STATUS_UNWRITTEN = 0,
    STATUS_OK = 1,
    STATUS_OVERFLOW = 2,
    STATUS_FLOAT_NAN = 3,
    STATUS_FLOAT_INF = 4,
};

struct LaneI32 {
    int32_t value;
    int32_t status;
    int32_t fault_index;
    int32_t pad;
};

struct LaneF32 {
    uint32_t bits;
    int32_t status;
    int32_t fault_index;
    int32_t pad;
};

inline void compiler_escape(const void* p) {
#if defined(__GNUC__) || defined(__clang__)
    asm volatile("" : : "g"(p) : "memory");
#else
    volatile const void* sink = p;
    (void)sink;
#endif
}

inline int32_t checked_add_i32(int32_t a, int32_t b, int32_t* out) {
    const int64_t sum = static_cast<int64_t>(a) + static_cast<int64_t>(b);
    if (sum < INT32_MIN || sum > INT32_MAX) return STATUS_OVERFLOW;
    *out = static_cast<int32_t>(sum);
    return STATUS_OK;
}

inline int32_t checked_mul_i32(int32_t a, int32_t b, int32_t* out) {
    const int64_t prod = static_cast<int64_t>(a) * static_cast<int64_t>(b);
    if (prod < INT32_MIN || prod > INT32_MAX) return STATUS_OVERFLOW;
    *out = static_cast<int32_t>(prod);
    return STATUS_OK;
}

inline float bits_to_f32(uint32_t bits) {
    float v = 0.0f;
    std::memcpy(&v, &bits, sizeof(v));
    return v;
}

inline uint32_t f32_to_bits(float v) {
    uint32_t bits = 0u;
    std::memcpy(&bits, &v, sizeof(bits));
    return bits;
}

inline int32_t check_canon_f32(uint32_t bits, uint32_t* out_bits) {
    if ((bits & F32_EXP_MASK) == F32_EXP_MASK) {
        return (bits & F32_FRAC_MASK) != 0u ? STATUS_FLOAT_NAN : STATUS_FLOAT_INF;
    }
    *out_bits = (bits == F32_NEG_ZERO) ? F32_POS_ZERO : bits;
    return STATUS_OK;
}

inline int32_t checked_mul_f32(uint32_t a_raw, uint32_t b_raw, uint32_t* out_bits) {
    uint32_t a = 0u, b = 0u;
    int32_t st = check_canon_f32(a_raw, &a);
    if (st != STATUS_OK) return st;
    st = check_canon_f32(b_raw, &b);
    if (st != STATUS_OK) return st;
    volatile float prod = bits_to_f32(a) * bits_to_f32(b);
    return check_canon_f32(f32_to_bits(prod), out_bits);
}

inline int32_t checked_add_f32(uint32_t a_raw, uint32_t b_raw, uint32_t* out_bits) {
    uint32_t a = 0u, b = 0u;
    int32_t st = check_canon_f32(a_raw, &a);
    if (st != STATUS_OK) return st;
    st = check_canon_f32(b_raw, &b);
    if (st != STATUS_OK) return st;
    volatile float sum = bits_to_f32(a) + bits_to_f32(b);
    return check_canon_f32(f32_to_bits(sum), out_bits);
}

inline uint64_t fnv1a_step(uint64_t h, uint32_t v) {
    h ^= v;
    h *= 1099511628211ull;
    return h;
}

uint64_t hash_i32(const std::vector<LaneI32>& lanes) {
    uint64_t h = 14695981039346656037ull;
    for (const auto& l : lanes) {
        h = fnv1a_step(h, static_cast<uint32_t>(l.value));
        h = fnv1a_step(h, static_cast<uint32_t>(l.status));
        h = fnv1a_step(h, static_cast<uint32_t>(l.fault_index));
    }
    return h;
}

uint64_t hash_f32(const std::vector<LaneF32>& lanes) {
    uint64_t h = 14695981039346656037ull;
    for (const auto& l : lanes) {
        h = fnv1a_step(h, l.bits);
        h = fnv1a_step(h, static_cast<uint32_t>(l.status));
        h = fnv1a_step(h, static_cast<uint32_t>(l.fault_index));
    }
    return h;
}

double elapsed_ms(SteadyClock::time_point t0, SteadyClock::time_point t1) {
    return std::chrono::duration<double, std::milli>(t1 - t0).count();
}

int64_t get_peak_rss_kb() {
#if defined(__linux__) || defined(__unix__)
    struct rusage ru{};
    if (getrusage(RUSAGE_SELF, &ru) == 0) return static_cast<int64_t>(ru.ru_maxrss);
#endif
    return -1;
}

// ---------------------------------------------------------------------------
// 7 checked kernels
// ---------------------------------------------------------------------------

void run_add_i32(uint32_t count, const int32_t* a, const int32_t* b, LaneI32* out) {
    for (uint32_t i = 0; i < count; ++i) {
        int32_t v = 0;
        const int32_t st = checked_add_i32(a[i], b[i], &v);
        out[i] = { (st == STATUS_OK) ? v : 0, st, (st == STATUS_OK) ? -1 : static_cast<int32_t>(i), 0 };
    }
}

void run_add_i32_vec4(uint32_t count, const int32_t* a, const int32_t* b, LaneI32* out) {
    const bool aligned16 =
        ((reinterpret_cast<uintptr_t>(a) & 15u) == 0u) &&
        ((reinterpret_cast<uintptr_t>(b) & 15u) == 0u);
    uint32_t i = 0;
    if (aligned16) {
        struct alignas(16) Vec4 { int32_t x, y, z, w; };
        for (; i + 4u <= count; i += 4u) {
            Vec4 va{}, vb{};
            std::memcpy(&va, a + i, sizeof(va));
            std::memcpy(&vb, b + i, sizeof(vb));
            const int32_t xs[4] = { va.x, va.y, va.z, va.w };
            const int32_t ys[4] = { vb.x, vb.y, vb.z, vb.w };
            for (uint32_t lane = 0; lane < 4u; ++lane) {
                int32_t v = 0;
                const int32_t st = checked_add_i32(xs[lane], ys[lane], &v);
                const uint32_t idx = i + lane;
                out[idx] = { (st == STATUS_OK) ? v : 0, st, (st == STATUS_OK) ? -1 : static_cast<int32_t>(idx), 0 };
            }
        }
    }
    for (; i < count; ++i) {
        int32_t v = 0;
        const int32_t st = checked_add_i32(a[i], b[i], &v);
        out[i] = { (st == STATUS_OK) ? v : 0, st, (st == STATUS_OK) ? -1 : static_cast<int32_t>(i), 0 };
    }
}

void run_row_sum_i32(uint32_t rows, uint32_t cols, const int32_t* data, LaneI32* out) {
    for (uint32_t r = 0; r < rows; ++r) {
        int32_t acc = 0;
        int32_t st = STATUS_OK;
        int32_t fault_col = -1;
        const uint64_t base = static_cast<uint64_t>(r) * cols;
        for (uint32_t c = 0; c < cols; ++c) {
            int32_t next = 0;
            st = checked_add_i32(acc, data[base + c], &next);
            if (st != STATUS_OK) {
                fault_col = static_cast<int32_t>(c);
                break;
            }
            acc = next;
        }
        out[r] = { (st == STATUS_OK) ? acc : 0, st, fault_col, 0 };
    }
}

void run_dot_f32_batch(uint32_t num_dots, uint32_t len, const uint32_t* a, const uint32_t* b, LaneF32* out) {
    for (uint32_t d = 0; d < num_dots; ++d) {
        const uint64_t base = static_cast<uint64_t>(d) * len;
        bool bad = false;
        for (uint32_t i = 0; i < len; ++i) {
            uint32_t tmp = 0u;
            int32_t st = check_canon_f32(a[base + i], &tmp);
            if (st != STATUS_OK) {
                out[d] = { 0u, st, static_cast<int32_t>(i + 1u), 0 };
                bad = true;
                break;
            }
            st = check_canon_f32(b[base + i], &tmp);
            if (st != STATUS_OK) {
                out[d] = { 0u, st, static_cast<int32_t>(i + 1u), 0 };
                bad = true;
                break;
            }
        }
        if (bad) continue;
        uint32_t acc = F32_POS_ZERO;
        for (uint32_t i = 0; i < len; ++i) {
            uint32_t prod = F32_POS_ZERO;
            int32_t st = checked_mul_f32(a[base + i], b[base + i], &prod);
            if (st != STATUS_OK) {
                out[d] = { 0u, st, static_cast<int32_t>(i + 1u), 0 };
                bad = true;
                break;
            }
            uint32_t next = F32_POS_ZERO;
            st = checked_add_f32(acc, prod, &next);
            if (st != STATUS_OK) {
                out[d] = { 0u, st, static_cast<int32_t>(i + 1u), 0 };
                bad = true;
                break;
            }
            acc = next;
        }
        if (!bad) out[d] = { acc, STATUS_OK, -1, 0 };
    }
}

void run_matmul_i32(int32_t batches, int32_t m, int32_t k, int32_t n, const int32_t* a, const int32_t* b, LaneI32* out) {
    uint32_t out_idx = 0;
    for (int32_t batch = 0; batch < batches; ++batch) {
        const uint64_t a_batch = static_cast<uint64_t>(batch) * m * k;
        const uint64_t b_batch = static_cast<uint64_t>(batch) * k * n;
        for (int32_t i = 0; i < m; ++i) {
            for (int32_t j = 0; j < n; ++j) {
                int32_t acc = 0;
                int32_t st = STATUS_OK;
                int32_t fk = -1;
                for (int32_t p = 0; p < k; ++p) {
                    int32_t prod = 0;
                    st = checked_mul_i32(
                        a[a_batch + static_cast<uint64_t>(i) * k + p],
                        b[b_batch + static_cast<uint64_t>(p) * n + j],
                        &prod
                    );
                    if (st != STATUS_OK) {
                        fk = p;
                        break;
                    }
                    int32_t next = 0;
                    st = checked_add_i32(acc, prod, &next);
                    if (st != STATUS_OK) {
                        fk = p;
                        break;
                    }
                    acc = next;
                }
                out[out_idx++] = { (st == STATUS_OK) ? acc : 0, st, fk, 0 };
            }
        }
    }
}

void run_matmul_i32_tiled(int32_t batches, int32_t m, int32_t k, int32_t n, const int32_t* a, const int32_t* b, LaneI32* out) {
    const int32_t grid_x = (n + MATMUL_TILE - 1) / MATMUL_TILE;
    const int32_t grid_y = (m + MATMUL_TILE - 1) / MATMUL_TILE;
    const int32_t num_tiles = (k + MATMUL_TILE - 1) / MATMUL_TILE;
    int32_t As[MATMUL_TILE][MATMUL_TILE];
    int32_t Bs[MATMUL_TILE][MATMUL_TILE];
    int32_t acc[MATMUL_TILE][MATMUL_TILE];
    int32_t status[MATMUL_TILE][MATMUL_TILE];
    int32_t fault_k[MATMUL_TILE][MATMUL_TILE];

    for (int32_t batch = 0; batch < batches; ++batch) {
        const uint64_t a_batch = static_cast<uint64_t>(batch) * m * k;
        const uint64_t b_batch = static_cast<uint64_t>(batch) * k * n;
        for (int32_t by = 0; by < grid_y; ++by) {
            for (int32_t bx = 0; bx < grid_x; ++bx) {
                for (int32_t ty = 0; ty < MATMUL_TILE; ++ty) {
                    for (int32_t tx = 0; tx < MATMUL_TILE; ++tx) {
                        acc[ty][tx] = 0;
                        status[ty][tx] = STATUS_OK;
                        fault_k[ty][tx] = -1;
                    }
                }
                for (int32_t t = 0; t < num_tiles; ++t) {
                    const int32_t k_base = t * MATMUL_TILE;
                    for (int32_t ty = 0; ty < MATMUL_TILE; ++ty) {
                        const int32_t row = by * MATMUL_TILE + ty;
                        const int32_t b_row = k_base + ty;
                        for (int32_t tx = 0; tx < MATMUL_TILE; ++tx) {
                            const int32_t a_col = k_base + tx;
                            const int32_t col = bx * MATMUL_TILE + tx;
                            As[ty][tx] = (row < m && a_col < k)
                                ? a[a_batch + static_cast<uint64_t>(row) * k + a_col]
                                : 0;
                            Bs[ty][tx] = (b_row < k && col < n)
                                ? b[b_batch + static_cast<uint64_t>(b_row) * n + col]
                                : 0;
                        }
                    }
                    const int32_t rem_k = k - k_base;
                    const int32_t tile_k = rem_k < MATMUL_TILE ? rem_k : MATMUL_TILE;
                    for (int32_t ty = 0; ty < MATMUL_TILE; ++ty) {
                        const int32_t row = by * MATMUL_TILE + ty;
                        if (row >= m) continue;
                        for (int32_t tx = 0; tx < MATMUL_TILE; ++tx) {
                            const int32_t col = bx * MATMUL_TILE + tx;
                            if (col >= n || status[ty][tx] != STATUS_OK) continue;
                            int32_t cur = acc[ty][tx];
                            for (int32_t p = 0; p < tile_k; ++p) {
                                int32_t prod = 0;
                                int32_t st = checked_mul_i32(As[ty][p], Bs[p][tx], &prod);
                                if (st != STATUS_OK) {
                                    status[ty][tx] = st;
                                    fault_k[ty][tx] = k_base + p;
                                    break;
                                }
                                int32_t next = 0;
                                st = checked_add_i32(cur, prod, &next);
                                if (st != STATUS_OK) {
                                    status[ty][tx] = st;
                                    fault_k[ty][tx] = k_base + p;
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
                    if (row >= m) continue;
                    for (int32_t tx = 0; tx < MATMUL_TILE; ++tx) {
                        const int32_t col = bx * MATMUL_TILE + tx;
                        if (col >= n) continue;
                        const uint64_t idx =
                            static_cast<uint64_t>(batch) * m * n + static_cast<uint64_t>(row) * n + col;
                        out[idx] = { (status[ty][tx] == STATUS_OK) ? acc[ty][tx] : 0, status[ty][tx], fault_k[ty][tx], 0 };
                    }
                }
            }
        }
    }
}

void run_matmul_f32(int32_t batches, int32_t m, int32_t k, int32_t n, const uint32_t* a, const uint32_t* b, LaneF32* out) {
    uint32_t idx = 0;
    for (int32_t batch = 0; batch < batches; ++batch) {
        const uint64_t a_batch = static_cast<uint64_t>(batch) * m * k;
        const uint64_t b_batch = static_cast<uint64_t>(batch) * k * n;
        for (int32_t row = 0; row < m; ++row) {
            for (int32_t col = 0; col < n; ++col) {
                bool bad = false;
                for (int32_t p = 0; p < k; ++p) {
                    uint32_t tmp = 0u;
                    int32_t st = check_canon_f32(a[a_batch + static_cast<uint64_t>(row) * k + p], &tmp);
                    if (st != STATUS_OK) {
                        out[idx++] = { 0u, st, p, 0 };
                        bad = true;
                        break;
                    }
                    st = check_canon_f32(b[b_batch + static_cast<uint64_t>(p) * n + col], &tmp);
                    if (st != STATUS_OK) {
                        out[idx++] = { 0u, st, p, 0 };
                        bad = true;
                        break;
                    }
                }
                if (bad) continue;
                uint32_t acc = F32_POS_ZERO;
                for (int32_t p = 0; p < k; ++p) {
                    uint32_t prod = F32_POS_ZERO;
                    int32_t st = checked_mul_f32(
                        a[a_batch + static_cast<uint64_t>(row) * k + p],
                        b[b_batch + static_cast<uint64_t>(p) * n + col],
                        &prod
                    );
                    if (st != STATUS_OK) {
                        out[idx++] = { 0u, st, p, 0 };
                        bad = true;
                        break;
                    }
                    uint32_t next = F32_POS_ZERO;
                    st = checked_add_f32(acc, prod, &next);
                    if (st != STATUS_OK) {
                        out[idx++] = { 0u, st, p, 0 };
                        bad = true;
                        break;
                    }
                    acc = next;
                }
                if (!bad) out[idx++] = { acc, STATUS_OK, -1, 0 };
            }
        }
    }
}

void run_matmul_f32_tiled(int32_t batches, int32_t m, int32_t k, int32_t n, const uint32_t* a, const uint32_t* b, LaneF32* out) {
    constexpr int32_t TILE = 16;
    for (int32_t batch = 0; batch < batches; ++batch) {
        const uint64_t a_batch = static_cast<uint64_t>(batch) * m * k;
        const uint64_t b_batch = static_cast<uint64_t>(batch) * k * n;
        for (int32_t r0 = 0; r0 < m; r0 += TILE) {
            const int32_t r_end = (r0 + TILE < m) ? r0 + TILE : m;
            for (int32_t c0 = 0; c0 < n; c0 += TILE) {
                const int32_t c_end = (c0 + TILE < n) ? c0 + TILE : n;
                uint32_t acc[TILE][TILE] = {};
                int32_t in_st[TILE][TILE];
                int32_t in_fk[TILE][TILE];
                int32_t ar_st[TILE][TILE];
                int32_t ar_fk[TILE][TILE];
                for (int32_t tr = 0; tr < r_end - r0; ++tr) {
                    for (int32_t tc = 0; tc < c_end - c0; ++tc) {
                        acc[tr][tc] = F32_POS_ZERO;
                        in_st[tr][tc] = STATUS_OK;
                        in_fk[tr][tc] = -1;
                        ar_st[tr][tc] = STATUS_OK;
                        ar_fk[tr][tc] = -1;
                    }
                }
                for (int32_t p0 = 0; p0 < k; p0 += TILE) {
                    const int32_t p_end = (p0 + TILE < k) ? p0 + TILE : k;
                    for (int32_t tr = 0; tr < r_end - r0; ++tr) {
                        const int32_t row = r0 + tr;
                        for (int32_t tc = 0; tc < c_end - c0; ++tc) {
                            if (in_st[tr][tc] != STATUS_OK) continue;
                            const int32_t col = c0 + tc;
                            for (int32_t p = p0; p < p_end; ++p) {
                                uint32_t av = 0u, bv = 0u;
                                int32_t st = check_canon_f32(a[a_batch + static_cast<uint64_t>(row) * k + p], &av);
                                if (st != STATUS_OK) { in_st[tr][tc] = st; in_fk[tr][tc] = p; break; }
                                st = check_canon_f32(b[b_batch + static_cast<uint64_t>(p) * n + col], &bv);
                                if (st != STATUS_OK) { in_st[tr][tc] = st; in_fk[tr][tc] = p; break; }
                                if (ar_st[tr][tc] == STATUS_OK) {
                                    uint32_t prod = F32_POS_ZERO;
                                    st = checked_mul_f32(av, bv, &prod);
                                    if (st != STATUS_OK) { ar_st[tr][tc] = st; ar_fk[tr][tc] = p; }
                                    else {
                                        uint32_t next = F32_POS_ZERO;
                                        st = checked_add_f32(acc[tr][tc], prod, &next);
                                        if (st != STATUS_OK) { ar_st[tr][tc] = st; ar_fk[tr][tc] = p; }
                                        else acc[tr][tc] = next;
                                    }
                                }
                            }
                        }
                    }
                }
                for (int32_t tr = 0; tr < r_end - r0; ++tr) {
                    const int32_t row = r0 + tr;
                    for (int32_t tc = 0; tc < c_end - c0; ++tc) {
                        const int32_t col = c0 + tc;
                        const uint64_t idx = static_cast<uint64_t>(batch) * m * n + static_cast<uint64_t>(row) * n + col;
                        if (in_st[tr][tc] != STATUS_OK) out[idx] = { 0u, in_st[tr][tc], in_fk[tr][tc], 0 };
                        else if (ar_st[tr][tc] != STATUS_OK) out[idx] = { 0u, ar_st[tr][tc], ar_fk[tr][tc], 0 };
                        else out[idx] = { acc[tr][tc], STATUS_OK, -1, 0 };
                    }
                }
            }
        }
    }
}

bool self_check() {
    int32_t v = 0;
    if (checked_add_i32(INT32_MAX, 1, &v) != STATUS_OVERFLOW) return false;
    if (checked_add_i32(INT32_MIN, -1, &v) != STATUS_OVERFLOW) return false;
    if (checked_mul_i32(INT32_MIN, -1, &v) != STATUS_OVERFLOW) return false;
    uint32_t bits = 0u;
    // Subnormal preservation (no FTZ)
    if (checked_mul_f32(0x00000003u, 0x3f000000u, &bits) != STATUS_OK || bits != 0x00000002u) return false;
    // -0.0 -> +0.0 canonicalization
    if (check_canon_f32(0x80000000u, &bits) != STATUS_OK || bits != 0x00000000u) return false;
    // NaN / Inf reject
    if (check_canon_f32(0x7fc01234u, &bits) != STATUS_FLOAT_NAN) return false;
    if (check_canon_f32(0x7f800000u, &bits) != STATUS_FLOAT_INF) return false;
    // Non-fused FMA counterexample
    uint32_t a[2] = { 0xbf800000u, 0x3f800001u };
    uint32_t b[2] = { 0x3f800000u, 0x3f7ffffeu };
    LaneF32 dot_out[1]{};
    run_dot_f32_batch(1u, 2u, a, b, dot_out);
    if (dot_out[0].status != STATUS_OK || dot_out[0].bits != 0x00000000u) return false;
    return true;
}

struct CompResult {
    const char* kernel;
    const char* shape;
    size_t elements;
    uint64_t replay_hash;
    double cold_ms;
    std::vector<double> warm_ms;
};

void print_json_array(const std::vector<double>& vals) {
    std::putchar('[');
    for (size_t i = 0; i < vals.size(); ++i) {
        if (i) std::putchar(',');
        std::printf("%.6f", vals[i]);
    }
    std::putchar(']');
}

} // namespace

int main(int argc, char** argv) {
    int trials = 6;
    uint32_t seed = 20261230u;
    std::string mode = "quick";
    for (int i = 1; i < argc; ++i) {
        if (std::strcmp(argv[i], "--mode") == 0 && i + 1 < argc) {
            mode = argv[++i];
            if (mode == "quick") trials = 6;
            else if (mode == "confirm") trials = 15;
            else {
                std::fprintf(stderr, "Invalid --mode\n");
                return 1;
            }
        } else if (std::strcmp(argv[i], "--trials") == 0 && i + 1 < argc) {
            trials = std::atoi(argv[++i]);
            if (trials < 1 || trials > 200) {
                std::fprintf(stderr, "Invalid --trials\n");
                return 1;
            }
        } else if (std::strcmp(argv[i], "--seed") == 0 && i + 1 < argc) {
            seed = static_cast<uint32_t>(std::strtoul(argv[++i], nullptr, 10));
        } else {
            std::fprintf(stderr, "Unknown arg: %s\n", argv[i]);
            return 1;
        }
    }

    if (!self_check()) {
        std::fprintf(stderr, "competitors_cpu.cpp self-check failed (check FP flags / -ffp-contract=off)\n");
        return 1;
    }

    std::vector<CompResult> results;
    results.reserve(7);

    // 1 & 2. add_i32 & add_i32_vec4
    {
        constexpr uint32_t count = 65536u;
        std::vector<int32_t> a(count), b(count);
        uint32_t s = seed ^ 0x1111u;
        auto next = [&]() { s = s * 1664525u + 1013904223u; return s; };
        for (uint32_t i = 0; i < count; ++i) {
            a[i] = static_cast<int32_t>(next() % 1000000u) - 500000;
            b[i] = static_cast<int32_t>(next() % 1000000u) - 500000;
        }
        std::vector<LaneI32> out(count);
        for (bool vec4 : { false, true }) {
            CompResult r{ vec4 ? "add_i32_vec4" : "add_i32", "[65536]", count, 0, 0.0, {} };
            auto t0 = SteadyClock::now();
            if (vec4) run_add_i32_vec4(count, a.data(), b.data(), out.data());
            else run_add_i32(count, a.data(), b.data(), out.data());
            auto t1 = SteadyClock::now();
            r.cold_ms = elapsed_ms(t0, t1);
            r.replay_hash = hash_i32(out);
            for (int t = 0; t < trials; ++t) {
                auto c0 = SteadyClock::now();
                if (vec4) run_add_i32_vec4(count, a.data(), b.data(), out.data());
                else run_add_i32(count, a.data(), b.data(), out.data());
                compiler_escape(out.data());
                auto c1 = SteadyClock::now();
                r.warm_ms.push_back(elapsed_ms(c0, c1));
            }
            results.push_back(std::move(r));
        }
    }

    // 3. row_sum_i32
    {
        constexpr uint32_t rows = 512u, cols = 256u;
        std::vector<int32_t> data(rows * cols);
        uint32_t s = seed ^ 0x2222u;
        auto next = [&]() { s = s * 1664525u + 1013904223u; return s; };
        for (auto& x : data) x = static_cast<int32_t>(next() % 2001u) - 1000;
        std::vector<LaneI32> out(rows);
        CompResult r{ "row_sum_i32", "[512,256]", rows * cols, 0, 0.0, {} };
        auto t0 = SteadyClock::now();
        run_row_sum_i32(rows, cols, data.data(), out.data());
        auto t1 = SteadyClock::now();
        r.cold_ms = elapsed_ms(t0, t1);
        r.replay_hash = hash_i32(out);
        for (int t = 0; t < trials; ++t) {
            auto c0 = SteadyClock::now();
            run_row_sum_i32(rows, cols, data.data(), out.data());
            compiler_escape(out.data());
            auto c1 = SteadyClock::now();
            r.warm_ms.push_back(elapsed_ms(c0, c1));
        }
        results.push_back(std::move(r));
    }

    // 4. dot_f32_batch
    {
        constexpr uint32_t num_dots = 512u, len = 256u;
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
        std::vector<LaneF32> out(num_dots);
        CompResult r{ "dot_f32_batch", "[512,256]", num_dots * len, 0, 0.0, {} };
        auto t0 = SteadyClock::now();
        run_dot_f32_batch(num_dots, len, a.data(), b.data(), out.data());
        auto t1 = SteadyClock::now();
        r.cold_ms = elapsed_ms(t0, t1);
        r.replay_hash = hash_f32(out);
        for (int t = 0; t < trials; ++t) {
            auto c0 = SteadyClock::now();
            run_dot_f32_batch(num_dots, len, a.data(), b.data(), out.data());
            compiler_escape(out.data());
            auto c1 = SteadyClock::now();
            r.warm_ms.push_back(elapsed_ms(c0, c1));
        }
        results.push_back(std::move(r));
    }

    // 5 & 6. matmul_i32 & matmul_i32_tiled
    {
        constexpr int32_t B = 4, M = 32, K = 64, N = 32;
        constexpr uint32_t total = static_cast<uint32_t>(B) * M * N;
        std::vector<int32_t> a(B * M * K), b(B * K * N);
        uint32_t s = seed ^ 0x4444u;
        auto next = [&]() { s = s * 1664525u + 1013904223u; return s; };
        for (auto& x : a) x = static_cast<int32_t>(next() % 201u) - 100;
        for (auto& x : b) x = static_cast<int32_t>(next() % 201u) - 100;
        std::vector<LaneI32> out(total);
        for (bool tiled : { false, true }) {
            CompResult r{ tiled ? "matmul_i32_tiled" : "matmul_i32", "[4,32,64]x[4,64,32]", total, 0, 0.0, {} };
            auto t0 = SteadyClock::now();
            if (tiled) run_matmul_i32_tiled(B, M, K, N, a.data(), b.data(), out.data());
            else run_matmul_i32(B, M, K, N, a.data(), b.data(), out.data());
            auto t1 = SteadyClock::now();
            r.cold_ms = elapsed_ms(t0, t1);
            r.replay_hash = hash_i32(out);
            for (int t = 0; t < trials; ++t) {
                auto c0 = SteadyClock::now();
                if (tiled) run_matmul_i32_tiled(B, M, K, N, a.data(), b.data(), out.data());
                else run_matmul_i32(B, M, K, N, a.data(), b.data(), out.data());
                compiler_escape(out.data());
                auto c1 = SteadyClock::now();
                r.warm_ms.push_back(elapsed_ms(c0, c1));
            }
            results.push_back(std::move(r));
        }
    }

    // 7 & 8. matmul_f32 & matmul_f32_tiled
    {
        constexpr int32_t B = 4, M = 32, K = 64, N = 32;
        constexpr uint32_t total = static_cast<uint32_t>(B) * M * N;
        std::vector<uint32_t> a(B * M * K), b(B * K * N);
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
        std::vector<LaneF32> out(total);
        for (bool tiled : { false, true }) {
            CompResult r{ tiled ? "matmul_f32_tiled" : "matmul_f32", "[4,32,64]x[4,64,32]", total, 0, 0.0, {} };
            auto t0 = SteadyClock::now();
            if (tiled) run_matmul_f32_tiled(B, M, K, N, a.data(), b.data(), out.data());
            else run_matmul_f32(B, M, K, N, a.data(), b.data(), out.data());
            auto t1 = SteadyClock::now();
            r.cold_ms = elapsed_ms(t0, t1);
            r.replay_hash = hash_f32(out);
            for (int t = 0; t < trials; ++t) {
                auto c0 = SteadyClock::now();
                if (tiled) run_matmul_f32_tiled(B, M, K, N, a.data(), b.data(), out.data());
                else run_matmul_f32(B, M, K, N, a.data(), b.data(), out.data());
                compiler_escape(out.data());
                auto c1 = SteadyClock::now();
                r.warm_ms.push_back(elapsed_ms(c0, c1));
            }
            results.push_back(std::move(r));
        }
    }

    std::printf("{\n");
    std::printf("  \"competitor\":\"cpu-cpp\",\n");
#if defined(__VERSION__)
    std::printf("  \"compiler\":\"g++ %s\",\n", __VERSION__);
#else
    std::printf("  \"compiler\":\"c++17\",\n");
#endif
    std::printf("  \"flags\":\"-std=c++17 -O3 -march=native -ffp-contract=off\",\n");
    std::printf("  \"mode\":\"%s\",\n", mode.c_str());
    std::printf("  \"trials\":%d,\n", trials);
    std::printf("  \"seed\":%u,\n", seed);
    std::printf("  \"selfCheckPassed\":true,\n");
    std::printf("  \"peakRssKb\":%lld,\n", static_cast<long long>(get_peak_rss_kb()));
    std::printf("  \"benchmarks\":[\n");
    for (size_t i = 0; i < results.size(); ++i) {
        const auto& r = results[i];
        std::printf(
            "    {\"kernel\":\"%s\",\"shape\":\"%s\",\"elements\":%zu,"
            "\"replayHash\":\"%016llx\",\"coldMs\":%.6f,\"warmMs\":",
            r.kernel, r.shape, r.elements,
            static_cast<unsigned long long>(r.replay_hash),
            r.cold_ms);
        print_json_array(r.warm_ms);
        std::printf("}%s\n", i + 1 < results.size() ? "," : "");
    }
    std::printf("  ]\n");
    std::printf("}\n");
    return 0;
}
