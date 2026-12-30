# Checked Float32 dot product on CPU

This opt-in tool computes a dot product of 1–4096 pairs using Runelle's
existing checked Float32 library. From the repository root, use Node 22
or later and a shell supporting stdin redirection.

```sh
node tools/float32-dot --cpu < tools/float32-dot/example.txt
node --test tools/float32-dot/dot.test.js tests/m8-types.test.js
```

The sample computes (1.5 × 2) + (−0.5 × 1). Expect `40200000`, the
binary32 encoding of 2.5. The pure JS function `require('./tools/float32-dot').dot(text)`
returns the same bits as an unsigned integer.

## Input and result

Each line holds one left and one right IEEE 754 binary32 word, most
significant hex digit first. Use exactly eight hex digits per word,
one ASCII space between them, and LF or CRLF between rows. Either hex
case is accepted. The last newline is optional. Decimal literals, blank
rows and comments are unsupported. The limit is 81,920 bytes. This
format preserves exact inputs, including halfway cases and NaN payloads.

The only success output is one lowercase eight-digit hex word and LF.
Errors exit nonzero with empty stdout and a fault on stderr. Global
bounds are checked first, then rows in order, left before right. All
inputs are decoded before arithmetic begins. Operand and arithmetic
faults include the one-based row. A bad operand on a later row therefore
takes precedence over earlier arithmetic overflow.

## Arithmetic contract

* Use the existing reject policy. NaNs of either sign or payload cause
  `FloatNaN`. Positive or negative infinity causes `FloatInfinity`.
  Negative zero normalizes to positive zero, including underflow to zero.
* Start with positive zero. In input order multiply the pair and round
  to binary32, then add that rounded product to the accumulator and
  round again. Both steps use nearest with ties to even. Subnormals
  participate with gradual underflow. Never fuse, reorder or parallelize.
* A product or prefix that rounds to infinity raises `FloatInfinity`
  immediately, even when later cancellation could leave a finite result.
  An exact value just beyond the largest finite number can still round
  to that finite number. The tests cover both sides of this boundary.

The implementation calls `checkedFloatMul` and `checkedFloatAdd` from
`runelle/types`. The independent test oracle in `exact.js` decodes finite
words into integer multiples of 2⁻¹⁴⁹. It uses BigInt quotient and
remainder to round products and sums to the nearest representable grid,
including subnormal spacing and ties to even. It compares exact bits and
faults without tolerances. Synthetic tests include 512 single products,
512 reductions of length 16, both overflow signs, accumulation order,
a fused-operation counterexample and the maximum length.

## Language boundary

At main revision fc568f752a98d31c1ed78c643219c28623324f89,
`runelle/types/primitives.js` describes Float32 and Float64 and
`runelle/types/arithmetic.js` implements checked operations.
`runtime/tensor` supports i32 and f64. The expanded numeric types are
classified as an integrated JS library in section 3 of `SPEC_1_0.md`.
The normal pure parser in `runelle/pure.js` does not accept a built-in
Float32 parameter. This tool adds no public keyword, source literal, IR
opcode or native backend. Its input is test data for the library.

A future lowering would need an explicit finite Float32 type with this
zero policy, separate checked multiply and add nodes, and ordered fault
edges that retain the original row. A contraction or reassociation pass
would violate the observable intermediate rounding and failure rules.
