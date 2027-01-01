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

Expect -6n. With the matching native CLI and compiler installed together,
`runelle2 check score.runelle --target wasm32` validates by compiling.
`runelle2 build score.runelle --target wasm32` produces score.wasm.
The other build targets use .ptx and .spv. Use -o to choose the path.
These build commands leave execution to the corresponding runtime.

For a fresh Linux x64 bootstrap and differential checks run
`node --test tests/stage6-backends-emit.test.js` without a cached
/tmp/rc6_shared compiler. The suite also covers the separate standard
library Wasm and GPU builder APIs. Those APIs construct artifacts through
explicit calls. These flags consume the source program's optimized SSA
before the compiler resets each function arena. Native register allocation,
native startup, relocations and object writers are bypassed. The default
target remains x64-elf.

## Admission

A single translation unit is required. Unsupported operations fail with exit
2 before writing output. Except for the single opt-in Wasm input declaration,
imports, external functions, services, RMI and
--emit-exe are excluded. The restrictions below apply to surviving lowered
operations. Unused declarations or folded expressions may disappear.

| Target | Accepted computation | Limits |
| --- | --- | --- |
| wasm32 | Scalar i32, i64, u64, Bool, f32, f64, direct calls, recursion, branches, loops, mutable locals, checked integer operations, geis and bounded ptr_* memory | Import-free by default. Optional read-only input and guest arena. No host allocator, general I/O, SIMD, indirect calls, multi-value aggregate ABI, float-to-integer or u64-to-float conversion |
| ptx | One exported function with 1–16 arguments. i64 arithmetic, comparisons, bits, shifts, geis, branches and loops. Straight-line floating arithmetic with explicit f32 and f64 casts | PTX 8.7 sm_120, up to 4096 virtual registers. Typed private calls as described below. No general runtime |
| spirv | One export with 1–16 inputs. Straight-line f32 or f64 add/subtract/multiply and explicit widening. For i64, signed arithmetic, bitwise AND/OR/XOR/complement, negation, comparison-based geis, structured if/else and while | Vulkan 1.0 SPIR-V, shaderInt64 required. Final return or terminal top-level if/else with explicit returns in both arms. An i64 if arm can end in return or a loop exit. No bare break or continue, short-circuit conditions, shifts, floating division, float control flow or general calls |

Wasm exports main when defined and explicitly exported functions. It has
no automatic start. Pass BigInt for 64-bit integers and 0 or 1 for Bool.
Interpret unsigned 64-bit results with BigInt.asUintN(64, value). Contract
violations and checked arithmetic failures trap. Wasm loses the native
exit-code distinction. Floating operations follow Wasm scalar semantics.
Host recursion and module limits apply. Control flow uses a local program
counter and a structured dispatcher loop.

### Wasm buffers

Existing ptr_get8, ptr_get64, ptr_getf64 and corresponding setters use a
module-owned 65,536-byte memory exported as `memory`. The first argument
is a byte offset. Index and length count elements. A 64-bit element uses
eight little-endian bytes. Explicit unsigned bounds checks precede address
narrowing, then Wasm enforces the full access width. Failed stores leave
the destination unchanged. There is no automatic allocation or growth. A user
export named memory conflicts with this export and is refused. Scalar-only
modules omit memory. Run `node tools/stage6/wasm-kit/check.js "$RC"`.

See the [Wasm capability tests](../tools/stage6/wasm-kit/README.md) for
host access refusals and the optional binary64 AXPY grant. A grant permits
only the pinned function with three disjoint buffers of 1–2730 elements.
The adapter checks all staged results before copying to the caller.
The separate arena.runelle module implements 64 fixed heap slots within
one page. Neither that module nor AXPY imports any host functions.

Only `--target wasm32 --wasm-input` permits the exact declaration
`extern fn input_at(index:i64) -> i64`. The compiler emits one function
import, `runelle.input_at`. The embedding host decides whether to supply
it. The pinned prefixSums adapter uses this grant and a reusable arena
block for up to 4,096 checked prefix results. It commits only on success.
The separate withHeap adapter owns a pinned arena instance and supplies
only a frozen subrange to a second pinned weighted-sum module via input_at.
It revokes range tokens on release and closes the heap at synchronous scope
exit. See the Wasm kit for ownership and trap handling. The runelle2
wrapper rejects runtime objects, link objects and RMI for compute builds.
On compiler exit 2 it prints a profile reminder for the selected target.
The reminder does not identify a particular failing token.

## GPU dispatch contract

Both GPU targets specialize direct, typed calls to earlier private functions
inside the entry, including i64 branches and loops. Each helper takes 1–16
parameters and returns a single value, all the same type. Arguments must
match exactly. The body must lower to 1–8 sequential binary operations
followed by a return of the last result. Operations may reuse parameters
and previous results, including earlier helpers expanded into that budget.

| Type | Allowed helper operations |
| --- | --- |
| i64 | checked add, subtract, multiply, divide, remainder, bitwise AND, OR and XOR |
| f32 or f64 | add, subtract and multiply with separate rounding |

The compiler validates dense operand numbering before saving a template.
It evaluates arguments once, then expands the template before optimization,
including at -O0. Checked arithmetic stays observable even for discarded
results. No runtime device call stack is required. Recursive and forward
calls, literal constants, branches, memory access and effects inside helpers
are outside this profile. The entry still has its target-specific limits.

For a complete reduction, compile `tools/stage6/ptx-kit/tensor.runelle`.
Rows hold three signed coordinates and a logical count. A checked loop
computes the squared norm of the first 0–3 coordinates. The reusable
`R6GpuTensor` in gpu-layout.h describes dense storage dimensions and live
bindings. Check the entry width, launch capacity, allocation identity and
extents with `r6_gpu_tensor_ok` before launch. The Vulkan adapter checks
descriptor and workgroup limits and requires an exact input row extent.
PTX accepts a shorter active prefix and checks the loaded function's
thread limit and device grid size. The trusted host supplies entry metadata
for each pinned fixture. There is no arbitrary shader loader in the kit.

In an i64 kernel, `ptr_get64(base,index,count)` reads one immutable
word from this invocation's input row. The base is a literal u64 byte
offset divisible by eight and strictly inside the row. The token can
contain at most 21 characters including separators and suffix, so no
hexadecimal or decimal offset can wrap during lexing. The compiler
rejects dynamic, unaligned or out-of-row bases before optimization.

Index and count are signed i64 values in words. At runtime require
`0 <= index < count <= arity - base/8`. Failure returns status 2
unless an earlier fault takes priority. PTX checks before addressing
and Vulkan substitutes index zero before narrowing and adding the
word displacement. No device addresses, scatter or cross-row loads
are available. Wasm addresses module memory. Copy the row into offset
zero in little-endian order to compare calls with valid extents.
A Wasm host must check logical row extents separately.

### Runtime-sized reductions

[window.runelle](../tools/stage6/ptx-kit/window.runelle) computes an
ordered dot product over two runtime-selected windows of one immutable
signal. Use the same module for all 650 legal triples. The storage stride
is always 14 words on the GPU. The first eleven are data and the final
three are `left`, `right` and `n`. A zero-length window can start at 11.
Both windows may read the same words.

The guards establish `0 <= n <= 11` before computing `last = 11 - n`.
Both starts must lie in `[0,last]`. For each loop iteration, `0 <= k < n`
therefore implies `0 <= start + k <= 10`. The kernel also retains both
checked loads with extent 11. This excludes the three control words.
Invalid ranges have status 2 before the first load. The first overflowing
signed i64 product or partial sum has status 3. Later cancellation cannot
restore success. Empty windows return zero with status 0.

```sh
src=tools/stage6/ptx-kit/window.runelle
for target in wasm32 ptx spirv; do
  runelle2 check "$src" --target "$target"
  runelle2 build "$src" --target "$target" -o "window.$target"
done
```

The [Wasm adapter](../tools/stage6/wasm-kit/README.md) also allows
shorter logical signals. The raw Wasm caller must stage samples at byte
offset zero in little-endian order. Wasm reports both failures as traps.

### Matrix rows and dispatch

The [matrix kernel](../tools/stage6/ptx-kit/matrix.runelle) uses offsets
0 and 48, two lengths of six and a loop over the shared dimension. For
each pair of row-major matrices supply four 14-word rows with the same
12 entries and successive coordinate pairs (0,0), (0,1), (1,0), (1,1).
Each product and addition is checked in source order. This small matrix
fixture exercises ordinary code generation without a dedicated matrix
opcode or a shared mutable output array.

One invocation computes one row. Supply separate, aligned, sufficiently
sized buffers. Each input row is a contiguous array of 64-bit words
in declaration order. Each output row is two signed 64-bit words holding
value bits and status. For i64, success returns status 0. The first failed geis returns
2 and arithmetic failure returns 3, both with zero value. Signed division
and remainder reject zero and minimum divided by negative one. No host
launch or data transfer occurs in the compiler.

Both test launchers use [gpu-layout.h](../tools/stage6/gpu-layout.h).
Before dispatch, verify whole rows, 8-byte alignment, live allocation
bounds, distinct backing allocations, arity and capacity. The Vulkan
input descriptor covers the active rows exactly. CUDA supplies the active
count separately. Use dedicated allocations without imported aliases.
The launchers also validate subranges of those allocations before deriving
addresses. `r6_gpu_slice` restricts a child view to whole rows within its
parent and preserves allocation identity. These checks live in the host launchers. Raw device addresses carry no
ownership metadata. The compiler supports row maps only, with no arbitrary
indexing into adjacent rows, scatter writes or shared mutable arrays.

- PTX entry runelle_map takes input address, output address and u32 row
  count. Launch in one dimension. The caller must enforce allocation sizes
  and terminating loops. See the [RTX 5080 kit](../tools/stage6/ptx-kit/README.md).
- For PTX f32/f64 parameters and result, use raw IEEE bits.
  f32 occupies the low half of each word with zero high output bits.
  Supported operations include add, subtract, multiply, divide and negation.
  Rounding is nearest-even without contraction. Division by zero follows
  IEEE floating arithmetic. Status remains zero. The kit checks exact bits
  (zero ULP tolerance) including signed zeros, subnormals and infinities.
  NaN payloads are unspecified. Float comparisons, branches and implicit casts
  remain unsupported.
- Vulkan entry main uses local size (1,1,1), descriptor set zero, storage
  bindings 0 and 1 for input and output. Dispatch X equal to the row count
  with Y and Z equal to one. Range checks use descriptor lengths. Arithmetic
  after a fault uses safe divisors and preserves the first failure.
  Each invocation has 4,096 loop body entries shared by nested loops.
  An additional requested entry returns value zero and status 4.
  Terminal break and continue in an if/else arm target the nearest loop.
  The compiler rejects bare loop exits and exits followed by operations
  in the same arm. The original straight-line score shader keeps its byte digest. See
  the [Vulkan kit](../tools/stage6/spirv-kit/README.md).

- Vulkan f32 and f64 use the same bit layout as PTX with status zero.
  The compiler decorates each floating operation with NoContraction.
  Require shaderInt64 for storage and shaderFloat64 for double precision.
  The fixtures check exact finite normal results, including a case sensitive
  to contraction. Vulkan 1.0 offers no portable guarantee here for denormal
  preservation, signed zeros, NaN payloads or a uniform rounding mode.

### Explicit mixed precision

Compile `tools/stage6/ptx-kit/mixed.runelle` on all three targets.
The first two words hold f32 operands. The product rounds at f32 before
the explicit `f64(...)` conversion. Bias, correction and output are f64.
Both GPU profiles require an explicit conversion for each width change.
They reject mixed signatures with no surviving conversion. PTX uses
`cvt.rn.f32.f64` for narrowing. Vulkan 1.0 rejects narrowing because
this profile cannot enforce round-to-nearest across implementations.
A conversion diagnostic refers to the lowering location, which may fall
at the end of the function. A profile hint alone cannot locate a token.

Offline assembly and validation require CUDA 12.8+ ptxas and Khronos tools.

```sh
ptxas -arch=sm_120 "$out/score.ptx" -o "$out/score.cubin"
spirv-val --target-env vulkan1.0 "$out/score.spv"
```

Record software Vulkan separately from physical GPU results. The kits
are correctness checks and collect no performance data.
