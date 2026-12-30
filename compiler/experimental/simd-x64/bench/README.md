# Runelle `simd-x64` AVX2 Benchmark

Pure-JS direct x86-64 **AVX2** ELF64 machine-code emitter (`compiler/experimental/simd-x64/`) vs checked C/Rust baselines compiled from exact Runelle semantics:

- `runelle-avx2`: pure-JS emitted ELF64 object (`.text` = 1,474 B, `.o` = 2,114 B, zero relocations, zero `.rodata`, non-exec `.note.GNU-stack`)
- `gcc-O2`: `gcc -O2` (`gcc (Ubuntu 13.3.0-6ubuntu2~24.04.1) 13.3.0`)
- `gcc-O3-native`: `gcc -O3 -march=native`
- `clang-O2`: `clang -O2` (`Ubuntu clang version 18.1.3 (1ubuntu1)`)
- `clang-O3-native`: `clang -O3 -march=native`
- `rust-O3-checked`: `rustc --edition=2024 -C opt-level=3 -C overflow-checks=on` (`rustc 1.100.0 (0ef1bc386 2026-11-09)`)

## Methodology

- Host: `Intel(R) Xeon(R) CPU @ 2.30GHz` (Linux `6.18.65`, `x64`, Node `v22.23.5`)
- All 6 implementations share the exact same `host_simd_bench.c` harness compiled uniformly with `gcc -O2` and linked against one object/archive per binary.
- Buffers are 64-byte aligned via `posix_memalign`; inputs are generated with a fixed `xorshift32` seed (`0x123456789abcdef1`).
- Every workload executes warmup iterations followed by timed `CLOCK_MONOTONIC` loops with volatile sinks to prevent DCE.
- Trials are rotated and interleaved across all 6 implementations to eliminate thermal/drift ordering bias.
- Every single trial checks exact parity of `(value, fuel, out_hash)` across all 6 binaries (`720/720` checks passed, 0 mismatches in confirmation run; `336/336` in quick run).
- All 6 binaries report identical median peak RSS (`2,860 KB` on `add_16384`).
- Competitors execute the exact naive checked sequential semantics (`__builtin_add_overflow` / `__builtin_mul_overflow` / `checked_add` / `checked_mul`, byte-by-byte JSON scan with per-step fuel), which is what compilers emit directly from Runelle's checked per-step contract.

## Code Sizes (Runelle Direct AVX2 Emitter)

| Symbol | Offset | Size (bytes) |
|---|---:|---:|
| `checked_add_i32_avx2` | 0 | 232 |
| `checked_sum_i32_avx2` | 240 | 378 |
| `checked_dot_i32_avx2` | 624 | 530 |
| `bytes_scan_json_avx2` | 1168 | 306 |
| **Total `.text`** (with 16B alignment) | — | **1,474** |
| **Total ELF64 `.o`** (zero relocations) | — | **2,114** |

## 15-Trial Confirmation Results (`results-simd-confirm.json`)

Speedup columns show `competitor_median_ms / runelle_avx2_median_ms` (`> 1.0x` means Runelle AVX2 is faster).

| Workload | Runelle AVX2 | gcc -O2 | gcc -O3 -march=native | clang -O2 | clang -O3 -march=native | rustc -O3 checked |
|---|---:|---:|---:|---:|---:|---:|
| `add_4096` | 47.65 GB/s (12.38 ms) | 13.09 GB/s (3.64x) | 9.90 GB/s (4.81x) | 12.95 GB/s (3.68x) | 12.74 GB/s (3.74x) | 14.33 GB/s (3.32x) |
| `add_16384` | 48.95 GB/s (12.05 ms) | 13.20 GB/s (3.71x) | 9.52 GB/s (5.14x) | 12.88 GB/s (3.80x) | 13.05 GB/s (3.75x) | 14.55 GB/s (3.36x) |
| `sum_4096` | 25.88 GB/s (10.13 ms) | 4.86 GB/s (5.33x) | 4.98 GB/s (5.19x) | 4.37 GB/s (5.93x) | 4.43 GB/s (5.84x) | 4.95 GB/s (5.23x) |
| `sum_16384` | 24.19 GB/s (10.83 ms) | 4.86 GB/s (4.98x) | 4.87 GB/s (4.96x) | 4.40 GB/s (5.50x) | 4.32 GB/s (5.60x) | 4.90 GB/s (4.94x) |
| `dot_4096` | 38.01 GB/s (10.35 ms) | 6.65 GB/s (5.71x) | 6.72 GB/s (5.66x) | 6.37 GB/s (5.97x) | 6.25 GB/s (6.09x) | 6.80 GB/s (5.59x) |
| `dot_16384` | 35.70 GB/s (11.01 ms) | 6.73 GB/s (5.31x) | 6.68 GB/s (5.34x) | 6.30 GB/s (5.67x) | 6.30 GB/s (5.67x) | 7.12 GB/s (5.01x) |
| `json_4096` | 12.34 GB/s (6.63 ms) | 0.49 GB/s (25.05x) | 0.48 GB/s (25.62x) | 0.31 GB/s (39.83x) | 0.31 GB/s (40.07x) | 0.47 GB/s (26.05x) |
| `json_16384` | 13.25 GB/s (6.18 ms) | 0.49 GB/s (27.05x) | 0.49 GB/s (26.87x) | 0.31 GB/s (43.34x) | 0.30 GB/s (43.91x) | 0.48 GB/s (27.80x) |

## Reproducing

```bash
node --test compiler/experimental/simd-x64/simd-x64.test.js
node compiler/experimental/simd-x64/bench/bench.js quick     # 7 trials -> results-simd-quick.json
node compiler/experimental/simd-x64/bench/bench.js confirm   # 15 trials -> results-simd-confirm.json
```
