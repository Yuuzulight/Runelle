# Ordered Float32 trees on Linux x64

This opt-in tool accepts the [same source profile and limits as the Wasm
tree backend](../float32-trees/README.md). It emits scalar SSE instructions
directly from checked source. The compiler and CLI have no Wasm dependency.

## Reproduce

Use a trusted checkout with Node (tested on 24.22.3), the exact Debian
binutils 2.44 binaries pinned in verify.js, executable temporary storage
and /proc/self/fd. From the repository root run

```sh
node tools/float32-native-trees run tools/float32-trees/projection.runelle 3f800000 40000000 40400000 40800000 bf800000
node --test tools/float32-native-trees/native.test.js tools/float32-trees/trees.test.js tools/float32-source/source.test.js tests/m8-types.test.js
```

The weighted sum (1 × 3 + 2 × 4) + (−1) prints `41200000` (10.0).
The sample's temporary ELF has SHA-256
`e736c2a957aca5824f27efa7682edfa80458bd9de39739897151805836646572`.
Other platforms or tool hashes give UnsupportedTarget or
UnsupportedToolchain. Native test groups explicitly skip there.

These commands should each exit 1 with empty stdout. The first reports
`FloatInfinity line 5` because the left product fails first. The ordinary
checker still reports `Type projection line 2`.

```sh
node tools/float32-native-trees run tools/float32-trees/projection.runelle 7f7fffff 7f7fffff 40000000 40000000 00000000
node cli.js check-modules tools/float32-source/import.runelle tools/float32-trees/projection.runelle
```

## Contract

* One regular UTF-8 file up to 8192 bytes, one Float32 export, 1–16
  parameters, 0–62 add/mul calls, depth at most 32 including leaves.
  Source checks precede arity and eight-hex-digit framing checks.
* The isolated process reads exactly one little-endian 32-bit word per
  parameter and requires EOF. It checks every input in declaration order,
  including unused parameters, before arithmetic. Both signs of infinity
  and all NaN payloads fail. Either zero becomes positive zero on input
  and after each operation.
* Evaluate left, right, parent. Every call writes a fresh binary32 slot.
  Save MXCSR and load 0x1f80 for nearest-even rounding, masked exceptions,
  cleared flags and gradual underflow. Separate addss or mulss instructions
  have immediate finite checks. No FMA, reassociation or fast-math.
  Restore MXCSR on success or arithmetic failure. Finite add/mul can only
  become nonfinite through overflow to infinity.
* Process status 0 writes exactly four little-endian result bytes. Status 1
  indicates framing or I/O failure, 2 input NaN and 3 input infinity.
  One-based postorder call k exits with 3+k on overflow. The CLI maps
  this to FloatInfinity at that operator's source line. Every fault
  terminates evaluation without emitting a result.

## Verification before execution

The recursive emitter interpolates only checked operations, stack offsets
and bounded integers into a pinned template. The 448-byte frame separates
MXCSR storage from 78 four-byte slots at offsets 128 through 436. Starting
at 128 forces fixed-width address displacements. Each 59-byte operation
has a fixed branch encoding. Even 62 operations plus the final jump fit
in the reserved 3840 bytes. The unused suffix contains trap padding.

An independent stack walk of the resolved tokens reduces calls at closing
parentheses. For both the relocatable object and the linked executable,
it checks frame size, every instruction in the variable region, both
operand slots, result slot, operation, fault number, branch destinations,
padding and returned root. Only these verified fields are masked before
checking full-file hashes of the invariant bytes. This pins the input
loop, zero and finite guards, MXCSR setup and restoration, output and exit,
all headers and section layout. The reviewed object has no relocations.
The static ELF enters at 0x401000 with read-only headers, RX text, RW
stack and no dynamic loader. Both text sections must match byte for byte.

Only pinned absolute assembler and linker paths run in a private directory.
The host opens the verified image read-only, unlinks it, checks its bytes
again and executes via an inherited descriptor. It accepts no external
assembly, tool paths, objects or executables. This assumes trusted OS,
libraries, Node and workspace. Changing tools requires fresh byte review.

Tests replay the frozen 128 generated source trees and 32 inputs each
against the source interpreter, Wasm and the exact BigInt oracle. They
also cover identity, deepest chain, final slot, source order, rounding,
non-fusion, malformed frames and single-bit changes at every byte position
of the example object and ELF. Mutated bytes only reach the verifier.
