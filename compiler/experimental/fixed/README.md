# Checked literal arguments on private Linux x64 pairs

Base #351 at fbe7e54c2552502191101c29008a024a09745056. Opt in via
`compilePairLiteral(source,'linux-x64')` only. No production CLI or ABI change.
See [fixed-point contract](../../../stdlib/MATH_JSON.md) and the
[scale 3 examples](../../../stdlib.test.js#L304-L307). The harness pins
[math.runelle](../../../stdlib/math.runelle) by SHA-256 and copies each
operation with its three transitive declarations, dropping export visibility.
The entry fixes decimal places at 3 as in those tests. Both signed operands
vary at runtime. General module compilation and a third runtime argument
are outside this experiment. In particular the Euclidean GCD loop requires
a Pair accumulator unavailable in this scalar profile.

## Why this helps

In #351 compilePairBranch sees repeat in trapLimit even on a valid-scale
call. Disassembly shows a metered frame path with calls through entry,
fixedMul/fixedDiv and scaleFactor, repeated DEC/Jcc checks and a comparison
ladder. A successful scale 3 call costs 38 original expression visits.
The new pass substitutes only atomic actuals into the checked tree, resolving
literal signed comparisons and lazy choices before the existing inliner.
Each measured .text shrank from 1383 to 80 bytes. The remaining IMUL/JO,
division checks and IDIV operate on runtime data. GCC and Rust can lower
division by 1000 to reciprocal arithmetic, a remaining multiplication gap.

* The old encoder validates the complete IR and private signature first.
  Root zeroes are placeholders. Actuals can only be literals or immutable
  parameters, so omitting a read or using its value twice cannot duplicate
  a fault. No arithmetic is evaluated by this pass. Signed Int32 operands
  compare exactly as JS numbers. A resolved test contains only total reads
  and comparisons along the chosen path. Dynamic choices retain both arms
  and original order. A reachable repeat, non-atomic actual, excess depth
  or expansion, or no selected arm returns the prior bytes.
* Count the root and both arguments, every expanded call, its actuals,
  tests and both possible arms of unknown branches. Stop above 1024.
  This upper-bounds original execution below the 10000 fuel limit, even
  before removing visits. Only value or first fault is observable in this
  ABI. This proof would not suffice for a remaining-fuel or trace ABI.
  Residual IR is reverified. No new byte encoder or ABI is introduced.
* Test 196 boundary pairs plus two 256-record sets per operation against
  BigInt, interpreted extracted source, native code and controls. Also
  compare 1008 scale cases (-1 through 10) with the full imported module,
  including overflow before invalid scale, invalid scale before division,
  MIN/-1 and zero. Probe an unrelated negative-divisor function (42 rows),
  dynamic tests, faulting actuals, and a large expansion reaching Limit
  or earlier Overflow. Verify independent GNU assembly, object structure,
  linked bytes, mutation rejection and ABI probe before timed runs.

## Reproduce from repository root

```sh
printf 'program import math.fixedDiv return fixedDiv(3000,1250,3)\n' >/tmp/mathcheck.runelle
node cli.js run-modules /tmp/mathcheck.runelle stdlib/math.runelle
cd compiler/experimental/fixed
node qualify.js
for mode in baseline pilot confirm; do
  taskset -c 2 node qualify.js "$mode" >"/tmp/$mode.csv"
done
python3 stats.py /tmp/confirm.csv
```

CLI returns 2400 using the interpreter. Native qualification uses the private
API. Use a permitted core. Linux x64 Xeon Platinum 8573C, Node 24.22.3,
GNU as 2.44, GCC 14.2 -O3 and rustc 1.85.0 -O -C overflow-checks=yes
-C panic=abort, same separately linked -O2 driver without LTO. Controls
use the same compile-time scale, checked i32 intermediate and truncation
with identical i64 fault tags. Each batch repeats 256 stdin records 16384
times, checks each result and consumes the checksum. Mixed replaces every
fourth record with a boundary pair. These are cache-hot synthetic batches,
not an internal Runelle loop or application speed. Timing excludes build,
input setup and warmup. Separate ready/exit samples include Node spawn
overhead and no work. Order is seeded shuffled then reversed in pairs.

Raw baseline.csv precedes the pass. pilot.csv won 24/24 vs prior.
Confirmation medians in ns/call with Runelle paired wins out of 12 against
prior, C and Rust respectively follow. See confirm.csv and stats.py for
ranges, MAD and startup. Ready/exit medians span 1.61–1.82 ms.

| Work | Prior | New | GCC | Rust | Wins |
|---|---:|---:|---:|---:|---|
| Mul regular | 10.705 | 2.371 | 1.254 | 1.215 | 12 / 0 / 0 |
| Mul mixed | 11.959 | 2.158 | 1.450 | 1.481 | 12 / 0 / 1 |
| Div regular | 11.038 | 2.341 | 2.509 | 2.193 | 12 / 9 / 4 |
| Div mixed | 13.115 | 2.045 | 1.692 | 1.646 | 12 / 0 / 0 |

The robust win is against the old metered fallback. Regular division is
competitive in this sample. There is no broad lead over either control.
