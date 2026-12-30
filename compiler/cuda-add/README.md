# Experimental checked i32 tensor addition

This opt-in CLI lowers fixed inputs using Runelle's existing CPU tensor
library. It adds no syntax to the language. From the repository root
use Node 22 or later and a POSIX shell.

```sh
node compiler/cuda-add --cpu < compiler/cuda-add/example.json
node compiler/cuda-add --emit-cuda --allow-cuda-source < compiler/cuda-add/example.json > add.cu
node --test compiler/cuda-add/add.test.js runtime/tensor/tensor.test.js
```

The first command returns the checked tensor.

```json
{"backend":"cpu","dtype":"i32","shape":[2,3],"data":[7,3,2,2147483646,-2147483647,0]}
```

## Input and failure behavior

Supply one JSON array of the form `["add", ["i32", shapeA, dataA], ["i32", shapeB, dataB]]`.
Each shape is an array of zero to four positive dimensions with a product
of at most 4,096. A scalar uses shape `[]` and one value. Both shapes must
match exactly, even if two different shapes have equal element counts.
Each data array is flat, row-major and exactly the indicated size. The output
retains the input shape and dtype. There is no broadcasting or promotion.

Input is capped at 131,072 bytes. Write integer literals without a decimal
point or exponent to avoid rounding on JSON conversion. Runelle checks
both tensors and every sum against the inclusive range −2147483648 to
2147483647. Any out-of-range input or sum fails with `Overflow`, even if
another lane would cancel it. Other runtime faults include `DimensionError`,
`RankLimit`, `ElementLimit`, `ShapeMismatch` and `DTypeMismatch`.

Only the two argument sequences above are accepted. The CLI checks the
profile before consuming stdin. Invalid requests exit nonzero with a fault
code on stderr and empty stdout. Shell redirection can still truncate the
destination. Emit to a fresh file and check the exit status before use.

## Verification

Source emission never invokes CUDA. The generated file embeds both input
tensors and the reference, so protect it like the input and regenerate on
any change. The C++ harness independently checks overflow via subtraction
before computing each sum. The kernel uses one guarded thread per element,
widens to i64 before adding and narrows only in range. A validity field per
lane detects missing writes, including results that should be zero.

The tests require g++ with C++17. They compare CPU results with BigInt sums
and compile the shared lane function in host mode, including padded indices.
They also inject a bad reference and a missing write. This leaves CUDA
compilation and device behavior unverified.

On a compatible CUDA machine, inspect the emitted file and use an installed
toolkit that supports native architecture detection.

```sh
nvcc -std=c++17 -arch=native add.cu -o verify-add && ./verify-add
```

Require exit zero and `CUDA check passed`. The harness checks device launch
limits, allocation, copies, launch, synchronization and every result.
It has no automatic CPU fallback or timing mode.
