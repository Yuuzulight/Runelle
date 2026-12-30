# Runelle Standalone GPU / RTX 5080 Unified Suite & Benchmark Kit

This opt-in kit unifies **7** checked-arithmetic CUDA kernels, an independent C++17 CPU oracle, standalone checked C++17 & Rust CPU competitors, an unchecked CUDA baseline overhead harness, a fault-injection suite, and a turnkey single-command runner targeting NVIDIA RTX 5080 (`sm_120` Blackwell, CUDA 12.8+). It adds **no syntax** to Runelle and leaves `compiler/cuda-add/` untouched.

> [!IMPORTANT]
> **NO FABRICATED GPU CLAIMS:** This kit was prepared on a GPU-less Linux VM (no NVIDIA GPU, no `nvcc`, no `nvidia-smi`). Only host C++17 (`g++`), Rust (`rustc`), and Node.js CPU verification has been executed here. All CUDA compilation, PTX/SASS generation, device execution, VRAM measurement, unchecked-vs-checked overhead %, and GPU timings remain **UNVERIFIED** (`gpuVerified: false`) until run on RTX 5080 hardware.

## Included Components

| File | Purpose |
| --- | --- |
| `oracle.h` | Shared header-only C++17 / CUDA checked arithmetic oracle & device kernels (strict subtraction/division `i32` checks in oracle, widened `int64_t` range-checked `i32` ops in device kernels, 128-bit `int4` vectorized add, `16×16` shared-memory tiled matmul preserving strict `k=0..K-1` order, non-fused IEEE 754 binary32 `__fmul_rn` / `__fadd_rn`, canonical `+0.0`, subnormal preservation, NaN/Inf rejection, per-lane `STATUS_UNWRITTEN` sentinel) |
| `index.js` | Unified JS reference, `KERNELS` catalog (`--list-kernels`), and standalone `.cu` emitter (`--kernel add_i32_vec4` / `--kernel matmul_i32_tiled`) delegating to `runtime/tensor/` and `tools/float32-dot/` |
| `kit_verify.cu` | Qualification & fault-injection suite covering all **7** kernels, `INT32_MIN`/`INT32_MAX` boundaries, per-lane vec4 overflow traps, unaligned pointer fallback, scalar tails, cross-tile canceling overflow traps, NaN/Inf/subnormal/`-0.0` traps, shape validation, padded launches, and trailing guard sentinels |
| `kit_bench.cu` | Paired benchmark binary for all 7 kernels measuring cold (incl. alloc/H2D/kernel/D2H) vs warm timings (end-to-end and CUDA event kernel-only), algorithmic & wire bytes/ops, peak RSS/VRAM, deterministic FNV-1a replay hashes, bit-exact per-trial verification, and optional `--include-unchecked` raw CUDA baselines |
| `competitors_cpu.cpp` | Standalone checked C++17 CPU competitor (`g++ -std=c++17 -O3 -march=native -ffp-contract=off`) matching all 7 kernels with inline FP/overflow self-check and exact replay hashes |
| `competitors_cpu.rs` | Standalone checked Rust CPU competitor (`rustc -C opt-level=3 -C overflow-checks=on`) matching all 7 kernels (strict non-FMA, canonical `+0.0`, NaN/Inf reject, subnormal preservation) with inline self-check and exact replay hashes |
| `bench-rtx5080.js` | Node harness orchestrating `cpu-oracle`, `cpu-cpp`, `cpu-rust`, and (on GPU hosts) `cuda-checked` + `cuda-unchecked`; enforces cross-competitor replay hash parity, computes overhead %, GB/s, GIOP/s / GFLOP/s, parses `--ptxas-log`, renders Markdown reports, and refuses GPU runs on GPU-less hosts |
| `home-rtx5080-all.sh` | Single-command turnkey RTX 5080 runner (`--check`, `--host-only`, `--mode quick\|confirm`, `--out <json>`, `--report <md>`) |
| `run-rtx5080.sh` | Earlier qualification runner retained for compatibility |
| `cuda-kit.test.js` | Automated host C++17 (`-O2 -Wall -Wextra -Werror -ffp-contract=off`), Rust, shell, and Node verification suite |

### Frozen Sibling Tools on This Branch

- `compiler/cuda-add/` — preserved **untouched**
- `compiler/cuda-row-sum/` — frozen row-sum tool
- `tools/float32-dot/` — frozen IEEE 754 binary32 checked dot-product tool

## The 7 Kernels & Semantic Contracts

1. **Checked `i32` elementwise add (`add_i32`)**
   - Matches `compiler/cuda-add/` & `runtime/tensor/add`: rank 0–4, exact shape match (no broadcasting), max 4,096 elements in strict emitter mode.
   - Pre-op subtraction overflow check in independent CPU oracle; widened `int64_t` range check in device kernel; zero wraparound.
2. **Vectorized checked `i32` elementwise add (`add_i32_vec4`)**
   - 128-bit coalesced `int4` loads (`LDG.E.128` on device, UB-free `memcpy` `Vec4I32` on host) with scalar tail for non-multiples of 4 and unaligned pointer fallback.
   - Checks **all 4 lanes** independently for signed overflow with widened `int64_t` and zero wraparound. **Bit-for-bit identical** to `add_i32` (enforced by matching replay hash).
3. **Checked `i32` row sum (`row_sum_i32`)**
   - Matches `compiler/cuda-row-sum/` & `runtime/tensor/reduce(..., 'sum', { axis: 1 })`: strict left-to-right prefix overflow check on **every** step, even when later terms cancel the overflow.
4. **Checked `f32` ordered non-fused dot product (`dot_f32_batch`)**
   - Matches `tools/float32-dot/` & `runelle/types` reject policy: exact 8-hex-digit IEEE 754 binary32 transport, NaN → `FloatNaN`, ±Infinity → `FloatInfinity`, `-0.0` (`0x80000000`) → `+0.0` (`0x00000000`), subnormals preserved (NO FTZ), operand pre-validation in left-before-right order.
   - Runs sequentially per dot using `__fmul_rn` and `__fadd_rn` (never FMA, never tree-reassociated).
5. **Checked `i32` batched matmul (`matmul_i32`)**
   - Matches `runtime/tensor/matmul`: strict matching rank (2–4), strict matching batch dimensions (no silent broadcasting), matching inner `K`, element & fuel caps (`B*M*N*K <= 1_000_000`), strict deterministic `b-i-j-k` order with checked multiply and checked add per step `k`.
6. **Tiled checked `i32` batched matmul (`matmul_i32_tiled`)**
   - `16×16` shared-memory tiled kernel (`__shared__ int32_t As[16][16], Bs[16][16]`) over a 3D batch grid `((N+15)/16, (M+15)/16, B)`.
   - Zero-masks out-of-bounds loads, keeps every thread participating in every `__syncthreads()`, preserves the exact first fault across tiles, and maintains **strict sequential `k = 0..K-1` accumulation order** with checked `int64_t` multiply & add per `k`. **Bit-for-bit identical** to `matmul_i32`, including canceling-intermediate traps across 16-element tile boundaries.
7. **Checked `f32` batched matmul (`matmul_f32`)**
   - Same strict non-broadcast shape/rank/cap/fuel rules as `matmul_i32`, with `tools/float32-dot` exact ordered non-fused binary32 semantics, operand pre-validation, subnormal preservation, and canonical `+0.0`.

## Competitor & Unchecked Overhead Harness

`bench-rtx5080.js` compares up to 5 implementations on identical LCG inputs, seeds, and shapes, failing immediately if any checked competitor's 64-bit FNV-1a replay hash disagrees:

- `cpu-oracle`: `kit_bench` host C++17 oracle (`-O2 -ffp-contract=off`)
- `cpu-cpp`: standalone `competitors_cpu.cpp` (`g++ -std=c++17 -O3 -march=native -ffp-contract=off`)
- `cpu-rust`: standalone `competitors_cpu.rs` (`rustc -C opt-level=3 -C overflow-checks=on`)
- `cuda-checked`: Runelle strict checked CUDA kernels (GPU hosts only)
- `cuda-unchecked`: raw unchecked CUDA baselines via `--include-unchecked` (wrapping `uint32_t` arithmetic for `i32`; `fmaf()` for `f32` to mirror default `nvcc` FMA contraction), measuring exact checking overhead %, GB/s (algorithmic & wire), and GIOP/s / GFLOP/s (GPU hosts only)

## Turnkey Single-Command RTX 5080 Runbook (Home)

On your Linux/WSL2 host with an RTX 5080, NVIDIA driver supporting CUDA 12.8+, and `nvcc` 12.8+:

```sh
# 1. Verify toolchain & GPU visibility
bash compiler/cuda-kit/home-rtx5080-all.sh --check

# 2. Full confirmation run (all 7 CUDA kernels, PTXAS report, 15 paired trials vs C++/Rust & unchecked CUDA)
bash compiler/cuda-kit/home-rtx5080-all.sh \
  --mode confirm \
  --out rtx5080-confirm.json \
  --report rtx5080-report.md

# Optional quick smoke run (6 paired trials)
bash compiler/cuda-kit/home-rtx5080-all.sh --mode quick --out rtx5080-quick.json --report rtx5080-quick.md
```

Override `CUDA_ARCH` if testing on a different GPU generation (e.g. `CUDA_ARCH=sm_89`).

### Mandatory `nvcc` Flags for Exact Binary32 Semantics

`home-rtx5080-all.sh` compiles with:

```sh
nvcc -std=c++17 -O3 -arch=sm_120 \
  --fmad=false --ftz=false --prec-div=true --prec-sqrt=true \
  --ptxas-options=-v
```

`--ptxas-options=-v` logs are captured, parsed into structured JSON (`ptxas`), and summarized (registers, shared memory, stack frame, spill stores/loads) in `rtx5080-report.md`.

### Standalone Single-Op Emitter CLI

```sh
node compiler/cuda-kit --list-kernels
node compiler/cuda-kit --cpu < request.json
node compiler/cuda-kit --emit-cuda --allow-cuda-source < request.json > op.cu
node compiler/cuda-kit --emit-cuda --allow-cuda-source --kernel add_i32_vec4 < add.json > add_vec4.cu
node compiler/cuda-kit --emit-cuda --allow-cuda-source --kernel matmul_i32_tiled < mm.json > mm_tiled.cu
```

## Verification Commands (GPU-less Host)

```sh
node --test compiler/cuda-add/*.test.js compiler/cuda-row-sum/*.test.js \
  tools/float32-dot/*.test.js compiler/cuda-kit/*.test.js runtime/tensor/tensor.test.js
bash compiler/cuda-kit/home-rtx5080-all.sh --check
bash compiler/cuda-kit/home-rtx5080-all.sh --host-only --mode quick --out /tmp/rtx5080-host.json --report /tmp/rtx5080-host.md
```

## Honest Verification Boundary

| Item | Status on Dev VM | Requires RTX 5080 Hardware |
| --- | --- | --- |
| `compiler/cuda-add`, `cuda-row-sum`, `float32-dot`, `runtime/tensor`, `cuda-kit` JS tests | Verified (host Node 22) | No |
| `oracle.h` + `kit_verify.cu` (7 kernels, unaligned vec4, tails, cross-tile cancel traps, guard sentinels) | Verified (`g++ -O2 -Wall -Wextra -Werror -ffp-contract=off`) | Re-verify on `sm_120` |
| `competitors_cpu.cpp` (`-O3 -march=native -ffp-contract=off`) & `competitors_cpu.rs` (`-C opt-level=3 -C overflow-checks=on`) replay hash parity | Verified (host CPU only) | No |
| `home-rtx5080-all.sh --check`, GPU-less exit-2 refusal, and `--host-only` JSON/MD report (`gpuVerified: false`) | Verified | No |
| `nvcc -arch=sm_120 --ptxas-options=-v` compilation, registers/smem/spills | **UNVERIFIED** (no `nvcc`) | **Yes** |
| CUDA kernel execution, checked-vs-unchecked overhead %, GB/s, GIOP/s / GFLOP/s, VRAM, GPU timings | **UNVERIFIED** (no GPU) | **Yes** |
