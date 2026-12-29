# Opt-in feedback recurrence reduction

The experimental JS entry `compilePairRotation(source,'linux-x64')` uses the
same private pairi32 ABI and target checks as [compilePair](PAIR.md). The
old entry points remain unchanged. No CLI switch or host input was added.

## Diagnostic

The [six-round profile](rotation-profile.csv) used the pinned
95acd83d2a45d04283cafa77c4332f56e5ff898c branch workload. Medians in ns/call
were 554.48 for the prior emitter, 664.26 for GCC and 502.61 for Rust.
In the linked prior function, 0x148f through 0x14a7 on this build contain
cmp, two lea instructions, cmovl, inc, cmp and jb. Every next comparison
and both addresses depend on the last cmovl. There are no spills or
per-step fuel checks here. The count and seed guards execute once.
Rust branches on the comparison and unrolls by two with immediate adds.
These are disassembly observations. No branch-miss counters were available.

The 256 distinct runtime pairs demand 184319 logical steps per pass,
or 1290233 hot loop instructions in the prior fast path. The new path
uses two endpoint tests and at most one unsigned remainder regardless of
count. 255 pairs use the remainder and one returns an endpoint.

## Proof and fallback

Only a terminal repeat of the two different entry parameters qualifies.
The entire verified step must test x < i and return x+a or x+b respectively
using signed constant additions or representable subtractions. Require
a > 1, b <= 0. The original six visits before the loop and seven per step
give M = floor(9994/7) = 1427. The original unsigned count check rejects
negative and larger counts to generic evaluation before any swap. This
preserves the earliest fault even if a later iteration would exceed fuel.
No continuation observes unused fuel. Zero steps return the seed.

Keep the original seed guard MIN - M*b <= seed <= MAX - M*a. It bounds
every prefix including both hypothetical choices, so neither endpoint
nor any selected operation can overflow. A miss retains the checked
index-zero loop. Require M*(a-b) <= INT_MAX so each endpoint product
also fits. Other typed shapes or widths retain the previous emission.

Let d_i = x_i - i, A = a-1, B = 1-b, W = A+B. At d < 0 the selected
step adds A, otherwise it subtracts B, including at equality. The interval
[-B,A) is invariant. Each step advances the residue by A modulo W.

* If hi = seed+n*a < n, even n positive updates leave d negative.
  All earlier d are negative and hi is the answer.
* If lo = seed+n*b >= n, even n negative updates leave d nonnegative.
  All earlier d are nonnegative and lo is the answer.
* Otherwise seed+n*A >= 0 and seed-n*B < 0. Starting below the interval,
  repeated positive steps enter it by n, since a step from d < 0 lands
  below A. Starting above, repeated negative steps enter it by n, since
  a step from d >= 0 lands at or above -B. Thus the final d is the unique
  representative in [-B,A), giving n-B + ((hi-n+B) mod W).

On this last path 0 <= hi-n < n*W. Adding B fits unsigned 32 bits since
n*W <= INT_MAX and 0 < B < W <= INT_MAX. Division uses zero high half
and W >= 2, so no trap is possible. The remainder plus n-B is the proved
Int32 result. All operands use low 32 bits and the return is sign extended.

The independent symbolic assembler matches typed trees, intersects all
prefix intervals in BigInt and checks endpoint span and dividend width.
The tests also use a BigInt step oracle and the interpreter, including
swaps, alternate constants, zero, width cutoffs, extrema, both clipping
thresholds, guard neighbors, count/fuel boundaries and competing faults.
The confirmation checked 2975 pairs across eleven patterns per revision
(the screen had 2973 before two extra competing-fault cases). GNU as,
ELF validation and linked-byte comparison precede native execution of
each Runelle variant. The ABI probe checks dirty argument bits and saved
registers. Default tests retain the original digests, compare all 26 old
private objects against the pinned checkout in comparison modes, and
exercise cross-emission before the native host gate.

## Same-host evidence

Debian 13.7, Linux 6.18.64 x86-64 VM, Xeon Platinum 8573C CPU 2,
Node 24.22.3, binutils 2.44, GCC 14.2.0 -O3, rustc 1.85.0 -O with
overflow checks enabled and panic abort. The same host driver reads
256 runtime pairs from stdin and checks every call, 256 passes per
sample. Each executable first passes 21 edge cases and the 256 rows.
All 126 timed batches returned checksum 47139328. Order rotates and
reverses. Startup and compilation are excluded.

| Median ± MAD ns/call | [6 rounds](rotation-triage.csv) | [12 rounds](rotation-confirm.csv) |
|---|---:|---:|
| Prior | 590.22 ± 8.93 | 613.95 ± 16.15 |
| Runelle rotation | 2.285 ± 0.002 | 2.285 ± 0.004 |
| GCC loop | 701.14 ± 23.70 | 734.85 ± 41.04 |
| Rust loop | 512.43 ± 6.21 | 560.18 ± 27.40 |
| GCC formula | 2.582 ± 0.277 | 2.937 ± 0.692 |
| Rust formula | 2.750 ± 0.002 | 2.753 ± 0.005 |

Median paired prior/candidate ratio was 256.8x in confirmation, 12/12
wins over each loop. The formula controls independently use widened
endpoints. For this source the selected +17 has x <= i-1 and the selected
-13 has x >= i. Neither can overflow for legal i, so invalid or unaffordable
counts always mean Limit. Candidate wins were 7/12 and 8/12 against the
C and Rust formulas. These short samples include driver and ABI costs
and have outliers. They do not establish a reliable formula advantage.
The measured benefit is algorithmic on this successful input distribution.
Guard misses, very short repeats and other programs may behave differently.

## Reproduce from a trusted checkout

    git worktree add --detach ../Runelle-port 95acd83d2a45d04283cafa77c4332f56e5ff898c
    node --test --test-concurrency=1 compiler/experimental/linux-x64.test.js compiler/experimental/pair.test.js
    node compiler/experimental/pair.test.js --rotation
    for mode in profile triage confirm; do
      (ulimit -c 0 -t 90 && timeout 100 taskset -c 2 node compiler/experimental/pair.test.js --rotation-$mode > /tmp/rotation-$mode.csv 2> /tmp/rotation-$mode.asm)
    done

The profile times the pinned loops only. The remaining two timing modes
repeat qualification. For the older differential suite see [WORKLOADS.md](WORKLOADS.md).

## Independent audit of 58637da

Run the following with the same clean sibling checkout and toolchains.
This verifier exercises the actual compiled entries without timing.

    node compiler/experimental/pair.test.js --rotation-audit

**Count the selected positive updates.** Let k_i be the number of positive
updates completed before index i. Then x_i = seed + i*b + k_i*W.
The exact condition for incrementing k_i is k_i < (i*B-seed)/W. Write
T_i for the ceiling of that right side. Since 0 < B < W, T increases by
zero or one each step. Starting at zero, k_n for n >= 1 is therefore
T_(n-1) clipped to [0,n]. Indeed, if the previous threshold was below
zero it remains at most zero, if above the previous count cap the next
increment is mandatory, and otherwise k tracks each increase exactly.
This includes equality, which chooses the other arm. At n=0 k is zero.

The resulting x_n equals the emitted formula. When hi < n even all n
positive choices leave x_n below n, and the clipped count is n. When
lo >= n the count is zero. Otherwise d = hi-n is in [0,n*W) and
T_(n-1) = n - floor((d+B)/W). Because d+B < (n+1)*W this lies in
[0,n]. Substituting in x_n gives precisely n-B + ((d+B) mod W).
The audit uses BigInt ceiling division and a separate selected-arm
simulation with expression fuel. Both must agree with the interpreter
before checking the native calls.

**Control scope.** The C and Rust formulas share the checked result and
fault contract of the fixed +17/-13 source for *all* signed inputs.
Their implementation differs from the generic compiler. Widened
endpoints cover all seeds directly. A selected positive step has
INT_MIN <= x < i, and a negative one has i <= x <= INT_MAX.
Thus adding 17 or subtracting 13 respectively stays in range for
0 <= i < 10000. Each step costs seven visits. After 1427 steps only
five visits remain, too few to complete the next arithmetic. Invalid
counts and unaffordable counts may therefore return Limit immediately.
The zero-count endpoints both equal the seed. The remainder dividend
is positive on the interior path. The native compiler keeps checked
fallbacks for guard misses. Neither the widened controls nor their
early Limit rule is an oracle for arbitrary step bodies.

**Results.** The six variants each passed 1966 adversarial records,
21 edge records and the 256 changing benchmark records. These include
every affordable count with seeds around the last decision threshold,
integer extremes, both endpoint and seed guard neighborhoods and
unaffordable counts. Records can overlap. The old and candidate entries
also passed the existing 2975 cases each, plus the following.

* An eight-unit refill when below a rising demand threshold, otherwise
  holding inventory via add(x,0), passed 1936 cases with reversed entry
  arguments and a positive delta spelled sub(x,-8). No extension needed.
* A +2/-1504891 step passed 1952 cases including a dividend exceeding
  INT_MAX in the proven unsigned remainder path.
* Seven ineligible programs matched prior bytes and all 24 results.
  Returning x directly in the refill's hold arm changes that path's cost
  from seven visits to five. With seed INT_MAX it completes 1998 holds
  and hits Limit on 1999. Applying the same count guard as a terminal
  result would be incorrect. The fallback also preserves lazy division,
  subtraction of INT_MIN, index operands, post-loop overflow, argument
  faults before invalid counts and overflow before later exhaustion.
