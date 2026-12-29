# Mana duration to frame budget

## Pinned operation

Mana [computeFrameBudget](https://github.com/Yuuzulight/Mana/blob/1073c9f455085d68dda9c6ab02a371c5208cfbaa/plugins/video-watch/video-watch.js#L44-L52)
at 1073c9f455085d68dda9c6ab02a371c5208cfbaa returns a single integer.
[watchVideo](https://github.com/Yuuzulight/Mana/blob/1073c9f455085d68dda9c6ab02a371c5208cfbaa/plugins/video-watch/video-watch.js#L291-L292)
passes a [numeric duration](https://github.com/Yuuzulight/Mana/blob/1073c9f455085d68dda9c6ab02a371c5208cfbaa/plugins/video-watch/video-watch.js#L165-L179)
in seconds. The [constants](https://github.com/Yuuzulight/Mana/blob/1073c9f455085d68dda9c6ab02a371c5208cfbaa/plugins/video-watch/video-watch.js#L17-L19)
are 8, 20 and 2. The test contains a static copy of the numeric function.
Its LF-normalized lines 44–52 have SHA-256
`efee17342b24e8a3a750fd8597d1a6119551837648b9a8e9d841dc7197bb3d6e`.
The complete upstream file has SHA-256
`345139f7907b8134127c3d3fcb4db0aca8748a1a24ef372fdfddc24a314acd7b`.
No application module, media file, external service or decoder is used.

The [Runelle witness](budget.runelle) takes the high and low halves of
the binary64 duration, each interpreted as signed Int32, via the private
pairi32 ABI. All controls receive those same two words. The numeric
contract covers every bit pattern. Non-number JS conversions, exceptions
from user objects, extraction and downstream work are outside this kernel.
This uses the existing integer dialect. No floating-point language feature
or media processing was added.

## Equivalence

* Negative high words represent negative numbers, negative zero or
  negative NaNs. They all give 8. With high word zero, a zero low word
  gives 8 and a nonzero one is a tiny positive duration giving 1.
  High word 0x7ff00000 and low zero gives positive infinity and 20.
  All remaining positive NaNs give 8 through Mana's NaN-to-zero rule.
* For positive durations below 4, the scaled count is 8 and the result
  is max(1, floor(2d)). Multiplication by two is exact here, including
  subnormals. The transitions to results 2 through 8 are at k/2.
* From 4 up to 42.5 the result is 8. From 42.5 onward the ceiling
  exceeds 20. The remaining transitions to k = 9..20 occur at
  d = 5(k - 0.5). Each boundary and its quotient are exactly representable.
  The preceding binary64 value divided by five is at least 4/5 of one
  quotient ULP below the boundary quotient. The input exponent exceeds
  the quotient exponent by two or three at these thresholds and neither
  boundary is a power of two. Correct rounding cannot push that predecessor
  to the tie. At the tie JS rounds up. Monotonicity extends the argument
  to every interior value. Large durations stay capped even if 2d is infinite.
* Each positive boundary has zero low word and positive finite binary64
  encodings are ordered by their unsigned bits. For these nonnegative
  high words signed comparison gives the same order. Thus the threshold
  tree compares the high word exactly, using the low word only for the
  special cases above. The C and Rust trees independently use real-valued
  boundary literals. The formula controls reconstruct the double. C caps
  before conversion and uses truncation plus a half comparison. Rust
  uses round and floor directly on positive values.

## Compiler and qualification

At d85154732e39586b15d27f20e4de476d51bb0cf7 the opt-in decision emitter
required a unary helper, so the one-function witness emitted the generic
object. Its SHA-256 is pinned in [qualify.js](qualify.js). The [profile](profile.csv)
measured 11.176 ns/call median. Linked disassembly showed 126 static
fuel decrement/branch pairs, 55 pushes and 53 pops.

Only the experimental compilePairDecision entry gains a single-function
case. The verified root still supplies the pair signature. Eligible bodies
start with an if, compare a parameter against a parameter or literal
using signed lt or eq, and end only in a parameter or literal. Calls
and arithmetic are disallowed on this new path. Verification limits
depth to 32, so 3 root visits + 32 times 4 per test + 1 leaf = 132
visits at most. No fuel exhaustion, overflow or division fault is possible.
The chosen branch alone executes. Results are sign extended. Unsupported
shapes retain checked emission. No source names or threshold values are
recognized by the compiler. The witness text fell from 2245 to 496 bytes.

Every variant passed 1339 edge records and 256 distinct runtime records.
The edge set includes all 19 boundaries and neighboring doubles, both signs,
zeros, subnormals, infinities, NaNs and a deterministic bit-pattern sweep.
The source function, independent thresholds and Runelle interpreter agree
before native execution. Direct calls and dirty-register ABI probes compare
against those answers. GNU assembly, relocation checks, ELF validation,
negative mutations and linked-byte comparison precede Runelle calls.
Three other eligible trees and four byte-identical fallbacks passed
22 extra records including signed overflow, division and lazy branches.
Invalid IR, targets and entry signatures are rejected.

## Same-host timings

Debian 13.7, Linux 6.18.64 x86-64 VM, Xeon Platinum 8573C CPU 2,
Node 24.22.3, GNU binutils 2.44, GCC 14.2.0 -O3 and rustc 1.85.0 -O
with overflow checks and panic abort. The common C host reads words
for 256 changing synthetic durations from stdin and repeats 2048 passes.
Timing covers 524288 calls and result checks, excluding compilation,
startup, packing and input transfer. All 138 batches including the profile
returned checksum 6746112. Order rotates and reverses. Median ± MAD ns/call.

| Variant | [6 rounds](triage.csv) | [12 rounds](confirm.csv) | Candidate wins in confirmation |
|---|---:|---:|---:|
| Prior | 11.887 ± 0.788 | 11.935 ± 0.332 | 12/12 |
| Runelle decision | 6.068 ± 0.164 | 6.007 ± 0.620 | — |
| GCC tree | 3.429 ± 0.100 | 3.445 ± 0.093 | 1/12 |
| Rust tree | 4.424 ± 0.177 | 4.147 ± 0.439 | 0/12 |
| GCC formula | 3.666 ± 0.155 | 3.623 ± 0.333 | 0/12 |
| Rust formula | 8.045 ± 0.159 | 8.244 ± 0.153 | 11/12 |

The median paired prior/candidate ratio was 1.947x. The matched trees
remain faster. Rust's floating-point control calls GLIBC round and floor.
The input distribution covers short and capped durations but carries
no production-frequency weighting. There is no end-to-end speed claim.

## Reproduction

Run from this trusted checkout root on Linux x64. With no mode the
driver only qualifies the variants. It accepts no program or file path.

    node compiler/experimental/frame-budget/qualify.js
    for mode in profile triage confirm; do
      (ulimit -c 0 -t 75 && timeout 95 taskset -c 2 node compiler/experimental/frame-budget/qualify.js "$mode" > "/tmp/budget-$mode.csv" 2> "/tmp/budget-$mode.asm")
    done
