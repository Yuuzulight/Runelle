# Stage-6 RTX 5080 correctness check

This fixed fixture tests source lowering for i64 affine arithmetic with a
`geis` guard and signed division. The checked-in PTX is generated directly
from score.runelle. From this directory on the compiler host, set RC to
the compiler built with direct targets and reproduce the exact bytes.

```sh
set -eu
tmp=$(mktemp -d)
"$RC" --target ptx score.runelle -o "$tmp/score.ptx"
cmp "$tmp/score.ptx" score.ptx
(cd "$tmp" && sha256sum score.ptx)
```

Expect SHA-256
`0202ab68194b0fad0437046a2042f0498649ac786cdceda0f523b0c8cdd8364f`.
Copy this directory and its sibling file `../gpu-layout.h` together, keeping
the header one level above the kit. Use a fresh copy for each hardware check. Keep original
LF bytes for the two pinned inputs. Node 24 prepares fixture.h only after
checking both digests. It builds 257 independent BigInt reference rows.
No hardware is involved until the final verifier runs.

## Native Windows x64

On a machine with the NVIDIA RTX 5080 as device 0, a compatible driver,
CUDA Toolkit 12.8 or newer and an x64 Visual Studio Developer Command
Prompt, run each command in order. Stop on any error.

```bat
node prepare.js
ptxas -arch=sm_120 score.ptx -o score.cubin
cl /nologo /EHsc /std:c++17 /I"%CUDA_PATH%\include" verify.cpp /link /LIBPATH:"%CUDA_PATH%\lib\x64" cuda.lib
verify.exe
```

## Native Linux x64

Same requirements with a supported C++17 compiler and CUDA_HOME set to
the toolkit directory.

```sh
set -eu
node prepare.js
"$CUDA_HOME/bin/ptxas" -arch=sm_120 score.ptx -o score.cubin
g++ -std=c++17 -I"$CUDA_HOME/include" verify.cpp -lcuda -o verify
./verify
```

The assembler step checks the syntax independently. The verifier uses the
driver JIT on the pinned PTX embedded in fixture.h. It loads no caller-supplied
code or data. Run only in a trusted build directory. Record compiler commit,
PTX digest, driver and toolkit versions, device name, exit status and output.
Require the final PASS and exit 0. The six launches cover active counts
0, 1, 127, 128, 129 and 257 with three 128-thread blocks. Every output and
all unused slots are checked. Missing hardware, compilation failures and
mismatches leave hardware qualification outstanding.

The ABI takes two distinct aligned device pointers followed by a u32 row
count. Use only a one-dimensional launch. The score input row is four i64 words
in declaration order. Each output row holds the i64 result and status.
Status 0 indicates success, 2 indicates a failed guard and 3 indicates
arithmetic failure. Faults write zero for the result. The caller owns
buffer sizing and lifetime. The verifier queries the CUDA allocation
base, size and buffer ID before transfer. It requires distinct dedicated
allocations and 8-byte aligned whole rows. The shared validator accepts
1–16 input words per row, two output words and 0–4,294,967,295 active
rows within both nonempty bindings. This fixture fixes arity at four and
checks 0–257 active rows against 257 input and 384 output slots. This is a correctness check without timings.

## Optional floating-point checks

Use a separate clean directory for each of `f32` and `f64`. Repeat the
procedure above with the corresponding source and PTX filenames. Replace
`node prepare.js` with `node prepare-float.js f32` or
`node prepare-float.js f64` and recompile verify.cpp against the new
fixture.h each time. The preparation script verifies the respective file
digests and writes 257 rows. Retain the device and pass records separately.

Each row computes `((x * scale + bias) - x) / divisor`. Four 64-bit
words hold the IEEE bit patterns. For f32 the low half contains the bits
and the upper half is ignored on input and zeroed on output. Each
arithmetic instruction rounds to nearest, ties to even. Stage-6 floating
division by zero is nontrapping. The result word follows IEEE arithmetic
and the status word stays zero. Checks include signed zero, subnormals,
tie rounding, overflow, division by negative zero and a case that detects
contraction of the product and sum. No NaN payload comparison is assumed.

## Explicit mixed precision

Repeat the same workflow in a fresh directory with mixed.runelle and
mixed.ptx. Run `node prepare-mixed.js` to verify the pins and generate
fixture.h. The first two inputs are f32, the others and the result f64.
The product rounds before widening. Compare 257 exact rows with the same
launch sizes and guards. An optional absolute compiler path after the
script name checks all rows against V8 before writing the header.

The verifier calls cuModuleLoadData on embedded PTX. The driver JIT compiles
that PTX. Assembling the same file with ptxas independently checks syntax
and architecture support. The verifier never loads the resulting cubin.

## Filter and buffer ranges

Repeat with filter.runelle, filter.ptx and `node prepare-filter.js`.
The independent BigInt reference computes the number of included rows
without iterating the guest loop. A matching skip index takes priority
over stop. The two geis checks bound n to 0–4096 before iteration.
Pass an absolute compiler path to the preparation script for V8 parity.

All fixtures now use checked offset views on partial launches. They start
at row 7 for counts 0, 1, 127, 128 and 129. The full 257-row launch
starts at zero. Both the prefix and unused suffix must remain untouched.
A zero-count dispatch still supplies a single valid backing row.

## Checked gather

Repeat with gather.runelle, gather.ptx and `node prepare-gather.js`.
The kernel adds the indexed word to the second input using a private
helper. Both arms return explicitly. Even when the selected arm ignores
the read, a bad index must fault before addition. A BigInt oracle covers
257 rows including out-of-range lengths and values wider than 32 bits.
Pass an absolute compiler path to also check Wasm on lengths 0–4.
Larger or negative lengths test the GPU-specific row contract.

## Bounded sum of squares

Repeat the same preparation and launch procedure with tensor.runelle,
tensor.ptx and `node prepare-tensor.js`. The four input words hold three
signed i64 coordinates and a count. Two `geis` checks reject counts outside
0–3 before any load. The loop reads the selected prefix of its own row
and calls a private multiply-add helper with checked i64 arithmetic.
The independent BigInt oracle covers unused extreme inputs, invalid counts,
product overflow and overflow from adding individually valid squares.
An optional absolute compiler path runs all 257 rows through Wasm in V8.
Wasm checks trap versus success. The GPU verifier also distinguishes guard
status 2 from arithmetic status 3 and checks all unused output words.

## Matrix product

Repeat with matrix.runelle, matrix.ptx and `node prepare-matrix.js`.
The pinned header selects a 112-byte input stride. It contains two
row-major six-word matrices followed by cell indices i and j. Each
invocation returns one cell of a 2×3 by 3×2 product. For each matrix
pair the harness repeats the inputs over four rows in output order.
No row depends on another invocation. The first product is
`[[58,64],[139,154]]`.

An optional absolute compiler path checks the same 257 rows in V8.
Expect 211 values, 37 checked arithmetic faults and nine coordinate
faults. Wasm distinguishes values from traps. The GPU harness checks
the two fault codes separately and checks the unused output slots.

## Runtime signal windows

Repeat with window.runelle, window.ptx and `node prepare-window.js`.
The header selects 14 signed words per row. Eleven immutable signal
samples are followed by two start indices and a shared length. The same
entry handles all lengths 0–11. Full overlap computes energy, partial
overlap computes a lagged product sum and disjoint windows can hold
two independent vectors. Each invocation returns one checked dot product.

Expect 257 rows with 182 values, 24 invalid ranges and 51 arithmetic
faults. Supplying the absolute compiler path also checks V8 against
BigInt on the fixture and all 650 legal start/length combinations.
Only the CUDA device run can qualify PTX execution.

## Runtime strided rectangle sum

[rect.runelle](rect.runelle) uses existing direct lowering on R12. Each
112-byte record contains ten immutable i64 samples and four i64 values
`start, rows, cols, pitch` in elements. These describe a nonempty 2D
subview of flat storage. Each logical row begins at `start + r * pitch`.
The entry checks these constraints before reading any selected cell.

- `0 <= start < 10`, `1 <= rows <= 10`, `1 <= cols <= pitch <= 10`
- `start + (rows - 1) * pitch + cols <= 10`

The first bounds limit the end calculation to 109. Rows cannot overlap.
Nested loops add in row-major order, skipping padding. Invalid descriptors
return (0,2) and the first overflowing prefix returns (0,3), even if
subsequent terms would cancel it. Wasm traps in either case. This fixture
does not address another invocation's storage or accept a caller pointer.

Use the [typed helper](../wasm-kit/rect.js) on Node 24 for shorter buffers.
It snapshots fixed private storage and enforces its actual length before
any narrowing. Each pack returns a fresh 14-word record for the existing
little-endian GPU layout. The Wasm binding privately stages the same ten
data words once and authenticates the module before instantiation.

```js
const {rectangle} = require('./tools/stage6/wasm-kit/rect');
const tile = rectangle(BigInt64Array.of(1n, 2n, 99n, 3n, 4n));
const input = tile.pack(0n, 2n, 2n, 3n);
const sum = tile.bind(require('node:fs').readFileSync('rect.wasm'));
sum(0n, 2n, 2n, 3n); // 10n
sum(1n, 2n, 1n, 3n); // 6n
```

From the repository root, use trusted installed tools and a clean output
directory. Set BIN to the installation bin directory and JS128 to the
SpiderMonkey 128 shell, both absolute paths.

```sh
set -eu
kit=$PWD/tools/stage6/ptx-kit
src=$kit/rect.runelle
"$BIN/runelle2" build "$src" --target wasm32 -o rect.wasm
node "$kit/rect.js" "$BIN/rc6" "$JS128"
cd "$(mktemp -d)"
"$BIN/runelle2" build "$src" --target ptx -o rect.ptx
cmp rect.ptx "$kit/rect.ptx"
ptxas -arch=sm_120 rect.ptx -o rect.cubin
node "$kit/prepare-rect.js" "$BIN/rc6"
node "$kit/../spirv-kit/prepare.js" "$BIN/rc6" --rect
gcc -std=c11 -Wall -Wextra -Werror -I. "$kit/../spirv-kit/verify.c" -lvulkan -o verify
./verify --software
```

The independent BigInt oracle enumerates each selected element before
summing. Both engines check 257 transport rows plus 10,000 combinations
of starts 0–9 and dimensions and pitches 1–10, including 550 legal shapes.
Expect 780 values and 9,477 traps. The Vulkan and CUDA fixtures check the
257 transport rows with 230 values, 25 invalid ranges and two overflows.
Follow the RTX 5080 procedure above with the generated fixture.h and matching
verify.cpp. The CUDA driver JIT loads pinned PTX. Assembling the cubin
separately does not exercise the device.
