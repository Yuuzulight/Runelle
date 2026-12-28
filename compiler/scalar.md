# Phase 4/5 scalar prototype

Only Phase 3 pure program syntax accepted by runelle/pure.js is supported.
Jobs, effects, contracts and unknown operations fail closed. The checked JS
frontend, lowering, verifier, encoder and driver are stage 0. Node 24 x64,
the local filesystem, Windows, MSVC link.exe and SDK kernel32.lib are trusted.
Default discovery uses BuildTools and Windows Kits 10 under Program Files (x86).
RUNELLE_LINK and RUNELLE_KERNEL32 can select trusted absolute paths.
The CLI creates a temporary COFF object and PE console executable, runs it
and removes both. No assembler, Rust or C compiler participates. This runs
native code with the caller's privileges. Use trusted inputs and tools.

Run `powershell -NoProfile -ExecutionPolicy Bypass -File compiler/verify.ps1 -NativeOnly`
from the repository root. This serial offline lane checks at least 4 GiB free
and CPU load at most 80 percent before each script. It runs scalar.test.js
under Node permissions for malformed IR and object checks, then verify-native.js
with only Windows System32 on PATH. Stage 0 still needs Node, link.exe and
kernel32.lib as above. No Rust or Wasm toolchain is needed.

Each valid fixture is interpreted and independently compiled, linked and
executed twice in fresh directories. Outcomes must match the fixture and
interpreter, and COFF bytes must match across builds. PE equality is required
separately with /Brepro and /WX. No fields are masked. Even matching
pairs may share a timestamp. CLI subprocesses check three examples and job
rejection. The default verify.ps1 suite retains Rust and Wasm checks.
For four-way parity use `node compiler/verify-pure.js --native` with installed
rustc and wasm32-unknown-unknown under the same resource limits.

### Scope of the recorded comparison

The cross-directory baseline used a modified verification harness. An
external probe called the f3e4dca native driver and saved raw objects and
executables before cleanup. The compiler and linker arguments came from
f3e4dca. Its stock native lane ran separately and observed 14 of 17 matching
adjacent PE pairs. In the probe, all 17 baseline COFF pairs matched and all
17 PE pairs differed only in the COFF and debug directory timestamps. This
does not identify the cause of differences in earlier discarded outputs.

The wrapper selected paths containing MSVC 14.51.36231 and Windows SDK
10.0.26100.0. These are recorded directory names. The run did not capture
actual linker and Node versions or hashes of the tools and import library.
Node 24 x64 above describes the intended environment.

With /Brepro and /WX, all 17 fixture pairs matched byte for byte for both
COFF and PE across separate directories and wall-clock seconds. Both native
lanes also passed interpreter and CLI checks. This establishes observed
same-toolchain repeatability for these fixtures only. Cross-machine builds,
other toolchains and compiler self-builds remain unverified.

### Linked byte regression procedure

In an authorized guarded window, use the same pinned linker, SDK library
and Node version throughout. Record actual versions and file hashes. For a
future regression, run the current native lane in a disposable copy
with only /Brepro and /WX removed to reproduce the previous linker settings.
Save the complete output including any failures. Repeat with the proposed
flags in two clean directories in different wall-clock seconds. Compare both
raw PE hashes per case across runs as well as within each pair. Require all
COFF and PE bytes to agree for the proposed flags and all execution checks
to pass. The baseline may fail the new equality assertion. Inspect every
reported hexadecimal offset and both byte values before attributing cause.
Only the four bytes starting at e_lfanew + 8 are labeled COFF TimeDateStamp.
Investigate unclassified differences separately. A new baseline observation
cannot establish the cause of previously discarded differences.

## Scalar IR v1

Internal plain arrays in declaration order, last function parameterless entry.
Each function is [parameter types, result type, body]. Each expression is
[opcode, result type, immediate, ordered child expressions]. Types are Int
(signed 32 bits) and Bool (0 or 1). No names or embedded source reach codegen.
The verifier runs before encoding. It caps functions and total nodes at 32768
each, arity at 16, local depth at 32 and height including callees at 64.

| Opcode | Immediate | Children and result |
| --- | --- | --- |
| const | representable value | () to declared type |
| param | zero-based slot | () to slot type |
| call | earlier function index | exact signature |
| repeat | earlier (T,Int) to T index | (Int,T) to T |
| if | null | (Bool,T,T) to T |
| not | null | (Bool) to Bool |
| lt, eq | null | (Int,Int) to Bool |
| add, sub, mul, div | null | (Int,Int) to Int |

Reference semantics are runelle/pure.js run. Charge one of 10000 units on
expression entry or fault Limit before children. Evaluate left to right,
including unused arguments. Only the selected if arm executes. First fault
wins. Evaluate count then seed before checking count in 0..10000 inclusive.
Invoke the step with current value and zero-based index for each iteration.
Only visited expressions consume fuel, including each body. Arithmetic faults
Overflow outside Int. Division truncates toward zero, faults Division for zero
and Overflow for minimum divided by -1. No optimizations enabled. Any future
rewrite must preserve type, result, fault order and fuel at every boundary.
Even dropping a constant requires preserving its charge.

## Private ABI

Arguments pushed left to right in eight-byte stack slots, low 32 bits valid.
Caller removes them. EAX returns the scalar, RBP is preserved, R11D holds
shared fuel and R12 saves entry RSP for terminal faults. All values copied,
no heap, aliasing, destructors, callbacks or foreign calls inside expressions.
Private frames cannot be called through the Windows ABI and lack unwind data.
Only the entry wrapper calls Windows import thunks with aligned stack and
shadow space. Stdout is one little-endian signed 64-bit word, sign extended
on success or respectively 2147483648, 2147483649,
2147483650 for Overflow, Division, Limit. The driver restores Bool by type.

## Path to self-build (future)

1. Start with the ASCII digit classifier in digit.runelle. It runs today.
   A full lexer needs byte input, indexed buffers, token records, source spans
   and stateful bounded iteration. Parsing and checking need strings, tagged
   nodes, lists, symbol tables, diagnostics, modules and managed storage with
   explicit limits. Emission needs byte writers, fixups, file capabilities,
   command arguments and a linker driver. Extend the language, IR and targets
   together with differential tests for each addition.
2. Stage 0 builds the Runelle compiler sources into native stage 1. Retain
   the bootstrap as an independent oracle. Stage 1 builds identical sources
   into stage 2, then stage 2 builds stage 3 without Node or Rust.
3. Pin source, target, flags, libraries and linker. Sort inputs, remove paths
   and timestamps, use deterministic linking and compare stage 2/3 object
   and executable bytes and hashes across clean directories. Require matching
   positive and negative conformance results before claiming self-hosting.
   Pairwise checks alone cannot establish reproducible compiler self-builds.
