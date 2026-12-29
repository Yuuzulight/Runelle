# Runelle scalar emitter bridge

Run the fixed, test-only experiment from a trusted checkout with Node 24.

    timeout 30 node compiler/experimental/bridge/bridge.test.js

Two Runelle programs in the trusted bootstrap profile translate a closed
expression. `parse.runelle` scans source and serializes a prefix tree.
`root.runelle` consumes that exact buffer and emits a private x64 function.
The JS host compares each prefix byte with an independent serialization
from the checked scalar frontend. JS still supplies the public SysV wrapper
and ELF packaging. The hosted test needs no Rust or
linker. The ordinary CLI and compiler defaults are unchanged.

## Private source subset

The parser accepts up to 8192 ASCII bytes containing `program` or `system`,
then `return` and exactly one expression. Tokens use space, tab, CR or LF
as whitespace. The minus sign can touch `return` or be separated from its
decimal digits. Leading zeroes are valid. Literals accumulate as negative
Int32 values with a precheck before each multiply and subtract, so the most
negative value fits. Out-of-range literals fail during parsing. Operations
remain in the tree, including those that will overflow at run time.

Each of `add`, `sub` and `mul` takes two comma-separated arguments in
parentheses. Nesting specifies precedence and associativity. For example,
`sub(sub(10,4),1)` gives 5 and `sub(10,sub(4,1))` gives 7. The reference
grammar rejects infix operators and bare grouping parentheses.

The scanner holds one byte of lookahead. Parser cells 0 through 2 track
the byte, input count and expected character. Cells 3 through 6 hold the
prefix count, pending byte, sign and accumulator. Cells 7 through 9 hold
depth, node count and the output cursor. Output starts at cell 32 and
is written only after EOF and all bounds checks. The two programs run
with separate fresh cells. Rejection uses status 2 and empty output.
The comparison checks acceptance and exact successful bytes within this
subset. It does not reproduce the frontend's diagnostic codes or locations.

## Wire format and bounds

Version byte 1 precedes exactly one tree. Tag 0 takes four little-endian
signed Int32 bytes. Tags 1 (add), 2 (subtract) and 3 (multiply) each take
two trees, left then right. Every four-byte
payload is valid, including zero and INT_MIN. EOF is the separate read
result -1. Unknown versions or tags, incomplete data, trailing input, depth
above 16 (root at 1), or more than 63 nodes abort with status 2 before
any write. At most 32 leaves and 31 binary operations fit, so the input occupies
at most 192 bytes plus one EOF check.

Cells 0 and 1 hold the input count and last byte. Cells 2 through 5 hold
the output count, pending byte, target and displacement. Cells 6 through 8
hold depth, node count and the final write cursor. Cells 9 through 24
save operator tags by depth while both children emit. A zero-initialized cell
array buffers the result starting at 32. Six frame bytes, 14 bytes per
literal and up to 22 per operator bound the output at 1136 bytes.
Addition and subtraction cost 21 bytes each. Multiplication costs 22.

## Code contract

The sole function starts at .text+69 in the pinned Linux wrapper. Each
node decrements r11d before evaluating children and branches on sign to
Limit at +48. Each binary operation pushes both results in source order,
pops right into rcx and left into rax, then uses add, sub or signed imul
with destination eax and source ecx. Overflow branches to +28. Both targets precede every site. The emitter therefore resolves
each reference immediately, without accepting labels or offsets from input.
After the two-byte branch opcode, the signed displacement equals the target
minus (69 + current body position + 4). The bounded buffer keeps this
subtraction inside Int32. The test pins the wrapper bytes and independently
checks all instruction boundaries, targets, immediates and the exact end.

## Hosted evidence

The harness runs the existing `bootstrap/seed.js` on three fixed repository
sources. `hosted.js` recognizes only the nullary compiler instruction
templates, validates branch destinations and interprets them with bounded
arrays. The five services are in-memory read, write, get, put and abort.
Each invocation allows at most 30 million template steps, 512 calls,
4096 saved values, 65536 cells and 65536 bytes each of input and output.
Unsupported templates and host budget exhaustion fail the test.

The seed-built compiler translates `bootstrap/compiler.runelle` into
stage two. Interpreting stage two on the same source must reproduce its
raw bytes as stage three. All three compiler stages must agree on the
parser and emitter blobs. Directly seeded and compiler-built programs must
agree on output and rejection. This checks a hosted fixed point for the
existing bootstrap compiler. It does not verify a native bootstrap or
establish that the scalar compiler can compile itself.

For each valid fixture the test compares the private function with the
entire root region of the direct ELF object. Only after structural validation
does a JS event model compare results with the stable pure interpreter.
With 63 nodes, real 10000-step exhaustion is unreachable. A separate
four-unit model probe distinguishes left overflow from exhaustion before
the right operand finishes. Corrupted bodies are decoder negatives only.
The hosted test executes no generated function natively. Pinned digests
check the ten original literal and addition roots and all 29 pre-parser roots.

## Optional Linux x64 qualification

From the checkout root with the trusted tools in the parent README, run

    (ulimit -c 0 -t 30 && timeout 30 node compiler/experimental/linux-x64.test.js --bridge)

This repeats the hosted checks before taking only the fixed stage-three
emitter outputs. Each root must match an independent GNU assembly reference.
The test joins the root to the existing ELF header and SysV wrapper, checks
the full object, links the fixed C host and checks the linked symbol bytes
before execution. It compares signed results and fault sentinels against
the interpreter and known answers. Only these roots run natively.
The compiler, parser and emitter remain hosted.
