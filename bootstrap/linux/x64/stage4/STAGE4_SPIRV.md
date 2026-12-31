# Pure-Runelle Native Vulkan SPIR-V 1.0 Backend (`runellec-spirv.runelle`)

`bootstrap/linux/x64/stage4/runellec-spirv.runelle` is a self-contained pure Stage-4 Runelle compiler that emits native **Vulkan SPIR-V 1.0 binary compute shaders (`.spv`, magic `0x07230203`, version `0x00010000`)** directly from Runelle GPU kernel source — with zero `glslang`, zero LLVM, zero Rust, and zero JavaScript.

It compiles natively with **both** `rc4_3` (baseline Stage-4 compiler) and `rc4opt_3` (optimizing Stage-4 compiler) under poisoned `node`/`rustc`/`as` shims, emitting byte-identical `.spv` binaries for both compilers and for Standard vs. Spell syntax.

## Design Highlights

- **Single capability (`OpCapability Shader`)**: Zero dependency on `Int64` or `Int8` extensions, targeting the broadest Vulkan 1.0+ device baseline (NVIDIA, AMD, Intel, MoltenVK, Lavapipe, SwiftShader).
- **Exact checked 32-bit integer arithmetic**: Signed add/sub overflow checks use 32-bit sign-change tests (`((a^s)&(b^s)) < 0`, `((a^b)&(a^d)) < 0`); signed multiplication uses core SPIR-V 1.0 `OpSMulExtended` checking `hi != (lo >> 31)`.
- **Strict RN FP32 discipline**: Every FP32 `OpFAdd`, `OpFSub`, `OpFMul`, `OpFDiv`, and `GLSL.std.450 Sqrt` result carries `OpDecorate %id NoContraction` (no FMA contraction). Special-value (`NaN`/`Inf`/`-0.0`) checks operate on raw IEEE 754 bit patterns via `OpBitcast`.
- **SPIR-V 1.0 SSBO layout**: Storage buffers use `Uniform` storage class with `BufferBlock` decoration, `ArrayStride` (`4` for scalar arrays, `16` for `Lane`), and explicit member `Offset` (`0, 4, 8, 12`).
- **Textbook structured control flow**: All branches and loops emit `OpSelectionMerge` / `OpLoopMerge` immediately before their terminating branch instruction. General `@gpu` kernels encode `return`, `break`, `continue`, and fault traps (`overflow`, `fuel`, `div0`, `bounds`, `geis`) through a function-local `%v_flow` state machine so arbitrary nested control flow remains 100% valid SPIR-V 1.0.

## CLI Usage

```sh
runellec-spirv [--local-size N] [-o out.spv] [input.runelle | -]
```

- `--local-size N`: sets `LocalSize N 1 1` for 1D kernels (default `64`, range `1..256`). `fwht256_f32` always uses `LocalSize 256 1 1`.
- `-o out.spv`: writes raw `.spv` bytes to file (otherwise writes raw binary bytes to stdout).
- Exits `2` on invalid flags, unsupported syntax, duplicate kernel names, parameter mismatches, empty general kernel bodies, immutable/undefined assignments, or dangling `@gpu` annotations.

## Descriptor Set 0 Buffer Layout

Within a module, descriptor bindings are assigned sequentially in `DescriptorSet 0` (`Binding 0, 1, ...`) and annotated with `OpName` (`"<kernel>.<role>"`). Single-kernel modules always begin at binding `0`.

| Kernel | `LocalSize` | Bindings (`set = 0`) | Output |
| --- | --- | --- | --- |
| `add_i32` | `64 x 1 x 1` | `params(u32[count])`, `a(i32[])`, `b(i32[])`, `out(Lane[])` | `LaneI32` |
| `mul_i32` | `64 x 1 x 1` | `params(u32[count])`, `a(i32[])`, `b(i32[])`, `out(Lane[])` | `LaneI32` |
| `row_sum_i32` | `64 x 1 x 1` | `params(u32[rows, cols])`, `data(i32[])`, `out(Lane[])` | `LaneI32` |
| `matmul_f32` | `64 x 1 x 1` | `params(u32[batches, m, k, n])`, `a(u32[])`, `b(u32[])`, `out(Lane[])` | `LaneF32` |
| `rmsnorm_f32` | `64 x 1 x 1` | `params(u32[rows, cols, eps_bits])`, `x(u32[])`, `weight(u32[])`, `out(Lane[])` | `LaneF32` |
| `q8_matvec_f32` | `64 x 1 x 1` | `params(u32[rows, cols])`, `w_q8_packed(u32[])`, `scales(u32[])`, `x(u32[])`, `out(Lane[])` | `LaneF32` |
| `fwht256_f32` | `256 x 1 x 1` | `params(u32[rows])`, `x(u32[])`, `out(Lane[])` | `LaneF32` |
| General `@gpu` | `64 x 1 x 1` | `params(u32[count, fuel, scalars...])`, `<ptr params>(i32[])`, `out(Lane[])` | `LaneI32` |

In `q8_matvec_f32`, weights are packed 4 signed `int8` bytes little-endian per `u32` word so no `Int8` storage capability is required.

In `fwht256_f32`, each workgroup executes one 256-element row using `Workgroup` shared arrays (`s_buf[256]`, `s_st[256]`, `s_ctrl[2]`) and `OpControlBarrier(Workgroup, Workgroup, AcquireRelease | WorkgroupMemory)`, scaling by exact `1/sqrt(256) = 0.0625f` (`0x3d800000`). Input and butterfly faults are scanned deterministically in ascending index order by invocation 0 and broadcast row-atomically.

## Verification

`tests/spirv-and-cuda-async.test.js` runs:
- `rc4_3` / `rc4opt_3` native compilation under poisoned `node`/`rustc`/`as` shims and byte-identical `.spv` parity (`runA === runB === opt`, Standard === Spell).
- Strict SPIR-V 1.0 binary structural validation (header, Section 2.4 ordering, SSA ID bounds, block terminators, `OpLoopMerge`/`OpSelectionMerge` placement, `BufferBlock`/`ArrayStride`/`Offset`/`NoContraction` decorations, and optional `spirv-val` when installed).
- Offline binary SPIR-V 1.0 SSA instruction interpreter/simulator verifying all 7 library kernels (including multi-invocation workgroup barriers for `fwht256_f32`) plus general `@gpu` kernels and all fault modes (`OVERFLOW`, `FLOAT_NAN`, `FLOAT_INF`, `FUEL_EXHAUSTED`, `DIV_ZERO`, `BOUNDS`, `GEIS`).
- Pure-Runelle PTX 8.0+ 14-kernel parity (including `aq4_matvec_f32` and `fwht256_f32`) and C++17 host oracle self-test (`verify_ptx_driver.cu`).
- Dynamic CUDA 12/13.0+ async stream, pinned host RAM, async copy, and CUDA Graph verification via mock `libcuda.so.1` (`runtime-stage4-cuda.c`, 25 exported symbols, exit-2 UAF/cross-kind traps).
