# Vulkan Stage-6 smoke test

Use a trusted Linux x86-64 build of the direct compiler, Node 24, GCC,
Vulkan SDK headers and loader, and Khronos `spirv-val` on PATH.
From the repository root, set `RC` to the absolute compiler path.

```sh
set -eu
kit=$PWD/tools/stage6/spirv-kit
tmp=$(mktemp -d)
cd "$tmp"
node "$kit/prepare.js" "$RC"
gcc -std=c11 -Wall -Wextra -Werror -I. "$kit/verify.c" -lvulkan -o verify
./verify
```

The build reads the same score.runelle fixture as the PTX kit. The
helper checks the generated binary SHA-256 and Vulkan 1.0 validation
before writing score.h. No shader file is loaded at runtime. To use
a Windows RTX 5080 host, copy verify.c and the verified score.h
into a clean directory and place gpu-layout.h one level above it. From an x64 Native Tools prompt
with the Vulkan SDK installed, run

```bat
cl /std:c11 /I"%VULKAN_SDK%\Include" verify.c /link /LIBPATH:"%VULKAN_SDK%\Lib" vulkan-1.lib
verify.exe
```

The default requires a discrete NVIDIA device reporting RTX 5080
and shaderInt64. The explicit `./verify --software` mode requires a CPU
Vulkan implementation such as Mesa lavapipe. Record which mode ran.
A CPU pass does not establish GPU correctness or performance.

Both modes require coherent host-visible storage buffers. Dispatch
one extra workgroup to exercise the input length guard. Expect exit
zero and `13 exact rows and sentinel passed`. Inputs must stay unchanged.
Failures include geis before arithmetic, checked multiply/add overflow,
zero divisor and signed minimum divided by −1. No timing is collected.

## Structured control flow

Run `node "$kit/check-flow.js" "$RC"` for validator and rejection checks
without a device. To exercise the second shader, repeat preparation with
`node "$kit/prepare.js" "$RC" --loop`, then recompile verify.c using the
new score.h and repeat the chosen device mode. Expect `14 exact rows and
sentinel passed`. The original score shader retains its digest.

The loop fixture uses a checked accumulator, nested if/else and a geis
guard. A single budget per invocation permits 4,096 total body entries
across all loops. A true condition requesting another entry yields
`[0,4]`. A false condition at the boundary completes normally. Earlier
faults retain priority. The test includes exhaustion followed by a zero
divisor, zero iterations, both arithmetic branches, signed overflow and
geis before division. This profile supports structured statements with
comparison conditions and a required final return. An if arm may end in
a return, including inside a loop. Inside a loop an if or else arm can
also end in break or continue. A bare loop exit, nonterminal exit and
short-circuit control flow are refused.

Use `--filter` to exercise conditional continue before break on 257 rows.
The reference counts contributing iterations directly and checks exact
signed results and first faults. The launcher binds descriptor ranges
starting after 16 guard rows, checks device alignment and verifies both
prefixes and the output sentinel. Each filter invocation uses at most
4,096 iterations. A skipped stop index must leave the loop active.

Use `--early` for a 10-row test of zero iterations, early return inside
a loop, skipped division, faults and the loop budget boundary. Use
`--mixed` for the shared 257-row mixed-precision fixture from the PTX
kit. It requires shaderFloat64 and shaderInt64. The reference rounds
the product to binary32 before widening and compares binary64 bits. Each
mode also checks the unchanged sentinel. Rebuild the verifier per header.

## Floating-point fixtures

Repeat the preparation, compilation and verification above once each with
`--f32` and `--f64` in place of `--loop`. Each preparation checks a
pinned affine shader and compares the Wasm result with an independent
operation-by-operation JavaScript reference. The launcher needs shaderInt64
for both profiles and shaderFloat64 for the latter. Expect 69 exact rows
and one sentinel per mode with zero ULP tolerance. This finite normal
fixture includes cancellation that distinguishes fused multiply-add.
Vulkan 1.0 rounding and denormal behavior may differ across devices.
Report any mismatch and keep device and software runs separate.

The host requires separate dedicated allocations. It checks the descriptor
ranges and memory allocation identities before copying input or dispatching.
Run the negative layout controls from tools/stage6 with
`cc -std=c11 gpu-layout.test.c -o layout && ./layout`.

Use `--gather` to check 257 indexed input rows, private checked addition,
both-arm returns, first failure and the guard region. The BigInt oracle
is shared with the PTX kit. Wasm parity covers lengths within the row.
Run `node check-flow.js "$RC"` to validate all six inline helper operations
in loops, reject forward calls and check arity 1, 16 and 17.

Use `--tensor` to check 257 signed squared norms and the guard region.
The kernel calls an ordered three-argument arithmetic helper inside the
loop. The count is a logical prefix length and the descriptor stride is
always 32 bytes. The adapter checks the four-word tensor shape, descriptor
range and workgroup limits before dispatch. Run check-flow.js for eight
additional conditional calls that compose two typed helpers.

Use `--matrix` to validate the 14-word matrix product fixture. Rebuild
verify.c with its own generated score.h. Expect 257 exact rows plus
the sentinel. The output remains a pair of 64-bit words. The header
pins a 112-byte input stride and the verifier checks the complete
input after dispatch. The second six-word view starts at byte 48.
The BigInt reference checks each product and each running sum before
advancing, including cases where a later term cancels an overflow.

Run `node "$kit/prepare.js" "$RC" --window` and rebuild verify.c
against that score.h to check the runtime signal reduction. This
14-word entry has 257 reference rows and a sentinel. Range faults
must precede arithmetic, and cancellation after an overflowing prefix
must still give status 3. The 650 additional legal triples exercised
during preparation run under V8.

For the [strided rectangle sum](../ptx-kit/README.md#runtime-strided-rectangle-sum)
use `--rect` in a clean directory and rebuild verify.c with the new score.h.
Expect 257 exact rows and the sentinel, including 25 shape faults and two
arithmetic faults. Use `--software` for the CPU Vulkan path.
