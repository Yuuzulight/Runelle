# Stage-6 Wasm buffer checks

From the repository root, use a trusted local Stage-6 compiler built from this branch.
Set RC to its absolute path and run the following with Node 24.

```sh
node tools/stage6/wasm-kit/check.js "$RC"
```

The check compiles synthetic Runelle source through `--target wasm32` over
stdin and validates the resulting module in V8. It instantiates with zero
imports. The harness supplies no host functions, preopened files, shared
memory or runtime allocator. All byte changes stay inside the test instance.
The compiler runs as a local process. The test never executes a generated
native binary.

## What the module can do

The six existing `ptr_get8`, `ptr_set8`, `ptr_get64`, `ptr_set64`,
`ptr_getf64` and `ptr_setf64` intrinsics operate on an instance-owned
WebAssembly memory. Its export is named `memory`, and its minimum and
maximum size are both one 65,536-byte page. Scalar-only exports require no
memory. New instances start with zero bytes.

The base is a byte offset. The index and count are unsigned element units.
Pass all three as BigInt. Eight-byte elements are little-endian and may be
unaligned. Byte reads zero-extend and byte writes keep the low eight bits.
All successful setters return 0n. Each access requires index < count and
the complete element inside the page. High bits cannot silently disappear
during address narrowing. A failing store traps before changing its target.
Earlier successful writes remain visible. The count constrains each access
and provides no allocation ownership or separation between functions.

## What the check refuses

The negative fixtures require exit 2 and empty stdout for imports, external
functions, service declarations, surviving Handle signatures, heap and I/O
runtime requests, a memory export collision, and malformed pointer calls.
Both standard and spell declarations appear in the test. Successful controls
include a comment mentioning an import and a locally defined helper.

These checks apply to parsed declarations and surviving operations. A scalar
conversion such as `u64(Handle(x))` may disappear during lowering without
allocating or granting access to a host heap. The checks make no claim of
total source validation, instruction metering or rollback across calls.

## Front-end observations at d2040d6

Two malformed programs compiled on this revision. An embedded NUL after
a complete declaration ended tokenization before a following import. A
second definition of the same regular function replaced the first body.
Neither case produced a host import. Treat these as distinct source
validation gaps when interpreting the host refusal results.
