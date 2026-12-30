# Proving fuel bounds from runtime comparisons

Opt in with `compilePairPath(source,'linux-x64')`. Base #362 at
277562db292f23fdaecb1de3fbe7a3a5efcda886. No change to the private ABI,
production defaults, or prior reports.

## Motivation

A separate local negative experiment recovered the IDIV remainder in
Euclid. It saved 26 bytes per object but won just 9/24 pilot pairs,
including only 1/6 on mixed GCD and 1/6 on regular LCM. No confirmation
or inclusion of that patch here.

[The documented power helper](../../../stdlib/MATH_JSON.md) accepts a
signed base and exponent at runtime. The harness pins [math.runelle](../../../stdlib/math.runelle)
and extracts the original PowCheckedState and six transitive functions
with export visibility removed. The root uses existing pair placeholders.
Both values come from stdin records. The checked multiply loop retains
the original exponent, early cases, overflow and Limit order.

The previous literal-only analysis could not bound the parameter count
or terminal negative repeat. This left 68 static expression checks
(including eight per step) and prevented register allocation. The new
proof enables the existing allocator. Static RSP memory operands fall
from 128 to zero and text from 2248 to 714 bytes. This measures the
combined effect of proving the bound and unlocking register allocation.
Residual overhead includes branch predicates and staged state copies.

## Safety argument

* Only after the existing typed local expansion and a failed original
  bound, compute the upper cost of the original tree. For a comparison
  of a parameter with a literal, the true arm of x < c implies x ≤ c−1,
  and the false arm of c < x implies x ≤ c. Tighten only that parameter
  in that arm. Use exact JS integers including MIN−1. Do not pass any
  fact into a new function or step body. No facts derive from root zeros.
* Count the test and more expensive arm, every argument, each called
  body, and both count and seed. A negative count faults after evaluating
  the seed, so at most max(0,upper) step calls can occur. Unknown or
  excessive bounds saturate to 10001. Cost arithmetic stays exact with
  bounded arities and products at most 10000 × 10001. Keep metering if
  the complete bound exceeds 10000. The ABI exposes value or first fault,
  not remaining visits. Non-charge operation lists are asserted identical.
* On the longest power path the root costs 3, six tests cost 24, and
  field, repeat, count, constructor and two seed fields cost 6. Each
  step costs 8. Maximum 3 + 24 + 6 + 31 × 8 = 281. Earlier returns and
  traps cost less. The interpreter reaches 281 for (-2,31) with value
  INT_MIN. No benchmark names, scale values or fixed exponents in the pass.

## Verification and reproduction

From compiler/experimental on Linux x64 with a permitted core run

```sh
node power/qualify.js
for mode in baseline pilot confirm; do
  taskset -c 2 node power/qualify.js "$mode" >"/tmp/power-$mode.csv"
done
python3 power/stats.py /tmp/power-confirm.csv
```

The prior object is SHA-pinned. Compare 518 edge pairs with the imported
interpreter and 1030 total records with BigInt, extracted interpreter,
both native objects and checked C/Rust loops. Test 9999/10000/10001
visits, wrong arm and parameter, calls and nested repeats, invalid
counts with failing seeds and target/signature refusal. Independent GNU
assembly from the verified operation list, ELF/linked-byte comparisons,
mutation rejection and ABI probes precede timing. Prior registers, dense,
scanner immediate, remainder and eight serial Linux/pair/parity tests
passed. Interpreter run-modules returned -2147483648 for pow_checked(-2,31).

Linux x64 Xeon Platinum 8573C core 2, Node 24.22.3, binutils 2.44,
GCC 14.2 -O3, rustc 1.85.0 -O with overflow checks and panic abort.
Same separate -O2 driver without LTO. Each sample checks and consumes
2048 passes over 256 synthetic records. Regular inputs use signed bases
of magnitude 2 through 5 and valid positive exponents. Mixed replaces
half the rows with boundary draws, including 65 Overflow and 9 Limit
results. Same checked multiplication loop in all implementations. These
are cache-hot calls, excluding build, warmup, setup and process launch.
Separate Node spawn/ready/exit medians span 1.71–2.02 ms.

Raw baseline.csv precedes the optimization. Six randomized pilot rounds
with alternate reversed orders won 12/12 vs #362. Twelve confirmation
rounds per shape follow. Times are ns/call with candidate ranges. Reduction
is the median of 1 minus candidate/prior within each pair.

| Case | #362 | New (range) | GCC | Rust | Reduction | Wins vs prior / GCC / Rust |
|---|---:|---:|---:|---:|---:|---|
| Regular | 38.57 | 19.00 (17.24–20.70) | 5.51 | 7.13 | 51.3% | 12 / 0 / 0 |
| Mixed | 31.26 | 14.60 (13.42–15.82) | 4.80 | 5.87 | 54.1% | 12 / 0 / 0 |

See pilot.csv and confirm.csv for all observations. Both peers remain
faster. No claim for other workloads or general module support.
