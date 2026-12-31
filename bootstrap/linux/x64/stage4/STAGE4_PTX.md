# Pure-Runelle Native PTX 8.0+ Backend (`runellec-ptx.runelle`)

`bootstrap/linux/x64/stage4/runellec-ptx.runelle` is a self-contained pure Stage-4 Runelle compiler that compiles both **10 built-in checked GPU library kernels** and **arbitrary user-written `@gpu` Runelle kernel bodies** directly to **NVIDIA PTX 8.0+** — with zero JavaScript, zero Rust, zero LLVM, and zero GNU `as`.

It compiles natively with **both** `rc4_3` (baseline Stage-4 compiler) and `rc4opt_3` (optimizing Stage-4 compiler) under poisoned `node`/`rustc`/`as` shims, producing byte-identical PTX output.

## CLI Usage

```sh
runellec-ptx [--arch sm_75|sm_80|sm_89|sm_120] [input.runelle | -]
```

- `--arch` selects `.target sm_XX` (default: `sm_120` for Blackwell RTX 5080 / CUDA 12.8+).
- Accepts input from a file path or standard input (`-` or omitted).
- Exits `2` on unsupported architectures, syntax errors, duplicate kernel definitions, parameter count/type mismatches, empty general kernel bodies, immutable/undefined assignments, or dangling `@gpu` annotations.

## Dual Syntax Support

Standard syntax and Spell syntax emit **byte-identical PTX** for both built-in library kernels and general compiled `@gpu` kernels:

```runelle
program
@gpu kernel fn user_affine_div(a: *const i32, n: Int, denom: Int, scale: Int) -> Int {
  let id = tid()
  geis scale > 0
  let x = load_i32(a, id, n)
  let scaled = x * scale
  if id >= 0 && (x & 1) == 0 {
    return (scaled / denom) + ((x << 1) ^ 3) - (scaled % denom)
  } else {
    return (scaled / denom) - (x >> 1)
  }
}
```

```runelle
system
@gpu incantation art user_affine_div(a: *const i32, n: Int, denom: Int, scale: Int) -> Int {
  bind id = tid()
  geis scale > 0
  bind x = load_i32(a, id, n)
  bind scaled = x * scale
  if id >= 0 && (x & 1) == 0 {
    return (scaled / denom) + ((x << 1) ^ 3) - (scaled % denom)
  } else {
    return (scaled / denom) - (x >> 1)
  }
}
```

## 10 Built-In Checked Kernels & ABI (`compiler/cuda-kit/oracle.h`)

All kernels target `.version 8.0` and `.address_size 64`, exporting `.visible .entry runelle_<name>(...)` and writing explicit 16-byte result lanes:

| # | Kernel | Output Struct | Semantics |
| --- | --- | --- | --- |
| 1 | `runelle_add_i32` | `LaneI32` | Widened `s64` add checked against `[INT32_MIN, INT32_MAX]`; fault index = `idx` |
| 2 | `runelle_mul_i32` | `LaneI32` | Exact `mul.wide.s32` checked against `[INT32_MIN, INT32_MAX]`; fault index = `idx` |
| 3 | `runelle_row_sum_i32` | `LaneI32` | Left-to-right sequential prefix sum with widened `s64` overflow checks; fault index = `col` |
| 4 | `runelle_matmul_i32` | `LaneI32` | Deterministic batched `b-i-j-k` matmul checking every `mul.wide.s32` and `add.s64`; fault index = `p` |
| 5 | `runelle_matmul_f32` | `LaneF32` | Two-pass input validation (`NaN`/`Inf` precedence), strict non-fused `mul.rn.f32`/`add.rn.f32` (zero fused multiply-add, zero flush-to-zero), `-0.0 -> +0.0` canonicalization |
| 6 | `runelle_add_i32_vec4` | `LaneI32` | Coalesced 128-bit `ld.global.v4.s32` / `st.global.v4.s32` checked add (16-byte aligned fast path + scalar tail/unaligned fallback) |
| 7 | `runelle_matmul_f32_tiled` | `LaneF32` | `16x16` `.shared` tiled batched matmul with `bar.sync 0`, strict non-fused `mul.rn.f32`/`add.rn.f32`, input `NaN`/`Inf` precedence matching `oracle_matmul_f32_tiled` |
| 8 | `runelle_rmsnorm_f32` | `LaneF32` | Strict RN FP32 RMSNorm (`mul.rn.f32`/`add.rn.f32`/`div.rn.f32`/`sqrt.rn.f32`), row-atomic `NaN`/`Inf` fault reporting |
| 9 | `runelle_softmax_f32` | `LaneF32` | Max-shifted strict RN FP32 softmax with Cody-Waite range reduction + degree-7 Horner minimax `exp` (`max_ulp <= 1`, bit-identical across CPU oracle and `sm_75`..`sm_120`) |
| 10 | `runelle_q8_matvec_f32` | `LaneF32` | Checked `int8` (`ld.global.s8`) quantized matvec with per-row FP32 scale & strict RN accumulation |

## General Checked `@gpu` Kernel Compiler

Any non-library `[@gpu] kernel fn <name>(<params>) -> Int { <body> }` (or `incantation art`) is compiled directly into PTX 8.0+ with the uniform ABI:

```ptx
.visible .entry runelle_<name>(
  .param .u32 __r_count,
  .param .u32 __r_fuel,
  <user params: .s32 / .u32 / .u64 ptr>,
  .param .u64 __r_out
)
```

Supported constructs:
- Bindings & mutation: `let` / `let mut` / `bind` / `bind mut` / `set` / `=` (immutable assignment rejected with exit `2`)
- Checked `i32` arithmetic: `+`, `-`, `*`, unary `-` (64-bit widening -> `STATUS_OVERFLOW`), `/`, `%` (`div0` and `INT32_MIN / -1` or `% -1` -> `STATUS_DIV_ZERO`), shifts `<<`, `>>` (`0 <= shift < 32`, else `STATUS_OVERFLOW`), bitwise `&`, `|`, `^`, `~`, comparisons, short-circuit `&&` / `||`, `!`
- Control flow: `if` / `else if` / `else`, `while` loops with explicit per-iteration fuel budget (`STATUS_FUEL_EXHAUSTED`), `break`, `continue`, lexical block shadowing, `return <expr>`
- Built-ins: `tid()`, bounds-checked `load_i32(ptr, idx, len)` (`STATUS_BOUNDS`, `fault_index = idx`), and `geis <cond>` (`STATUS_GEIS`)

## Lane Layouts & Status Codes

- `LaneI32` (16 bytes): `+0` `value` (`s32`), `+4` `status` (`s32`), `+8` `fault_index` (`s32`), `+12` `pad` (`s32`, always `0`).
- `LaneF32` (16 bytes): `+0` `bits` (`b32`), `+4` `status` (`s32`), `+8` `fault_index` (`s32`), `+12` `pad` (`s32`, always `0`).
- Status codes (non-overlapping extension of `compiler/cuda-kit/oracle.h` `0..9`):
  - `0` = `STATUS_UNWRITTEN`, `1` = `STATUS_OK`, `2` = `STATUS_OVERFLOW`, `3` = `STATUS_FLOAT_NAN`, `4` = `STATUS_FLOAT_INF`, `9` = `STATUS_FUEL_EXHAUSTED`, `10` = `STATUS_DIV_ZERO`, `11` = `STATUS_BOUNDS`, `12` = `STATUS_GEIS`.

## Hardware & Offline Verification

On a host with CUDA (`ptxas`, `nvcc`, NVIDIA driver — compatible with CUDA 12/13.0+ via `cuDevicePrimaryCtxRetain`/`cuDevicePrimaryCtxRelease`):

```sh
# Unified 12-kernel verification (5 core + 5 AI/ML + 2 user-written @gpu):
bash compiler/cuda-kit/home-rtx5080-all.sh --verify-pure-ptx

# Or invoke verify_ptx_driver.cu directly:
runellec-ptx --arch sm_120 kernels.runelle > runelle_kernels.ptx
ptxas -arch=sm_120 -v runelle_kernels.ptx -o runelle_kernels.cubin
nvcc -std=c++17 -O2 -Xcompiler -Wall,-Wextra,-ffp-contract=off \
  compiler/cuda-kit/verify_ptx_driver.cu -lcuda -o verify_ptx_driver
./verify_ptx_driver runelle_kernels.ptx
```

On GPU-less hosts where `ptxas` is unavailable:
- `g++ -std=c++17 -O2 -Wall -Wextra -Werror -ffp-contract=off -DRUNELLE_HOST_TEST -DRUNELLE_HOST_ORACLE_TEST -x c++ compiler/cuda-kit/verify_ptx_driver.cu -o verify_ptx_oracles && ./verify_ptx_oracles` verifies all C++17 host oracles cleanly.
- `tests/runellec-ptx.test.js` validates `rc4_3`/`rc4opt_3` byte-identical emission, Standard === Spell parity, strict PTX 8.0 structural validation, and an offline semantic PTX ISA simulator covering all 12 kernels and fault injections while honestly reporting `ptxasVerified: false`.
