# Pure-Runelle Native PTX 8.0+ Backend (`runellec-ptx.runelle`)

`bootstrap/linux/x64/stage4/runellec-ptx.runelle` is a self-contained pure Stage-4 Runelle compiler that parses Runelle GPU kernel declarations and emits **NVIDIA PTX 8.0+** directly — with zero JavaScript, zero Rust, zero LLVM, and zero GNU `as`.

It compiles natively with **both** `rc4_3` (baseline Stage-4 compiler) and `rc4opt_3` (optimizing Stage-4 compiler) under poisoned `node`/`rustc`/`as` shims, producing byte-identical PTX output.

## CLI Usage

```sh
runellec-ptx [--arch sm_75|sm_80|sm_89|sm_120] [input.runelle | -]
```

- `--arch` selects `.target sm_XX` (default: `sm_120` for Blackwell RTX 5080 / CUDA 12.8+).
- Accepts input from a file path or standard input (`-` or omitted).
- Exits `2` on unsupported architectures, syntax errors, duplicate kernel definitions, parameter count mismatches, or unknown kernels.

## Dual Syntax Support

Standard syntax:

```runelle
program
kernel fn add_i32(count: u32, a: *const i32, b: *const i32, out: *mut LaneI32) -> i32 {
  // checked elementwise add
}
```

Spell syntax:

```runelle
system
incantation art add_i32(count: u32, a: *const i32, b: *const i32, out: *mut LaneI32) -> i32 {
  // checked elementwise add
}
```

Both forms emit byte-identical PTX.

## Emitted Kernels & ABI (`compiler/cuda-kit/oracle.h`)

All kernels target `.version 8.0` and `.address_size 64`, exporting `.visible .entry runelle_<name>(...)` and writing explicit 16-byte result lanes:

| Kernel | Output Struct | Semantics |
| --- | --- | --- |
| `runelle_add_i32` | `LaneI32` | Widened `s64` add checked against `[INT32_MIN, INT32_MAX]`; fault index = `idx` |
| `runelle_mul_i32` | `LaneI32` | Exact `mul.wide.s32` checked against `[INT32_MIN, INT32_MAX]`; fault index = `idx` |
| `runelle_row_sum_i32` | `LaneI32` | Left-to-right sequential prefix sum with widened `s64` overflow checks; fault index = `col` |
| `runelle_matmul_i32` | `LaneI32` | Deterministic batched `b-i-j-k` matmul checking every `mul.wide.s32` and `add.s64`; fault index = `p` |
| `runelle_matmul_f32` | `LaneF32` | Two-pass input validation (`NaN`/`Inf` precedence), strict non-fused `mul.rn.f32`/`add.rn.f32` (zero fused multiply-add, zero flush-to-zero), `-0.0 -> +0.0` canonicalization |

Struct layouts match `compiler/cuda-kit/oracle.h`:

- `LaneI32` (16 bytes): `+0` `value` (`s32`), `+4` `status` (`s32`), `+8` `fault_index` (`s32`), `+12` `pad` (`s32`, always `0`).
- `LaneF32` (16 bytes): `+0` `bits` (`b32`), `+4` `status` (`s32`), `+8` `fault_index` (`s32`), `+12` `pad` (`s32`, always `0`).
- Status codes: `1` = `STATUS_OK`, `2` = `STATUS_OVERFLOW`, `3` = `STATUS_FLOAT_NAN`, `4` = `STATUS_FLOAT_INF`.

## Hardware Verification

On a host with CUDA (`ptxas`, `nvcc`, NVIDIA driver):

```sh
# Standalone verification via CUDA Driver API (cuModuleLoadDataEx):
runellec-ptx --arch sm_120 kernels.runelle > runelle_kernels.ptx
ptxas -arch=sm_120 runelle_kernels.ptx -o runelle_kernels.cubin
nvcc -std=c++17 -O2 compiler/cuda-kit/verify_ptx_driver.cu -lcuda -o verify_ptx_driver
./verify_ptx_driver runelle_kernels.ptx

# Or via the unified runner:
bash compiler/cuda-kit/home-rtx5080-all.sh --verify-pure-ptx
```

On GPU-less hosts where `ptxas` is unavailable, `tests/runellec-ptx.test.js` validates `rc4_3`/`rc4opt_3` byte-identical emission, Standard === Spell parity, strict PTX 8.0 structural validation, and a semantic instruction simulator covering `INT_MIN`/`INT_MAX`/overflow/`NaN`/`Inf`/`-0.0`/non-fused rounding while honestly reporting `ptxasVerified: false`.
