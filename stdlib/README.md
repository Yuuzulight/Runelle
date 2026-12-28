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
