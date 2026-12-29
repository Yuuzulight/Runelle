# Eliminating proved redundant division guards

This local experiment builds on 28700c20d4d14a5de13a3b497008607bf8927087.
The complete [partition witness and domain](PARTITION.md), validated input
adapter, synthetic data, common host, ABI probes and four C/Rust controls
are unchanged. Only the opt-in decision emitter and its independent
assembly oracle use the new proof. The pinned source is Mnimi
[variable::run_parameter](https://github.com/Yuuzulight/Mnimi/blob/6d6e39ea317c0a3368337811d35259af4497eb78/src/variable.rs#L6-L12).

## Safety argument

The existing typed grammar requires a division in this path to have the
two entry parameters in original order. Before that terminal call, nodes
can only compare immutable Int parameters with literals or parameters,
branch, or return. ESI therefore contains the unchanged low 32 bits of
the signed divisor. The unary classifier has no calls. The existing
264-visit upper bound still applies. There is no loop, continuation,
earlier arithmetic or side effect to move across a branch.

Both zero and minus one are initially possible. On a signed less-than
or equality comparison of the divisor against a verified Int literal,
the emitter evaluates that predicate on each of those two candidate
values. Each branch inherits the intersection of the parent possibilities
with its own outcome. All other comparisons pass both inherited facts
through unchanged. By induction, a reachable hazardous divisor remains
represented on every path it can take. Branch facts are values, so
information from one sibling cannot affect the other.

Both checks stay byte-for-byte intact whenever either candidate remains.
Otherwise division by zero and INT_MIN divided by minus one are impossible.
Those are the only division failures for a sign-extended Int32 numerator
and a signed Int32 divisor. The machine still uses cdq and signed idiv
with truncation toward zero. Fault words, arithmetic on other branches,
operand order, fuel semantics and generic fallback stay unchanged.
The independent listing instead reconstructs signed BigInt bounds and
excluded singleton values from ancestor predicates at each division.

In the witness, the false branch of b < 1 proves b >= 1. The original
four application-domain tests still execute. Removing six instructions
(three comparisons and three branches) reduced the function from 359
to 330 bytes. Disassembly verifies the retained signed division. Changes
in code placement can also affect timing.

## Evidence and limits

Every version matched 2,056,575 valid pairs with a multiplication-based
oracle by direct call and dirty-register probe. The interpreter and
BigInt oracle checked another 282 edge records and 256 changing inputs.
The two Runelle versions additionally passed 3,375 pairs each across
15 fixed decision trees. These include signed extremes, nested exclusions,
reachable hazardous siblings and comparisons of the wrong parameter.
Seven unproved trees retain identical objects and eight proved cases
shrink by 29 bytes each. Existing fallback, lazy fault, overflow,
first-fault and fuel checks ran before timing. The 26 prior corpus
objects remain identical. The witness's closed, ordinary pair and
rotation objects also match the parent exactly. GNU assembly, ELF and
post-link instruction bytes were checked before Runelle execution.

Same host for all paired trials, Debian 13.7, Linux 6.18.64 x86-64,
Xeon Platinum 8573C VM on CPU 2, Node 24.22.3, binutils 2.44,
GCC 14.2.0 -O3, rustc 1.85.0 -O with overflow checks and panic abort.
Each batch uses 256 runtime input pairs over stdin and 2048 passes.
The timer covers the calls and output checks. All 108 interleaved batches
matched checksum 1853440. Medians ± median absolute deviation in ns/call.

| Variant | [6 rounds](divisor-triage.csv) | [12 rounds](divisor-confirm.csv) |
|---|---:|---:|
| Prior decision | 6.036 ± 0.468 | 6.706 ± 1.136 |
| Proved division | 4.651 ± 0.150 | 5.584 ± 1.081 |
| GCC tree | 2.616 ± 0.061 | 2.774 ± 0.188 |
| Rust tree | 3.141 ± 0.159 | 3.004 ± 0.247 |
| GCC formula | 2.417 ± 0.300 | 2.886 ± 0.504 |
| Rust source formula | 2.356 ± 0.209 | 2.422 ± 0.186 |

The candidate won 6/6 then 10/12 over the prior decision emitter.
Median paired prior/candidate ratios were 1.24x and 1.40x. Confirmation
medians differed by 16.7% relative to the prior median. Both versions
ran faster than the previous 8.670 ns result. The VM was noisy, with
confirmation samples as high as 14.85 ns for prior and 11.30 ns for
candidate. The paired comparison is the evidence for this change.
The candidate remains behind both matched trees and both formulas.
No application-level improvement or foreign-host execution is inferred.

## Review checks and interpretation

The ten [held-out trees](decision-holdout.js) were written after both
compiler commits. Each uses a 30 by 30 signed grid including both Int32
extremes, neighbors, signed immediate boundaries and values bracketing
the square-root overflow threshold. BigInt arithmetic checks the interpreter
before the independent GNU assembly, ELF and linked-byte checks and the
direct and ABI-probe calls. All 9000 cases passed on each of the generic,
first decision and proved emitters. Four trees remove six guard sequences
across disjoint or nested paths. Two retain all original checks. Four
unsupported shapes match the generic object exactly, including arithmetic
denominators, reversed operands and post-call arithmetic. Separate tests
exercise fuel exhaustion and first-fault ordering.

The earlier 8.670 ns decision result belongs to a separate measurement
session. The reported CPU model and toolchain versions match, but the
physical VM host and scheduling conditions cannot be assumed identical.
Do not compare across hosts or multiply the two paired speedups. In
this confirmation the candidate beat the GCC and Rust matched trees
in 2/12 rounds each, and the two formula controls in 1/12 each.
These are compiler improvements within the same Runelle algorithm.
The native bit-scan formulas use a different algorithm and remain useful
controls for the original source operation. The review pass recalculated
the summaries from the CSVs without running any new timings.

## Reproduce from a trusted checkout

The proof modes require a clean sibling worktree. If absent, create it
with the first command. Existing partition modes still compare against
the original generic pair emitter.

    git worktree add --detach ../Runelle-cost 28700c20d4d14a5de13a3b497008607bf8927087
    node --test --test-concurrency=1 compiler/experimental/linux-x64.test.js compiler/experimental/pair.test.js m1-m2-parity.test.js
    node compiler/experimental/pair.test.js --proof
    for mode in triage confirm; do
      (ulimit -t 100 -c 0 && timeout 125 taskset -c 2 node compiler/experimental/pair.test.js --proof-$mode > /tmp/divisor-$mode.csv 2> /tmp/divisor-$mode.asm)
    done
