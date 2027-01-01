# Direct Stage-6 compute targets

Build the current self-hosted compiler from this checkout. Set RC to the
absolute path of the resulting rc6_3. Older release binaries lack these
flags. From the repository root, compile the same checked function for
three different execution environments.

```sh
set -eu
src=tools/stage6/ptx-kit/score.runelle
out=$(mktemp -d)
"$RC" --target wasm32 "$src" -o "$out/score.wasm"
"$RC" --target spirv "$src" -o "$out/score.spv"
"$RC" --target ptx "$src" -o "$out/score.ptx"
node -e 'const b=require("fs").readFileSync(process.argv[1]); const m=new WebAssembly.Module(b); console.log(new WebAssembly.Instance(m).exports.score(-7n,3n,1n,3n))' "$out/score.wasm"
cmp "$out/score.ptx" tools/stage6/ptx-kit/score.ptx
```

Expect -6n. For a fresh Linux x64 bootstrap and differential checks run
`node --test tests/stage6-backends-emit.test.js` without a cached
/tmp/rc6_shared compiler. The suite also covers the separate standard
library Wasm and GPU builder APIs. Those APIs construct artifacts through
explicit calls. These flags consume the source program's optimized SSA
before the compiler resets each function arena. Native register allocation,
native startup, relocations and object writers are bypassed. The default
target remains x64-elf.

## Admission

A single translation unit is required. Unsupported operations fail with exit
2 before writing output. Imports, external functions, services, RMI and
--emit-exe are excluded. The restrictions below apply to surviving lowered
operations. Unused declarations or folded expressions may disappear.

| Target | Accepted computation | Limits |
| --- | --- | --- |
| wasm32 | Scalar i32, i64, u64, Bool, f32, f64, direct calls, recursion, branches, loops, mutable locals, checked integer operations and geis | Import-free module. No heap, host I/O, SIMD, indirect calls, multi-value aggregate ABI, float-to-integer or u64-to-float conversion |
| ptx | One exported i64 function with 1–16 i64 arguments. Signed arithmetic, comparisons, bits, shifts, geis, branches and loops | PTX 8.7 sm_120, up to 4096 virtual registers. No helper calls or general runtime |
| spirv | Same input and result types. Straight-line signed arithmetic, bitwise AND/OR/XOR/complement, negation and comparison-based geis | Vulkan 1.0 SPIR-V, shaderInt64 required. No general branches, loops, shifts or calls |

Wasm exports main when defined and explicitly exported functions. It has
no automatic start. Pass BigInt for 64-bit integers and 0 or 1 for Bool.
Interpret unsigned 64-bit results with BigInt.asUintN(64, value). Contract
violations and checked arithmetic failures trap. Wasm loses the native
exit-code distinction. Floating operations follow Wasm scalar semantics.
Host recursion and module limits apply. Control flow uses a local program
counter and a structured dispatcher loop.

## GPU dispatch contract

One invocation computes one row. Supply separate, aligned, sufficiently
sized buffers. Each input row is a contiguous array of signed 64-bit words
in declaration order. Each output row is two signed 64-bit words holding
value and status. Success returns status 0. The first failed geis returns
2 and arithmetic failure returns 3, both with zero value. Signed division
and remainder reject zero and minimum divided by negative one. No host
launch or data transfer occurs in the compiler.

- PTX entry runelle_map takes input address, output address and u32 row
  count. Launch in one dimension. The caller must enforce allocation sizes
  and terminating loops. See the [RTX 5080 kit](../tools/stage6/ptx-kit/README.md).
- Vulkan entry main uses local size (1,1,1), descriptor set zero, storage
  bindings 0 and 1 for input and output. Dispatch X equal to the row count
  with Y and Z equal to one. Range checks use descriptor lengths. Arithmetic
  after a fault uses safe divisors and preserves the first failure. See
  the [Vulkan kit](../tools/stage6/spirv-kit/README.md).

Offline assembly and validation require CUDA 12.8+ ptxas and Khronos tools.

```sh
ptxas -arch=sm_120 "$out/score.ptx" -o "$out/score.cubin"
spirv-val --target-env vulkan1.0 "$out/score.spv"
```

Record software Vulkan separately from physical GPU results. The kits
are correctness checks and collect no performance data.
