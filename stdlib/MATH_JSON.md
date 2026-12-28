# Pure Math and JSON Standard Library Modules

`stdlib/math.runelle` and `stdlib/json.runelle` are self-contained pure Runelle library modules targeting the `Int`/`Bool` module boundary. Neither module has external library dependencies.

## Module-boundary constraints

In pure Runelle, library modules (`module <name>`) are subject to two static boundary rules:

1. **Scalar export signatures (`ExportType`)**: `export fn` parameters and return types must be `Int` or `Bool`. Aggregate types (`struct`, `enum`, `collection`) and host `Bytes` cannot cross module exports.
2. **Entry-owned byte input**: Only an entry `program input Bytes` or `system input Bytes` may declare `input Bytes` and call `input()`, `length(...)`, and `byte(...)`.

`stdlib/json.runelle` respects both constraints by exporting `Int`/`Bool` byte-class predicates and a packed-integer byte-at-a-time RFC 8259 validator state machine (`init_state`, `step_byte`, `finish_state`). Entry programs fold `byte(input(), i)` over `length(input())` using `repeat(...)`:

```runelle
program input Bytes
import json.init_state
import json.step_byte
import json.finish_state
fn step(s:Int,i:Int)->Int { return step_byte(s,byte(input(),i)) }
return finish_state(repeat(length(input()),init_state(),step))
```

## `stdlib/math.runelle` (`module math`)

All operations use checked signed 32-bit `Int` arithmetic (`[-2147483648, 2147483647]`):

| Export | Behavior and bounds |
| --- | --- |
| `is_valid_range(lo:Int, hi:Int) -> Bool` | Returns `true` iff `lo <= hi`. |
| `min_int(a:Int, b:Int) -> Int` | Minimum of `a` and `b`. |
| `max_int(a:Int, b:Int) -> Int` | Maximum of `a` and `b`. |
| `abs_checked(x:Int) -> Int` | Absolute value of `x`; traps with `Overflow` on `-2147483648` (`INT_MIN`). |
| `sign_int(x:Int) -> Int` | Returns `-1`, `0`, or `1` across all signed 32-bit integers including `INT_MIN` and `INT_MAX`. |
| `clamp_int(x:Int, lo:Int, hi:Int) -> Int` | Clamps `x` to `[lo, hi]`; traps with `Limit` when `lo > hi` (inverted range). |
| `rem_int(a:Int, b:Int) -> Int` | Truncated remainder `a - (a / b) * b`; traps with `Division` when `b == 0` and `Overflow` on `rem_int(INT_MIN, -1)`. |
| `gcd_int(a:Int, b:Int) -> Int` | Non-negative Euclidean GCD using a fixed 47-iteration bound (covers worst-case 32-bit Fibonacci pairs); traps with `Overflow` if either argument is `INT_MIN`. |
| `pow_checked(base:Int, exp:Int) -> Int` | Checked integer power for `exp >= 0`; traps with `Limit` for `exp < 0` and `Overflow` when the result exceeds signed 32-bit bounds (including O(1)-fuel rejection when `|base| >= 2` and `exp > 31`). |

## `stdlib/json.runelle` (`module json`)

Bounded RFC 8259 JSON token classifiers and byte-stream validator (`MAX_DEPTH = 16`):

| Export | Behavior |
| --- | --- |
| `is_ws(b:Int) -> Bool` | RFC 8259 whitespace (`0x20`, `0x09`, `0x0A`, `0x0D` only). |
| `is_digit(b:Int) -> Bool` | ASCII `'0'..'9'`. |
| `is_digit19(b:Int) -> Bool` | ASCII `'1'..'9'`. |
| `is_hex(b:Int) -> Bool` | ASCII hex digit (`0-9`, `A-F`, `a-f`). |
| `is_control(b:Int) -> Bool` | Unescaped control byte (`0x00..0x1F`). |
| `is_escape_char(b:Int) -> Bool` | Valid JSON escape indicator after `\` (`"`, `\`, `/`, `b`, `f`, `n`, `r`, `t`, `u`). |
| `is_delim(b:Int) -> Bool` | Whitespace or `,`, `]`, `}`. |
| `is_value_start(b:Int) -> Bool` | Valid starting byte of a JSON value (`0-9`, `-`, `"`, `{`, `[`, `t`, `f`, `n`). |
| `max_depth() -> Int` | Returns `16`, the maximum container nesting depth. |
| `init_state() -> Int` | Initial validator state (`1`). |
| `is_error(state:Int) -> Bool` | Returns `true` iff `state < 0`. |
| `step_byte(state:Int, b:Int) -> Int` | Advances validator state by one unsigned byte (`0..255`), returning `-1` (sticky error state) on malformed syntax, invalid escape, unescaped control byte, out-of-range byte, mismatched container delimiter, trailing garbage, or nesting depth `> 16`. |
| `finish_state(state:Int) -> Bool` | Returns `true` iff `state` represents a complete top-level JSON value at depth `0`. |
