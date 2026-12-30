# Experimental CUDA row sum

This standalone compiler accepts one fixed Runelle tensor operation on stdin.
It uses the existing tensor library without extending Runelle syntax or changing
the default CLI. Run from the repository root with Node 22 or later.

```sh
dir=compiler/cuda-row-sum
node "$dir" --cpu < "$dir/example.tensor"
node "$dir" --emit-cuda --allow-cuda-source < "$dir/example.tensor" > row-sum.cu
node --test "$dir/row-sum.test.js" runtime/tensor/tensor.test.js
```

The CPU result is `[2,7]`. Source emission requires both flags and never invokes
a compiler or device. The tests use g++ with C++17 to run the generated row
function on the host, including extra threads in the last block. This leaves
CUDA syntax, driver calls and device execution untested.

## Contract

Supply `row-sum i32 ROWS COLS` followed by exactly ROWS × COLS signed decimal
integers in row-major order. Separate fields with whitespace. Use no leading
zeros except for zero itself. Input is limited to 65,536 bytes, positive
dimensions and at most 4,096 elements. The result has shape [ROWS].

Runelle's checked axis-1 sum rejects any out-of-range i32 element or
left-to-right prefix, even when later terms would cancel the overflow.
On rejection the CLI exits nonzero with diagnostics on stderr and no stdout.
The generated source contains the full input and expected output. Regenerate
it for every input and treat it as private if the data is private.

One thread handles each row with a bounds guard. Index products fit in i32.
The widened accumulator and result buffer can hold even 4,096 × 2³¹ in
magnitude. A serial C++ baseline separately checks every prefix on the same
data. Every row must match both that baseline and Runelle's CPU result.

## Future CUDA check

On an authorized CUDA machine, inspect the generated file and use the installed
toolkit with an architecture appropriate to that device. For example, with
a toolkit supporting native architecture detection, run the following.

```sh
nvcc -std=c++17 -arch=native row-sum.cu -o row-sum && ./row-sum
```

Require exit zero and `CUDA check passed`. The harness checks device launch
limits, allocation, transfers, launch and synchronization. There is no CPU
fallback in this build. Record device, driver and toolkit versions with the
result. This check measures correctness only.
