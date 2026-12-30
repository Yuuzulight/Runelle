# Checked conditional accumulation in a private Linux x64 pair entry

Base #279 b52d07d5051ec4bebd86a16fb5fce1c63e7fc733. The standalone
[sum.runelle example](https://github.com/Yuuzulight/Runelle/blob/b52d07d5051ec4bebd86a16fb5fce1c63e7fc733/sum.runelle)
has a Boolean selector and an accumulator adding the index for indices
below five, zero thereafter. The CLI still returns 10. The test pins
the entire source, retains both functions and replaces only the closed
repeat(10,0,step) invocation with the private pair signature taking
count and seed. This adds the usual three root visits. No application,
collection, pointer or array access. The direct scalar profile cannot
express the collection-based statistics examples.

## Lowering and correctness

The baseline disassembly has two calls per iteration (step and selector)
and eleven dynamic fuel checks. The Rust loop control eliminates the
zero tail and unrolls the four nonzero checked additions. GCC keeps a
loop with a conditional move and overflow branch. Both formula controls
clip the count, multiply, halve and check addition. The candidate adds
a 43-byte fast path to 389 bytes of fallback. Linked sizes in order
prior, candidate, C, Rust, C formula, Rust formula are 389, 432, 113,
75, 65, 65 bytes. No build or code size improvement.

Only compilePairAccumulate enables this rule. Start with #279's validated
bytes. Require a terminal repeat on distinct pair parameters. The step
adds its accumulator in either operand order to an exact pure three-input
selector. Its condition is index < literal K, and its eager arguments
are index and a nonnegative literal C in either order. Both arguments
are total. Neither a source name nor any workload constant is matched.

Six visits cover the root, two arguments, repeat, count and seed.
The step costs eight (add, accumulator read, call, three predicate nodes
and two eager arguments). The helper visits if, flag and one leaf.
Thus n <= floor(9994/11) = 908 pays the complete loop. An unsigned
guard sends negative and larger counts to the original code before
any argument changes. The root has no continuation observing fuel.
For n in range put m = min(n,max(K,0)) and T(j) = j(j-1)/2.
Index first gives T(m)+(n-m)C. Index second gives T(n)-T(m)+mC.
The guard and 908C+T(908) <= INT_MAX check bound every intermediate,
including the unhalved products (at most 908 times 907).
All additions are monotone, so the only possible fault is overflow
exactly when adding the total to the seed overflows. There is no
competing Limit or earlier fault on this path. Use caller-saved registers
only and return the existing signed result or overflow sentinel.

The controls independently reject counts outside 0..10000 before the
loop. They check the first min(n,908) iterations or equivalent formula
before returning Limit for n > 908. The six visits remaining after 908
cannot reach the next checked addition. This preserves overflow priority.

## Verification

Every implementation passed 3354 records, including 112 boundary cases,
512 timed inputs and a 2730-row sweep of all counts 0..909 around the
largest safe seed. The stepwise BigInt oracle checks the sweep. The pure
interpreter additionally checks the boundary cases and timed inputs.
The profiler confirmed 6+11n visits through 908 and Limit at 909 for
seed zero. Independent expected plans, GNU assembly, mutation checks,
ELF and linked bytes were verified before Runelle execution. Both direct
and dirty-register probe checks passed. The final correctness run covered
546 additional rows per Runelle revision, including swapped inputs, suffix
sums, nonzero constants, overflow before Limit, eager division faults,
first-fault ordering and near misses. The last 31 holdouts were added
after timing. All benchmark code and disassembly stayed unchanged.

Calendar, Media, Mana, Aether and partition outputs matched #279 byte for
byte. The cross-workload suite, #279 index suite, #275 partition grid
and eight scalar, pair and parity tests passed separately.

## Same-host execution

Linux 6.18.64 x86-64 Xeon Platinum 8573C VM CPU 2, Node 24.22.3,
binutils 2.44, GCC 14.2.0 -O3 and rustc 1.85.0 -O with overflow
checks and panic abort. Seeded shuffle then reverse pairs. One warmup
batch per variant and shape. Each batch checks every result and checksum
over 256 passes of 256 distinct runtime pairs, excluding input transfer.
All 216 timed batches retained. Separate fresh ready-and-exit measurements
include parent process overhead. No startup claim.

Short samples counts in 0..20 (mean 9.93), full samples in 0..908
(mean 453.61). Only five indices can contribute on the pinned example.
The full shape stresses the baseline's redundant zero tail, so the
large improvement over prior is algorithmic. Neither shape measures
per-element throughput or arbitrary repeat performance. Formula timings
include substantial driver overhead relative to the tiny native operation.

[Six-round pilot](pilot.csv) and [12-round confirmation](confirm.csv).
Wins count candidate faster than the row in the same round.

| Shape | Implementation | Pilot ns | Confirmation ns median ± MAD | Range ns | Startup ms | Wins pilot / confirm |
|---|---|---:|---:|---:|---:|---:|
| Short | #279 | 49.059 | 46.821 ± 2.916 | 42.337–75.642 | 1.775 | 6/6 · 12/12 |
| Short | Candidate | 1.613 | 1.835 ± .414 | 1.420–4.050 | 1.590 | — |
| Short | GCC loop | 5.780 | 6.257 ± 1.068 | 5.184–15.750 | 1.672 | 6/6 · 12/12 |
| Short | Rust loop | 1.855 | 1.850 ± .063 | 1.738–4.846 | 1.661 | 5/6 · 6/12 |
| Short | GCC formula | 1.971 | 1.970 ± .001 | 1.427–1.975 | 1.748 | 4/6 · 6/12 |
| Short | Rust formula | 2.498 | 2.638 ± .667 | 1.968–6.392 | 1.911 | 4/6 · 9/12 |
| Full | #279 | 1802.304 | 1797.119 ± 28.245 | 1730.073–1939.897 | 1.777 | 6/6 · 12/12 |
| Full | Candidate | 1.862 | 1.423 ± .002 | 1.420–2.249 | 1.860 | — |
| Full | GCC loop | 288.320 | 294.539 ± 10.415 | 268.776–345.122 | 1.691 | 6/6 · 12/12 |
| Full | Rust loop | 2.012 | 2.011 ± .014 | 1.996–8.441 | 1.786 | 4/6 · 11/12 |
| Full | GCC formula | 1.969 | 1.971 ± .289 | 1.424–8.143 | 1.717 | 3/6 · 8/12 |
| Full | Rust formula | 1.971 | 1.970 ± .002 | 1.424–1.973 | 1.755 | 3/6 · 8/12 |

Both distributions support improvement over #279. The short Rust loop
and GCC formula split evenly. Full formula comparisons both split evenly
in pilot, then 8/12 in confirmation. Median paired full Rust formula
ratio was just 1.017. No general lead over equivalent formulas inferred.

## Reproduction from trusted checkout root

    node cli.js check sum.runelle
    node cli.js run sum.runelle
    node --test --test-concurrency=1 compiler/experimental/linux-x64.test.js compiler/experimental/pair.test.js m1-m2-parity.test.js
    taskset -c 2 node compiler/experimental/pair.test.js --guard
    taskset -c 2 node compiler/experimental/cross/qualify.js
    taskset -c 2 node compiler/experimental/cross/qualify.js index
    cd compiler/experimental/accumulator
    taskset -c 2 node qualify.js
    for mode in pilot confirm; do
      taskset -c 2 node qualify.js "$mode" >"/tmp/acc-$mode.csv"
      python3 stats.py "/tmp/acc-$mode.csv"
    done
