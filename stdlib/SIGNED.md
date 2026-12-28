# Signed decimal input and output

From the repository root, the sample file contains `-00042` without a newline.
The expected report is `value=-42 width=3`.

```sh
node cli.js run-modules examples/system/decimal.runelle --input examples/system/decimal.txt stdlib/signed.runelle stdlib/decimal.runelle stdlib/scalar.runelle stdlib/ascii.runelle stdlib/bounds.runelle
node --permission --allow-fs-read=. decimal.test.js
```

PR 37 exports only Int and Bool across modules. The entry reads Bytes,
handles the optional minus sign and interpolates the final Int. It accepts
one or more ASCII digits, including leading zeros. Empty input, a bare
minus, plus signs, whitespace, separators and non-ASCII bytes give `invalid`.
Negative zero prints as zero. The existing 256-byte input limit applies
before parsing. Imports share the 10,000 expression budget.

## Scalar helpers

- Start with zero and pass each unsigned digit byte to
  `signed.parseByte(prefix,c)`. Success returns the nonpositive accumulated
  value. A malformed byte returns 1, which stays invalid on later calls.
  Unlike the permissive decimal.appendDecimal, this never skips bad bytes.
  A fast path for ASCII zero keeps long zero prefixes within budget.
- Only after at least one digit and a nonpositive result call
  `signed.finishDecimal(prefix,negative)`. True preserves the negative
  value. False negates it with checked subtraction. Accumulation checks
  multiplication before subtraction. Thus `2147483648` overflows at final
  conversion, `2147483648x` is invalid before conversion, and
  `2147483649x` overflows before reaching x.
- `signed.decimalWidth(x)` counts canonical ASCII bytes including any minus.
  `signed.decimalByte(x,i)` returns the zero-based byte from the left or
  -1 outside that width. It divides toward zero and takes the absolute
  value only of a single remainder, so the minimum Int is supported.
  For example, -42 yields 45, 52 and 50. No aggregate or String crosses
  the module boundary.

The integrated base `2ce6ca0` already contains ascii, bounds, decimal and
scalar identical to PR 25 at `fdcb3135`. This integration reuses all four
in place. Only signed is new. Its private append helper does not replace
decimal.appendDecimal. Module proof, replay and compiled targets remain
unsupported.
