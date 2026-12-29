# Runelle scalar emitter bridge

Run the fixed, test-only experiment from a trusted checkout with Node 24.

    timeout 30 node compiler/experimental/bridge/bridge.test.js

The emitter in `root.runelle` is a Runelle program in the existing trusted
bootstrap profile. It emits a private x64 root function for a small checked
expression. JS still handles source parsing, IR verification, serialization,
the public SysV wrapper and ELF packaging. The experiment does not add a
CLI command or require Rust, a linker, or native execution of generated code.

## Wire format and bounds

Version byte 1 precedes exactly one tree. Tag 0 takes four little-endian
signed Int32 bytes. Tag 1 takes two trees, left then right. Every four-byte
payload is valid, including zero and INT_MIN. EOF is the separate read
result -1. Unknown versions or tags, incomplete data, trailing input, depth
above 16 (root at 1), or more than 63 nodes abort with status 2 before
any write. At most 32 leaves and 31 additions fit, so the input occupies
at most 192 bytes plus one EOF check.

Cells 0 and 1 hold the input count and last byte. Cells 2 through 5 hold
the output count, pending byte, target and displacement. Cells 6 through 8
hold depth, node count and the final write cursor. A zero-initialized cell
array buffers the result starting at 32. Six frame bytes, 14 bytes per
literal and 21 per addition bound the output at 1105 bytes.

## Code contract

The sole function starts at .text+69 in the pinned Linux wrapper. Each
node decrements r11d before evaluating children and branches on sign to
Limit at +48. Addition pushes both results in source order, pops right
into rcx and left into rax, then adds ecx to eax and branches on overflow
to +28. Both targets precede every site. The emitter therefore resolves
each reference immediately, without accepting labels or offsets from input.
After the two-byte branch opcode, the signed displacement equals the target
minus (69 + current body position + 4). The bounded buffer keeps this
subtraction inside Int32. The test pins the wrapper bytes and independently
checks all instruction boundaries, targets, immediates and the exact end.

## Hosted evidence

The harness runs the existing `bootstrap/seed.js` on two fixed repository
sources. `hosted.js` recognizes only the nullary compiler instruction
templates, validates branch destinations and interprets them with bounded
arrays. The five services are in-memory read, write, get, put and abort.
Each invocation allows at most 30 million template steps, 512 calls,
4096 saved values, 65536 cells and 65536 bytes each of input and output.
Unsupported templates and host budget exhaustion fail the test.

The seed-built compiler translates `bootstrap/compiler.runelle` into
stage two. Interpreting stage two on the same source must reproduce its
raw bytes as stage three. All three compiler stages must agree on the
emitter blob. Both the directly seeded and compiler-built emitters must
agree on output and rejection. This checks a hosted fixed point for the
existing bootstrap compiler. It does not verify a native bootstrap or
establish that the scalar compiler can compile itself.

For each valid fixture the test compares the private function with the
entire root region of the direct ELF object. Only after structural validation
does a JS event model compare results with the stable pure interpreter.
With 63 nodes, real 10000-step exhaustion is unreachable. A separate
four-unit model probe distinguishes left overflow from exhaustion before
the right operand finishes. Corrupted bodies are decoder negatives only.
No generated function is mapped, linked or executed natively.
