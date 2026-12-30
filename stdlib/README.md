# Runelle scalar library

These pure modules provide building blocks for compiler code written in Runelle.
At e014d11 the interpreter already checks arithmetic and scan.runelle has a
private digit predicate. These modules compose those primitives into reusable
functions. No compiler pass automatically imports them. Native and Wasm
emission, proof and replay still reject modules. The job grammar is separate.

From the repository root, the decimal example appends ASCII 50 to 4 and
should print 42. Run the offline driver separately under the serial guard.

```sh
node cli.js run-modules stdlib/examples/decimal.runelle stdlib/decimal.runelle stdlib/ascii.runelle stdlib/bounds.runelle stdlib/scalar.runelle
node cli.js run-modules stdlib/examples/minimum.runelle stdlib/decimal.runelle stdlib/ascii.runelle stdlib/bounds.runelle stdlib/scalar.runelle
node --permission --allow-fs-read=. stdlib/stdlib.test.js
```

Import individual functions after program or program input Bytes. Supply
only reachable module texts, including bounds whenever using ascii.
The first.runelle example uses the run API with a byte buffer (maximum
256 bytes). Its lazy guard avoids reading an empty input. See the driver
for the host call and [module rules](../MODULES.md) for shared limits.

## Signed decimal accumulation

Import decimal.decodeDigit and decimal.appendDecimal. Supply decimal,
ascii, bounds and scalar. Both functions return Int.

- decodeDigit(c) maps ASCII 48 through 57 to 0 through 9. Every other
  Int returns -1. Check this result to reject invalid input or stop a token.
- appendDecimal(prefix,c,negative) leaves the prefix unchanged on an invalid
  code, skipping multiplication. An unchanged value alone cannot signal an
  error because a leading zero also leaves zero unchanged.
- Start at zero, consume the sign separately and keep the Bool negative
  fixed for the token. Each valid step multiplies the signed prefix by ten
  and adds the digit for false or subtracts it for true. The caller owns
  sign consistency. Either checked operation can raise Overflow.

The minimum example prints -2147483648. Its final step adds -8 to
-2147483640, so no positive magnitude outside Int is needed.
The negative example consumes unsigned digit bytes via the run API and
returns their nonpositive value. Empty input or the first invalid byte
produces 1, outside that result range. Earlier overflow still faults.
See stdlib.test.js for byte inputs and expected results.

### Fuel for the negative example

The interpreter accepts at most 256 bytes and charges one of 10,000 fuel
units per visited expression, including arguments and called bodies.
Exceeding the byte cap raises InputLimit before evaluation. Exhausting
fuel raises Limit even when the input fits. Imports share that budget.

The fixture negative-1bbe337.runelle preserves the original entry for
comparison with the same libraries. It decodes valid bytes twice, once
to validate and again through appendDecimal. The revised entry passes a
single decoded value to consume and subtracts it from the scaled prefix.
After an invalid byte, later steps keep the sentinel without reading
more bytes or doing arithmetic.

Source-derived predictions for the current evaluator and module bodies
are separate from runtime verification. For nonempty input the revised
entry uses nine visits outside the loop. A valid step costs 36 visits
(four for the sentinel guard, 23 for the call and arguments including
decoding, nine for consume). Invalid and skipped steps cost less.
That gives a maximum of 9,225 visits for this entry. Other callers must
account for their own work.

| Input | Baseline prediction | Revised prediction |
| --- | --- | --- |
| 256 zeros | Limit | 0 |
| 255 zeros then x | Limit | 1 |
| 2147483648x | 1 | 1 |
| x2147483649 | 1 | 1 |
| 2147483649x | Overflow | Overflow |
| 257 zeros | InputLimit | InputLimit |

The separate positive appendDecimal case with prefix 214748365 and
ASCII 48 expects Overflow during multiplication, before adding zero.

## Scalar, bounds and ASCII contracts

All arguments are signed 32-bit Int values. Scalar functions return Int.
Bounds and ASCII predicates return Bool.

- scalar.minimum(a,b) and maximum(a,b) compare directly. absolute(x)
  raises Overflow for -2147483648. multiplyAdd(x,scale,offset) checks the
  product before adding the offset. An overflowing intermediate fails even
  if the mathematical result fits.
- scalar.remainder(x,y) uses division truncated toward zero. A nonzero
  remainder has the dividend's sign. Zero divisors raise Division and
  -2147483648 divided by -1 raises Overflow.
- bounds.inRange(x,low,high) includes low and excludes high. Empty or
  reversed intervals return false. validIndex(i,size) uses [0,size).
  validSpan(start,width,size) requires nonnegative inputs and an exclusive
  end at most size. Empty spans at size are valid. Checking remaining
  capacity avoids overflowing start + width.
- ascii.isDigit recognizes 0–9 and isAlpha recognizes A–Z and a–z.
  isSpace accepts codes 9 through 13 and 32. isIdentStart accepts letters
  and underscore. isIdentContinue also accepts digits. All return false
  outside ASCII. They perform no Unicode decoding or byte truncation.

The boundary fixture rows contain module, function, arguments and expected
value or fault code. The driver also compares every byte against independent
character classes and checks out-of-range integers and all examples.

## Fixed-width chunks

Use `chunks` to split a byte buffer or a sequence of records into consecutive
blocks. Pass the size and width in the same units. Sizes must be nonnegative
and widths positive. All arguments and results are signed 32-bit Int values.

- `chunkCount(size,width)` counts nonempty chunks, including a short final
  chunk. An empty sequence has zero chunks.
- `chunkStart(size,width,index)` returns the zero-based offset of a chunk.
- `chunkLength(size,width,index)` returns the number of items in that chunk.

All three functions return -1 for invalid size or width. The last two also
return -1 for a negative index or one at or beyond the count. Check for -1
before using results as offsets or repeat counts. Argument expressions
still evaluate in order and can fault before the function runs.

For 33 items at width 16 the starts are 0, 16 and 32 and the lengths are
16, 16 and 1. With 32 items there are exactly two chunks. For positive
sizes the count uses `1 + (size - 1) / width` with integer division.
Only a valid index reaches multiplication, so its offset is at most
`size - 1`. Comparing width with the remaining size avoids computing an
end beyond the Int maximum.

The example sums raw byte values in blocks of 16. From the repository
root these commands print `OK` and `505` for the existing ten-byte sample,
then run the focused tests.

```sh
node cli.js check-modules stdlib/examples/chunks.runelle stdlib/chunks.runelle
node cli.js run-modules stdlib/examples/chunks.runelle --input examples/statistics/sample.txt stdlib/chunks.runelle
node --permission --allow-fs-read=. stdlib/chunks.test.js
```

Only the entry reads bytes. The module computes offsets without allocating
or copying data. A representable chunk count can exceed a caller's repeat
or fuel budget. The example retains the 256-byte input limit. These
commands exercise the hosted pure interpreter.

## Sliding windows

Import `windows.windowCount` and `windows.windowStart` when every sample
must have the same width. The first window starts at zero. Each subsequent
start advances by `stride` items. Smaller strides produce overlap, strides
equal to the width give adjacent windows, and larger strides leave gaps.
Any incomplete tail is ignored. Use `chunks` if you need the short tail.

- `windowCount(size,width,stride)` returns the number of complete windows.
  A sequence shorter than the width has zero windows.
- `windowStart(size,width,stride,index)` returns the offset for a zero-based
  window index. A negative index or an index at or beyond the count returns -1.

All inputs and results are signed 32-bit Int values in item units. Both
functions return -1 for negative size, nonpositive width or nonpositive
stride, even on empty input. Check for -1 before passing a result to
`repeat` or `byte`. Faults in argument expressions still propagate in order.

For size 9, width 4 and stride 2 the starts are 0, 2 and 4. Offset 6 would
require a tenth item. Once width fits, the count is one plus the integer
quotient of `size - width` by stride. The difference is at most 2147483646.
Only valid indices reach multiplication, so the start cannot exceed
`size - width`. These functions allocate no windows and read no input.

The example finds the largest sum of four consecutive unsigned bytes at
even offsets. It returns -1 for fewer than four bytes and otherwise a
value from 0 through 1020. The entry imports `scalar.maximum` separately.
From the repository root the first two commands print `OK` and `237`.

```sh
node cli.js check-modules stdlib/examples/windows.runelle stdlib/windows.runelle stdlib/scalar.runelle
node cli.js run-modules stdlib/examples/windows.runelle --input examples/statistics/sample.txt stdlib/windows.runelle stdlib/scalar.runelle
node --permission --allow-fs-read=. stdlib/windows.test.js
```

The example uses the hosted pure interpreter with the existing 256-byte
input limit. Other widths, strides and per-window operations must fit the
caller's shared repeat and fuel limits.

## Rounded integer mean

Import `mean.roundedMeanOr(total,count,fallback)` and supply both
`mean.runelle` and `scalar.runelle`. All arguments and the result are Int.
For a positive count this returns the nearest integer to total divided
by count. Exact halves go to the even neighbor, so 5/2 gives 2, 7/2
gives 4 and -3/2 gives -2. A zero or negative count returns the caller's
fallback. All three arguments evaluate in order, including the fallback.
An overflowing sum faults before the call.

The helper divides first. The truncated quotient times the positive count
lies between zero and the total, inclusive. Only the remainder needs an
absolute value. Comparing its magnitude with the distance to the next
integer avoids doubling it. A count of one always divides exactly, and
larger counts leave room to round in either direction.

The example treats each input byte as a signed two's-complement sample.
At 256 samples the sum fits in [-32768,32512]. Empty input returns -129,
outside the sample range. The ten-byte sample totals 505 and rounds to 50.

```sh
node cli.js check-modules stdlib/examples/mean.runelle stdlib/mean.runelle stdlib/scalar.runelle
node cli.js run-modules stdlib/examples/mean.runelle --input examples/statistics/sample.txt stdlib/mean.runelle stdlib/scalar.runelle
node --permission --allow-fs-read=. stdlib/mean.test.js
```

### Data processing coverage

| Module | Use | Example |
| --- | --- | --- |
| chunks | Adjacent blocks including a short tail | Unsigned byte sum |
| windows | Complete windows with configurable stride | Peak four-byte sum |
| mean | Nearest integer from a checked total and count | Signed byte mean |

All three examples run through the hosted pure interpreter. They share
the existing input and fuel limits. Native and Wasm emission for these
imports remains unsupported.
