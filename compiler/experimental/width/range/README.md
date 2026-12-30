# Bounding visits through numeric helpers and two-word loops

Opt in with compilePairRange above frozen #366
b61f575815aaaa5840776d605b206302b1ef3031. Same [formatter study](../README.md),
both runtime arguments, ten original functions, private pair ABI and controls.
No production changes or new input forms.

## Why a second pilot

A local register-only experiment preserved all charges, reduced static RSP
references from 159 to 14 and won only 2/6 valid and 3/6 mixed pairs.
It was rejected without confirmation. The new pass instead establishes a
whole-function visit bound and then reuses the existing bounded allocator
and forward register identity checker. Timings measure the combined effect.
Text shrank from 3028 to 991 bytes. Static RSP references fell from 159
to 14 and expression checks from 99 to zero. All three signed IDIV sites
and their explicit fault checks remain. Neither peer uses IDIV here.

## Proof

* Analyze only after full validation and bounded local expansion. The
  entry operands start as unknown signed words. The two root placeholders
  do not constrain them. Count the root, its arguments and every expanded
  expression, including both arms of lazy choices. Stop at visit 10001.
* Abstract values enclose every successful result. Addition and subtraction
  use exact JS integer endpoint arithmetic, clipped to Int32 on successful
  paths. Empty ranges widen to unknown. Division, multiplication and
  comparisons give no numeric information. Fieldwise interval unions
  enclose either branch. The real arithmetic and lazy evaluation stay
  intact, so faulting paths can only terminate earlier.
* Calls receive their actual argument intervals. To refine a caller
  from a Boolean predicate, follow only direct parameter aliases and
  literals. If a literal arm cannot produce the observed Boolean, the
  condition must have selected the opposite arm. Only signed less-than
  against a known constant narrows a caller parameter. Other expressions
  and unrelated parameters provide no fact.
* Evaluate count and seed first. For each possible iteration through
  the upper count bound, visit the step on the previous abstract state
  and exact iteration number. Union the seed and every prefix state for
  the result. Invalid negative counts take no steps. Unproved upper
  counts above 10000 or excessive analysis cost retain the exact metered
  object. This unrolling happens only in the proof. Native loops remain.
* Independently, width starts at zero or one and grows by at most one
  per iteration for ten iterations. Thus it is at most 11. On the digit
  path validIndex implies i >= 0 via inRange. The shift count width-1-i
  is at most ten. Counting the 99 expanded expressions with both arms
  and one copy of each loop body, then adding nine extra 15-node width
  steps and nine extra 3-node shifts, gives 261. This is a conservative
  upper bound, independent of the sampled 239 visits. The result ABI
  observes first fault or value only. It exposes no remaining fuel.
  The harness verifies identical non-charge operations and the #366 hash.

## Evidence and reproduction

From compiler/experimental on Linux x64 with an allowed core run

```sh
node width/qualify.js range
taskset -c 2 node width/qualify.js range pilot >/tmp/range-pilot.csv
taskset -c 2 node width/qualify.js range confirm >/tmp/range-confirm.csv
python3 width/range/stats.py /tmp/range-confirm.csv
```

All 752 records checked against canonical decimal output, interpreter,
direct and ABI-probed calls. Includes 240 original imported-module cases.
Held-out tests cover remapped helper arguments, computed actuals, wrong
arm, nested repeats, invalid count versus seed faults, competing arithmetic
faults and 9999/10000/10001 visits. Independent GNU as encoding of the
operation list and allocation, ELF mutations and linked-byte checks
precede execution. Prior width, power copies, Euclid registers, dense,
scanner immediate, remainder and eight serial parity tests passed. CLI
run-modules returned 56 for decimalByte(-2147483648,10).

Linux x64 Xeon Platinum 8573C core 2, Node 24.22.3, GNU as 2.44, GCC 14.2
-O3 and rustc 1.85.0 -O with overflow checks and panic abort. Same -O2
driver without LTO. Each timed batch checks and consumes 256 passes of
256 stdin records. Build, warmup, setup and startup excluded. Separate
Node spawn/ready/exit medians 1.88–3.10 ms. Seeded shuffle, reversed
every alternate round. Six pilot rounds won 12/12 vs #366. Twelve
confirmation rounds follow in ns/call with candidate ranges. Reduction
is median of 1 minus candidate/prior per pair.

| Set | #366 | Candidate (range) | GCC | Rust | Reduction | Wins vs prior / GCC / Rust |
|---|---:|---:|---:|---:|---:|---|
| Valid | 102.63 | 50.47 (44.15–81.12) | 8.50 | 6.63 | 43.2% | 12 / 0 / 0 |
| Mixed | 78.78 | 40.92 (34.24–66.80) | 5.13 | 6.10 | 51.5% | 12 / 0 / 0 |

Raw pilot.csv and confirm.csv include substantial host variability.
Both optimized controls remain much faster on this cache-hot workload.
