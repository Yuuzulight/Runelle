# Signed integer output byte baseline

Above #365 at 943618c12aeba6c8e50b9df56bb46239e9522d75. No power
optimization included. A separate local direct-branch pilot reduced
pow_checked text from 602 to 459 bytes but split 3/6 on each distribution.
No confirmation or promotion of that experiment.

## Supported scope

[The documented signed.decimalByte(x,i) helper](../../../stdlib/SIGNED.md)
returns the ASCII byte at a zero-based index in canonical signed decimal
output, or -1 for an invalid index. The value and index are independent
runtime signed Int32 inputs. This is a formatter query, not a parser.
The harness pins five library files, taking the complete transitive ten
functions and Width declaration from signed, bounds and scalar, dropping
export visibility. The imported interpreter checks the original modules.

The previous profile rejects both the declaration count and three-Int
internal helpers. Opt-in compilePairHelpers uses the existing private
pairi32 ABI and fully metered local encoder, allowing up to ten functions
and reusing the existing three-Int internal call rule. Root placeholders,
type checks, depth, expansion, local and code limits remain. No third ABI
input, general module lowering, output string ABI or production change.

The independent optimized C and Rust controls compute width first (ten
signed shifts for nonzero values, holding state at zero), validate the index,
then handle the sign or shift to the selected digit. Truncation is toward
zero. Width is at most 11 including the sign. The validated digit index
yields 0–9 shifts. Division by positive ten is always representable,
the truncated quotient times ten fits and the signed remainder lies in
[-9,9]. Only that remainder is negated. Thus C arithmetic fits without
wraparound even for INT_MIN, and Rust overflow checks stay enabled.

## Verification and timing

From compiler/experimental on Linux x64 use an allowed core.

```sh
node width/qualify.js
taskset -c 2 node width/qualify.js baseline >/tmp/width.csv
```

240 boundary records with full imported interpreter checks, plus two
sets of 256 synthetic runtime records. All 752 agree with canonical JS
decimal text, extracted interpreter, ABI probe and direct calls. The
interpreter module CLI returned 56 for decimalByte(-2147483648,10).
Holdouts test internal arity, root and target refusal, seed Division and
Overflow before negative count, and 9999/10000/10001 visits. GNU as
independently assembles the same operations. ELF mutation rejection and
linked-byte checks precede execution. Prior power copies, Euclid registers,
dense, scanner immediate, remainder and eight serial parity tests passed.

Xeon Platinum 8573C core 2, Node 24.22.3, GNU as 2.44, GCC 14.2 -O3,
rustc 1.85.0 -O with overflow checks and panic abort. Separate -O2 driver,
no LTO, 256 passes of 256 stdin records with validation and checksum.
Six interleaved rounds with seeded shuffle and reverse order. Cache-hot
ns/call excluding build, setup and warmup. Separate Node spawn/ready/exit
medians 1.70–2.13 ms. Raw data in baseline.csv.

| Distribution | Runelle median (range) | GCC | Rust |
|---|---:|---:|---:|
| Valid indices | 83.02 (71.50–93.57) | 8.56 | 6.47 |
| Mixed, 88 outside | 71.31 (67.19–76.07) | 5.09 | 5.24 |

Both controls won all 12 baseline comparisons. This is a new workload
gate, with no speedup claim. The 3028-byte Runelle function has 99
static expression charge sequences, 159 RSP memory operands and three
IDIV sites. Both peer functions had zero IDIV sites or RSP references.
GCC uses reciprocal multiplication and shifts. Actual profiled visits
were 181–239 valid and 27–239 mixed. These sampled ranges are not a
fuel proof. A future pass would need to establish the width and index
relationship through helper arguments or use a guarded metered fallback.
