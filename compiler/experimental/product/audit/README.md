# Audit beyond the projection fixture

Compiler and C/Rust controls unchanged from 82ad5a3a990636423cb712a81c16f1da8cbf9355
on #218 (92b0de46db56416e9e608d2897586eceaa50ccb7). See [original evidence](../README.md)
for the [Aether predicate](https://github.com/Yuuzulight/Aether/blob/41d81aa93c541a4acc14e6b65a3b3051b5bb940e/src/backend/cuda_backend.cpp#L35-L37),
caller, hashes, license and tool flags. Aether.LICENSE and Aether.NOTICE
match that revision verbatim.

## Independent checks

For a signed w-bit word x let U(x) be x modulo 2^w in [0,2^w).
When 0 <= K < 2^(w-1), U(x)U(y) <= K includes every pair with a zero
word. A negative word times any nonzero partner in this interpretation
exceeds K. This explains why both zero tests must precede both sign tests.
For positive x,y, dividing K by x gives quotient q and remainder in [0,x).
If y <= q then xy <= K, otherwise xy >= (q+1)x > K. This is exact for
integer division toward zero on this path. The guard is essential for
signed inputs, e.g. K=7, x=-1, y=-10 gives false for the plain signed
quotient comparison and true for the unsigned product.

The compiler requires the exact typed guards, operand identities, selected
constants, pair root and literal K. The signed interpretation of a high
bit matters only in those guards. Even K=INT_MAX fits the positive 64-bit
immediate after extension. Each factor is zero-extended before multiply.
The upper bound (2^32-1)^2 fits in uint64. Only unsigned flags from the
subsequent comparison are consumed. No source multiply can overflow since
the source uses a quotient. A path with four failed guards costs 3 visits
at entry, 16 in guards, 6 in the last test and 1 selected result. No loop,
effects, unguarded divide or possible limit fault qualifies.

* Exhaustive arithmetic check over widths 2 through 7, all signed pairs
  and nonnegative signed K, 1,198,368 cases. This checks the identity only.
* 1,248 new full-width records at six thresholds in both parameter orders
  against BigInt, interpreter, #218 and candidate, including dirty registers.
  Independent GNU assembly checks both immediate widths. Another 20 records
  cover six rejected shapes with signed semantics, lazy and competing
  overflow/division faults and a fuel-sensitive repeat. Byte equality to
  the original is required. Original tests also ran.
* Six fixed shuffled datasets with 256 changing pairs each. Low and high
  are positive on opposite sides of the cutoff. Boundary takes four
  neighboring row counts per aligned width. These three use the caller's
  256-column alignment. Guards contains 128 zero products, 96 nonzero
  high-bit pairs and 32 positive pairs. Wide stresses products beyond
  uint32 and includes products beyond INT64_MAX. These last two are ABI
  tests. All six variants qualify all 1,536 records in addition to the
  original 873 edges and 256 dynamic inputs.
* Fallback is a compile-time selection. Reversing only the zero guards
  keeps semantics and excludes the program. Both emit identical 584-byte
  text (object SHA-256 cbde4636482096dc8a9e476738607860f58cab38598c3877f9570d9563643307).
  Both also pass the 256 mixed fallback inputs. No runtime guard redirects
  individual inputs to a slower compiler path.

## Reproduction

From compiler/experimental/product in a trusted checkout on Linux x64 run

    taskset -c 2 node qualify.js audit
    taskset -c 2 node qualify.js audit-triage > /tmp/product-pilot.csv
    taskset -c 2 node qualify.js audit-confirm > /tmp/product-confirm.csv
    python3 audit/stats.py

The last command summarizes the committed CSVs. Each row prints name,
median ns/call, MAD, median fresh ready-and-exit process ms, paired
control/candidate ratio and candidate wins. A single VM, Xeon Platinum
8573C CPU 2, Linux 6.18.64, Node 24.22.3, binutils 2.44, GCC 14.2 -O3,
rustc 1.85 -O with overflow checks and panic abort. Same runtime records,
balanced rotating/reversing order and 524,288 checked calls per sample.
All 576 samples matched per-record results and checksums. Qualification,
pilot and confirmation logs including disassembly were identical.
Total driver wall times were 3.242, 4.450 and 5.167 seconds, including
builds and qualification. The fresh process timer includes Node spawning
with warm caches and no predicate calls. Timed loops exclude startup.

| Shape | [6 rounds](triage.csv) prior / candidate ns | [12 rounds](confirm.csv) prior / candidate ns | C / Rust product ns (12) | Median paired speedup vs prior |
|---|---:|---:|---:|---:|
| Low | 7.6860 / 1.1997 | 7.6277 / 1.1881 | 1.2098 / 1.2526 | 6.360× |
| High | 7.3436 / 1.2675 | 7.4822 / 1.2089 | 1.2186 / 1.1970 | 5.987× |
| Boundary | 13.3295 / 1.3246 | 13.0964 / 1.2240 | 1.2675 / 1.2006 | 10.694× |
| Guards | 6.2750 / 1.1913 | 5.6397 / 1.3141 | 1.2998 / 1.2393 | 4.334× |
| Wide | 15.4256 / 1.2139 | 7.7025 / 1.2017 | 1.1942 / 1.1901 | 6.335× |
| Fallback | 8.1791 / 7.1931 | — | — | identical objects |

Candidate beat #218 in 60/60 eligible confirmation pairs and won 32/60
against the C product and 31/60 against the Rust product. Example downside
on guards is 1.3141 vs 1.2393 ns for Rust (6.0% higher median). The wide
pilot showed substantial VM noise. No reliable C/Rust lead. Fallback won
4/6 vs identical code and was far behind direct C/Rust (1.3751/1.2922 ns
in the pilot). There is no basis for inferring a fallback gain. No
production input rates, cold-cache, GPU or application measurements.
