# Dynamic threshold and weighted recurrence

These tests use the private [signed pair ABI](PAIR.md). They adapt the
branch and multiply patterns to one pure Int accumulator. The Windows
mutable two-state and bit-mask workloads require different capabilities.
There is no timing comparison with those programs.

## Matched inputs and qualification

For each of 256 indices k starting at zero, the host receives n =
1 + (811k + 211) mod 1427 and x = (157k + 73) mod 257 minus 128. Both
workloads and all compilers get exactly the same ordered sequence over
stdin after linking. There are 256 distinct counts (4 through 1427),
256 distinct seeds and 184319 total steps per pass. Each step advances
the zero-based index i.

* Threshold feedback moves x up by 17 if x < i, otherwise down by 13.
  One pass chooses the first arm 86011 times and the second 98308 times.
  The if, comparison, two operands and selected three-node operation
  consume seven units. Neither unselected operation executes.
* The weighted update truncates (3x + i) / 4 toward zero. Signed multiply
  and add are checked separately. Division by positive four is safe.
  Five units are charged by the multiply, one more before addition
  and one more before division. This order matters on a partial step.

The root and repeat setup cost six units. The C and Rust implementations
use checked arithmetic and the same fuel, bound and fault-word rules.
For the independent input oracle the branch arithmetic stays in range by
the comparison. A successful weighted step leaves |x| at most 536870912,
so later steps cannot overflow for i below 10000. Thus the partial
1428th step, if reached, must return Limit. The literal-substitution
interpreter checks each oracle result before native execution.

For each workload, all binaries pass 21 boundary pairs and 256 timed
pairs through ordinary calls and the dirty-register ABI probe before
timing. Cases include negative and oversized counts, both signed
extremes, the multiply overflow boundary, negative truncation, zero
steps, the fuel boundary and early Overflow versus Limit. Prior and
candidate Runelle objects each undergo independent GNU assembly comparison,
ELF validation before linking and a linked-symbol byte check before use.

## One compiler change

The pinned #116 disassembly calls a private step per iteration, stages
operands on the stack and checks fuel per node. The [first six rounds](workload-baseline.csv)
put the larger relative gap in threshold feedback. An initial register
loop that retained all per-node checks produced only 1.03x and 1.08x
median paired speedups, respectively. [Those measurements](workload-discarded.csv)
are diagnostic only. That provisional emitter was discarded.

The retained register loop handles fixed-cost compound steps in a terminal
pair repeat over distinct parameter reads. The count and seed can be
reversed. Eligible Int expressions use a left operand tree with literal
or parameter right operands for add, subtract and multiply. Division
requires a positive literal. An if must compare two leaves with signed
less-than and have equal-cost arms. Each leaf costs one, a binary node
adds two to the left cost, and a conditional adds four to one arm.
The independent assembler instead computes minimum and maximum visits
and attempts a separate typed instruction listing. Simple steps costing
at most three retain their prior paths, including the #116 sum.

For step price p the entry checks n unsigned against floor(9994/p).
This proves every prefix fits the fuel budget and implies the repeat
bound. Earlier arithmetic faults only shorten evaluation. No later
expression consumes fuel. A failed guard enters the original wrapper
before any register swap, preserving evaluation order and competing
faults. The loop retains the old accumulator and index until the complete
step succeeds. It checks signed overflow immediately, evaluates only
the chosen arm and keeps signed idiv for positive literal divisors.
The extra generic fallback increases code size.

All 61 closed objects passed the #112 digest. All 16 previous pair
objects were byte-identical to #116, including four sum entries and
12 fallback cases. The 73 known answers, 30001 sum boundary pairs and
eight additional step programs with 23 cases passed. These include
reversed parameters, a continuation after a conditional, unequal-cost
arms, unsupported divisors and overflow on either side of the fuel cut.
The original leaf comparison also passed its #114 compatibility checks.

## Measurements

Measured implementation a826f6202b8aff13526af3f4f169bc25d92853b2,
prior ff690aff86a80baf9c745ad69602c1b38babaaae. Debian 13.7, Linux
6.18.64 on a Xeon Platinum 8573C VM pinned to CPU 2. Node 24.22.3,
GCC 14.2.0 -O3, rustc 1.85.0 -O with overflow checks on and panic
abort, GNU binutils 2.44. The same separately compiled -O2 C host
without LTO times 256 passes per batch with CLOCK_MONOTONIC. Each of
65536 calls checks its result. Batch checksums are 47139328 for branch
and 46830592 for weighted. No startup, build, linking or input handling
is in the timer. Execution order rotates and reverses.

Median ± MAD in ns per checked call follows. The [six-round screening](workload-triage.csv)
showed a clear gain only for the branch workload, so only that workload
received [12 confirmation rounds](workload-confirmation.csv).

| Workload | #116 | Candidate | GCC | Rust |
|---|---:|---:|---:|---:|
| Threshold, 12 rounds | 2407 ± 85 | 1534 ± 61 | 744 ± 52 | 553 ± 38 |
| Weighted, 6 rounds | 5817 ± 83 | 5066 ± 159 | 2466 ± 85 | 2941 ± 219 |

The threshold candidate won 12/12 pairs against #116 with a median
paired 1.60x speedup. It took 2.06x GCC and 2.77x Rust time by ratio
of medians. The weighted case won 4/6 pairs with a median paired
1.08x speedup, insufficient for a reliable gain. All 6291456 calls
across retained screening and confirmation passed. VM variation was
visible, with candidate confirmation times from 1468 to 2896 ns.

The branch code still has conditional jumps and overflow checks. GCC
uses a conditional move and Rust processes multiple iterations per
loop body. For weighted updates, Runelle emits idiv while GCC and Rust
adjust rounding and shift. These observations suggest remaining costs
without isolating them. Timed batches contain successful results only.

## Reproduce from a trusted checkout

Use the tools above with an available CPU. The earlier leaf regression
also needs its clean #114 worktree as described in PAIR.md.

    git worktree add --detach ../Runelle-leaf ff690aff86a80baf9c745ad69602c1b38babaaae
    (ulimit -c 0 -t 30 && timeout 60 node compiler/experimental/linux-x64.test.js)
    (ulimit -c 0 -t 60 && timeout 90 taskset -c 2 node compiler/experimental/pair.test.js --workloads > /tmp/base.csv 2> /tmp/base.asm)
    (ulimit -c 0 -t 60 && timeout 90 taskset -c 2 node compiler/experimental/pair.test.js --workloads-triage > /tmp/triage.csv 2> /tmp/triage.asm)
    (ulimit -c 0 -t 60 && timeout 90 taskset -c 2 node compiler/experimental/pair.test.js --workloads-confirm > /tmp/confirm.csv 2> /tmp/confirm.asm)

## Signed division by positive powers of two

A follow-up to #119 changes one instruction selection in the private
fixed-cost step evaluator. The weighted recurrence had the larger absolute
gap. Its linked loop used cdq and idiv on every step while both controls
adjusted the sign and shifted. The new loop retains imul and add, each
immediately followed by jo. For the division by four, objdump shows test
eax,eax, lea ecx,[rax+3], cmovs eax,ecx and sar eax,2. Conditional arms
are still evaluated lazily.

### Eligibility and rounding

The step cost verifier already requires every divisor here to be a positive
Int literal. For d = 2^k, k from 1 through 30, sar computes floor division.
For negative numerator x, floor((x+d-1)/d) equals truncation toward zero.
The selected biased sum fits Int because x is negative and d is at most
2^30. LEA computes the low word without touching flags or memory. For
nonnegative x the biased temporary is discarded even if its high bit is
set. For d = 1 the evaluated numerator is already the answer. The original
IR still charges the division and both operands, including the literal.

Other positive literals retain idiv. Nonpositive or dynamic divisors use
the original checked path, including Division on zero and Overflow on
INT_MIN divided by -1. The original count guard branches to the unchanged
generic wrapper before either argument is modified when fuel may run out.
For example div(add(x,i),1) consumes five units per step. At count 1999
the last four fuel units reach the add but cannot evaluate the divisor.
An overflowing add wins over Limit. The suite checks both outcomes.

### Evidence

Candidate 29819cfe5b1caeb90224b9fa14692459434f45ac (verified tree
e1908188da2d1c6e68a18c29c4506dbdd2d5f331) versus #119
e60b4a3ee0951dcbc1960d07afdff7fd952d16c8 on Debian 13.7 Linux 6.18.64,
Xeon Platinum 8573C VM pinned to CPU 2. Node 24.22.3, GNU binutils 2.44,
GCC 14.2.0 -O3, rustc 1.85.0 -O with checked overflow and panic abort.
The controls, 256 changing pairs, precompiled host, interleaving and
65536-call timing interval are unchanged from the workload protocol above.

All 31 representable positive powers of two and 12 other literal divisors
were checked with 256 changing inputs each, including signed extremes and
neighbors of multiples. Independent BigInt quotients and interpreter results
were checked against both native versions. Four additional fixed programs
cover partial fuel, earlier overflow, nested division and lazy branches,
bringing the total to 47 programs and 11023 cases per revision. Both builds
passed independent GNU assembly, ELF and linked-byte validation before
direct and dirty-register calls. The 12 other divisors, the zero-divisor
precedence case, all 24 earlier private fixtures and the branch workload
retained byte-identical objects. All 61 closed objects passed the original
digest. The 30001 sum boundary pairs and #114 leaf compatibility tests
also passed.

[Six-round screening](division-triage.csv) and
[12-round weighted confirmation](division-confirmation.csv) give these
median ± MAD values in ns per checked call.

| Workload | #119 | Candidate | GCC | Rust |
|---|---:|---:|---:|---:|
| Branch, 6 rounds | 1467 ± 41 | 1511 ± 47 | 715 ± 29 | 522 ± 10 |
| Weighted, 6 rounds | 4982 ± 41 | 2362 ± 100 | 2456 ± 102 | 2506 ± 23 |
| Weighted, 12 rounds | 4907 ± 95 | 2170 ± 32 | 2293 ± 70 | 2566 ± 91 |

All 6291456 timed calls passed. Median paired #119/candidate time was
2.25x in confirmation. Candidate times were lower in 12/12 rounds against
each of #119, GCC and Rust. Median paired GCC/candidate and Rust/candidate
ratios were 1.06 and 1.17. The smaller GCC margin merits caution. In
screening the candidate beat GCC in 4/6 rounds and Rust in 5/6. Even the
byte-identical branch programs differed in measured time. These results
are specific to this VM, toolchain and successful weighted updates.
Branch performance still trails both controls.

### Reproduce the division comparison

Use a clean trusted sibling checkout of #119. The separate --division
mode runs qualification alone. Both timing modes repeat qualification.

    git worktree add --detach ../Runelle-119 e60b4a3ee0951dcbc1960d07afdff7fd952d16c8
    (ulimit -c 0 -t 30 && timeout 60 node compiler/experimental/linux-x64.test.js)
    (ulimit -c 0 -t 60 && timeout 90 taskset -c 2 node compiler/experimental/pair.test.js --division-triage > /tmp/div6.csv 2> /tmp/div6.asm)
    (ulimit -c 0 -t 60 && timeout 90 taskset -c 2 node compiler/experimental/pair.test.js --division-confirm > /tmp/div12.csv 2> /tmp/div12.asm)

## Select the adjustment before checked arithmetic

This follow-up to #122 targets the directional branch inside the fixed-cost
register loop. The linked #122 entry compared the two step parameters,
jumped to one of two checked updates, and jumped over the other update
on the first path. The new entry uses cmp, two immediate mov instructions,
cmovge, one add and jo. Loop control and the overflow branch remain.

### Eligibility and fault order

The existing step verifier must accept the full expression. The new case
requires signed less-than comparing both distinct step parameters in
either order. Each arm must add or subtract an Int literal from the same
step parameter. That base can be the accumulator or the index. No literal
value or name from the measured program is required.

For addition the adjustment is the original literal. For subtraction
it is the mathematical negation, provided this fits Int32. Subtracting
INT_MIN keeps the previous path. Selection uses the original signed
comparison flags, which the two moves preserve. Only the chosen adjustment
is added to the base. The discarded arm performs no arithmetic, so even
an overflow in that arm cannot surface. The one add overflows exactly
when the chosen mathematical result lies outside signed Int32. The
overflow check precedes any enclosing expression. The assembly oracle
independently matches typed trees and checks representability with BigInt.

The source cost is still one conditional, three comparison nodes and three
nodes for the selected arm. The original whole-step cost and count guard
are unchanged. If fuel might run out, the original wrapper executes from
untouched inputs, observing first-fault order. All unsupported patterns
keep their old code.

### Qualification and results

Measured implementation 70cd1fbaa8e73c795b54bcec3de8f6f0e57b830a versus
8f69fc5984bf93ec3b80ec5652dfecefc668f037 on Debian 13.7 Linux 6.18.64,
Xeon Platinum 8573C VM pinned to CPU 2, Node 24.22.3, GNU binutils 2.44,
GCC 14.2.0 -O3 and rustc 1.85.0 -O with checked overflow and panic abort.
This uses the same controls, host, 256 changing pairs, rotated and reversed
order and timing boundaries as the workload protocol above.

Eleven selection batches covered 1053 cases per revision. Four 256-pair
batches compare stepwise BigInt results with the interpreter and both
native builds. Directed cases include equality, both comparison orders,
reversed entry parameters, signed extremes, an overflowing unchosen arm,
a checked continuation and competing overflow and fuel faults at steps
1427 and 1428. Five near misses matched #122 bytes. Both builds passed
independent GNU assembly, ELF, linked-symbol, direct and ABI probe checks
before timing. The 61 closed objects passed their pinned digest. All
24 prior pair fixtures, 47 division fixtures and the weighted workload
matched #122 bytes. Earlier sum boundary and division checks also passed.

[Six-round screening](selection-triage.csv) covered both workloads.
[12-round confirmation](selection-confirmation.csv) covered only the
changed branch program. Times are median ± MAD in ns per checked call.

| Workload | #122 | Candidate | GCC | Rust |
|---|---:|---:|---:|---:|
| Branch, 6 rounds | 1420 ± 20 | 883 ± 18 | 683 ± 15 | 525 ± 15 |
| Weighted, 6 rounds | 2224 ± 66 | 2183 ± 50 | 2388 ± 90 | 2619 ± 37 |
| Branch, 12 rounds | 1466 ± 42 | 873 ± 40 | 742 ± 53 | 506 ± 25 |

All 6291456 timed calls passed. The branch candidate was faster than
#122 in 12/12 confirmation pairs, GCC in 1/12 and Rust in 0/12. Median
paired #122/candidate time was 1.66x. The candidate took 1.18x GCC and
1.73x Rust time by ratio of medians. The byte-identical weighted objects
illustrate timing variability. No weighted improvement is claimed.
These results cover the successful threshold workload on this machine.

### Reproduce the selection comparison

Use a trusted checkout with the toolchain above and a clean #122 sibling.
Each timing mode also runs the differential qualification. The standalone
--selection mode runs qualification without timing.

    git worktree add --detach ../Runelle-122 8f69fc5984bf93ec3b80ec5652dfecefc668f037
    (ulimit -c 0 -t 30 && timeout 60 node compiler/experimental/linux-x64.test.js)
    (ulimit -c 0 -t 60 && timeout 90 taskset -c 2 node compiler/experimental/pair.test.js --selection-triage > /tmp/sel6.csv 2> /tmp/sel6.asm)
    (ulimit -c 0 -t 60 && timeout 90 taskset -c 2 node compiler/experimental/pair.test.js --selection-confirm > /tmp/sel12.csv 2> /tmp/sel12.asm)
