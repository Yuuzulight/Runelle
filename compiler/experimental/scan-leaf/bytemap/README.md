# Checked byte-to-integer maps on a decimal accumulator

Separate Linux x64 experiment above #340 at 2318d42c0dabfaba57f8e86c2a63584d8866d3b4.
No default compiler, CLI, application or source changes.

## Workload and baseline

The [stdlib example](../../../../stdlib/examples/negative.runelle)
returns 1 on empty or malformed input. Valid ASCII digits accumulate
a nonpositive Int32, including MIN. A malformed prefix stays invalid.
Overflow can precede a later malformed byte. The interpreter loads
decimal, ascii, bounds and scalar as usual. [Source preparation](../negative/source.js)
checks exact file hashes and substitutes the three reachable function
declarations for the import. It preserves all five function bodies,
arguments, calls and the original root. Native compilation is of that
standalone unit only. There is no general native module loader here.

The existing private byte leaf refused the three arguments to inRange.
A separate compileThree entry admits three internal Int parameters via
the existing left-to-right inliner. No external ABI change. Both native
variants use this prerequisite and the existing fuel split, checked
copy coalescing and verified register allocation. No historic #340
performance baseline exists for this example. Prior in comparisons
is the newly qualified pre-map baseline.

The first six randomized rounds ran just baseline, GCC and Rust
([raw](../negative/baseline.csv)). On 12..32 byte zero-padded records,
staged medians were 96.419, 20.742 and 24.728 ns. Linked read256
materialized both digit comparisons, moved the Boolean through
registers, branched, then performed a checked subtraction for digit
conversion. This repeats once per active byte. GCC and Rust used
shorter classification paths and immediate checked multiplication.
The evidence here is disassembly plus elapsed times, without hardware
counters. No attribution to a particular branch miss rate.

## Optional compiler pass

compileMap starts with the pre-map compiler and examines a single
forward region after a checked byte load in a guarded repeat. A small
interpreter evaluates all 256 possible values using virtual slots.
Only constants, copies, comparisons, forward branches, visit additions
and checked Int32 addition/subtraction are allowed. Reject external
dependencies, any selected overflow, results outside -128..127, costs
outside 1..255 or a missing common destination. One 16-bit entry
holds the signed result and exact selected visit count.

An independent forward path checker over physical locations uses
BigInt arithmetic for the range proof. It verifies the unchanged
prefix and suffix, isolated region, restored destination and eax,
and absence of observable reads of deleted writes across all joins
and subsequent iterations. A free r11 is required. Failed proofs
retain the original object. Only the already loaded byte indexes the
read-only table. The input length check, checked read, 36-visit step
guard and original insufficient-fuel body remain. The accumulator
still checks multiplication before subtraction, with one additional
visit before subtraction. The map does not encode accumulator state,
loop bounds, fixture constants, names or sampled outputs.

Linked candidate read256 has a word load at 0x1b06, signed extension
at 0x1b15 and checked accumulator multiplication at 0x1b5a. Instructions
shrink from 1509 to 1407 bytes. The additional 512 bytes of data make
the object grow from 1989 to 2399 bytes. The residual accumulator,
sentinel branches and per-step guards remain opportunities for study.

## Correctness and reproduction

From the repository root

    node cli.js run-modules stdlib/examples/negative.runelle --input digits.txt stdlib/decimal.runelle stdlib/ascii.runelle stdlib/bounds.runelle stdlib/scalar.runelle
    node stdlib/stdlib.test.js
    cd compiler/experimental/scan-leaf
    node qualify.js bounds
    node words/check.js bounds
    node endpoint/check.js carry
    node negative/check.js map
    taskset -c 2 node negative/check.js pilot > /tmp/decimal-baseline.csv
    taskset -c 2 node negative/check.js map pilot > /tmp/decimal-pilot.csv
    taskset -c 2 node negative/check.js map confirm > /tmp/decimal-confirm.csv
    python3 negative/stats.py negative/baseline.csv
    python3 negative/stats.py bytemap/pilot.csv
    python3 negative/stats.py bytemap/confirm.csv

The CLI gave 1 for digits.txt and -2147483648 for 2147483648. Each
implementation passed 1,549 valid-length records including invalid
syntax, all first and second octets, boundary faults, 256-byte cases
and all 768 timing records. Each also passed 20 oversized lengths and
short-row refusal. Original module interpreter and profiler, standalone
profiler, all six binaries, ABI probes and immutable snapshots agreed.
GNU as, relocations, ELF and linked-byte checks precede native tests.
The two Runelle object hashes are pinned in the driver.

Additional native checks cover 1,280 byte cases across two eligible
transforms and three fallbacks, including an overflow at just one
octet, 60 low-budget cases around the step thresholds and nine argument
ordering cases. Mutations of cost, result, scratch allocation, guard,
destination and selected arithmetic are refused. Extra refusal and
argument-order tests ran after timing with the same pinned binaries.
The historical 5,348 valid-length and 264 malformed qualification cases,
identifier checks and numeric endpoint checks passed separately.

## Fairness and measurement

All implementations use the same immutable by-value 256-byte ABI and
the same loop, input and result contract. For nonempty inputs nine outer
visits plus 36 per byte at most give 9,225, below the 10,000 budget.
Empty costs six. Invalid bytes cost 28 below ASCII 48 or 30 above 57,
later inactive steps cost five, and accepted bytes cost 35 through
multiplication and 36 through subtraction. Thus the controls can charge
exactly without dynamic fuel exhaustion. C and Rust use checked Int32
arithmetic. Their optional table variants combine decode and path cost
up to multiplication or invalid assignment. Neither skips the loop.

Numbers uses varying decimal prefix lengths. Mixed covers valid,
overflow, and corrupted records. Padded uses leading zeros before a
runtime value. These are generated distributions, not production
frequencies. Linux 6.18.64 x64 VM, Xeon Platinum 8573C CPU 2, Node
24.22.3, GCC 14.2 -O3, rustc 1.85 -O with overflow checks and panic
abort, binutils 2.44. Each shuffled permutation paired with its reverse.
After warmup each batch checks value and visit digests for 65,536
calls per mode. Changing cycles over snapshots. Staged reuses each
snapshot 256 times before switching. Envelope and snapshot preparation
are separate diagnostics, never subtracted. Startup times Node spawning
the ready process through exit. Compilation excluded.

Candidate pilot won 33/36 against Prior. Fresh confirmation won 62/72.
Paired median time fell 28.32% / 24.88% numbers, 21.84% / 25.80%
mixed and 17.01% / 25.94% padded (changing / staged). Every C and
Rust control had lower absolute medians in every cell. Outliers and
host variability were substantial, especially for short inputs. Compare
only paired trials within a run. No overall language speed claim.

Confirmation medians [min,max], ns per call except startup in ms.

| Input | Implementation | Changing | Staged | Envelope | Snapshot | Startup |
|---|---|---|---|---|---|---|
| numbers | CTable | 57.164 [41.324, 112.889] | 6.499 [6.182, 36.260] | 30.313 [23.913, 52.984] | 20.258 [17.261, 47.990] | 2.462 [1.777, 3.596] |
| numbers | Rust | 43.945 [33.784, 91.837] | 8.780 [6.781, 28.047] | 32.765 [23.252, 59.723] | 22.530 [17.796, 64.456] | 3.262 [2.008, 4.251] |
| numbers | RustTable | 52.049 [34.547, 94.767] | 8.106 [7.227, 15.728] | 42.277 [24.118, 60.423] | 20.553 [17.096, 55.751] | 2.716 [1.860, 3.969] |
| numbers | C | 42.796 [30.876, 76.949] | 5.854 [5.109, 15.462] | 41.218 [23.343, 76.830] | 26.606 [18.431, 71.199] | 2.082 [1.653, 4.999] |
| numbers | Runelle | 66.915 [46.845, 124.276] | 19.104 [16.896, 41.118] | 37.593 [23.698, 70.002] | 23.860 [17.877, 42.429] | 3.522 [2.087, 4.964] |
| numbers | Prior | 92.226 [66.703, 113.634] | 26.966 [20.831, 46.096] | 37.989 [23.017, 67.521] | 18.534 [17.296, 32.946] | 2.992 [1.893, 4.575] |
| mixed | CTable | 44.924 [36.374, 75.124] | 9.739 [8.128, 18.110] | 34.543 [24.639, 56.090] | 50.731 [38.236, 63.538] | 2.253 [1.683, 2.672] |
| mixed | Rust | 45.268 [35.916, 64.588] | 13.221 [10.472, 25.473] | 26.823 [23.164, 61.458] | 58.490 [37.756, 67.762] | 2.634 [2.011, 3.685] |
| mixed | RustTable | 48.743 [40.759, 66.397] | 13.142 [10.837, 25.358] | 32.757 [23.018, 44.616] | 60.201 [42.554, 111.585] | 2.952 [1.876, 4.474] |
| mixed | C | 44.052 [33.435, 68.722] | 7.753 [6.627, 22.673] | 31.863 [23.967, 40.587] | 54.066 [39.322, 85.149] | 2.689 [1.917, 5.349] |
| mixed | Runelle | 69.479 [51.801, 104.052] | 34.957 [24.448, 48.338] | 29.561 [23.313, 51.536] | 57.473 [40.272, 101.699] | 2.649 [1.754, 4.629] |
| mixed | Prior | 87.058 [63.732, 101.939] | 52.466 [35.780, 57.688] | 27.347 [23.991, 68.228] | 52.988 [39.302, 70.187] | 3.137 [1.939, 4.415] |
| padded | CTable | 74.724 [61.009, 102.689] | 25.710 [23.333, 38.165] | 30.168 [23.898, 42.583] | 37.560 [29.788, 79.073] | 2.325 [1.781, 4.335] |
| padded | Rust | 59.809 [52.796, 78.191] | 31.843 [23.852, 66.063] | 25.932 [23.122, 54.358] | 31.888 [29.741, 60.496] | 2.536 [2.014, 3.969] |
| padded | RustTable | 76.047 [61.896, 89.282] | 32.971 [28.748, 61.280] | 28.428 [23.960, 41.784] | 34.969 [30.211, 49.471] | 2.659 [2.001, 4.140] |
| padded | C | 57.448 [49.315, 94.108] | 22.952 [18.651, 55.944] | 28.072 [23.072, 41.778] | 35.805 [29.201, 62.085] | 2.212 [1.700, 3.060] |
| padded | Runelle | 125.780 [96.550, 257.162] | 74.118 [67.674, 103.955] | 28.497 [24.445, 45.424] | 35.804 [29.010, 52.750] | 2.210 [1.669, 3.193] |
| padded | Prior | 151.320 [132.497, 201.043] | 105.502 [87.958, 166.934] | 26.953 [23.990, 76.956] | 35.642 [29.455, 75.197] | 2.279 [1.734, 3.527] |

Paired ratios and candidate wins

```text
numbers CTable changing_ns paired median candidate/peer 1.2300, candidate wins 5/12
numbers CTable staged_ns paired median candidate/peer 2.9240, candidate wins 1/12
numbers Rust changing_ns paired median candidate/peer 1.4199, candidate wins 2/12
numbers Rust staged_ns paired median candidate/peer 2.2163, candidate wins 1/12
numbers RustTable changing_ns paired median candidate/peer 1.2795, candidate wins 3/12
numbers RustTable staged_ns paired median candidate/peer 2.2440, candidate wins 0/12
numbers C changing_ns paired median candidate/peer 1.4971, candidate wins 2/12
numbers C staged_ns paired median candidate/peer 3.1301, candidate wins 0/12
numbers Prior changing_ns paired median candidate/peer 0.7168, candidate wins 10/12
numbers Prior staged_ns paired median candidate/peer 0.7512, candidate wins 9/12
mixed CTable changing_ns paired median candidate/peer 1.3904, candidate wins 1/12
mixed CTable staged_ns paired median candidate/peer 3.1079, candidate wins 0/12
mixed Rust changing_ns paired median candidate/peer 1.5189, candidate wins 0/12
mixed Rust staged_ns paired median candidate/peer 2.1368, candidate wins 1/12
mixed RustTable changing_ns paired median candidate/peer 1.3409, candidate wins 0/12
mixed RustTable staged_ns paired median candidate/peer 2.6719, candidate wins 0/12
mixed C changing_ns paired median candidate/peer 1.7612, candidate wins 1/12
mixed C staged_ns paired median candidate/peer 3.8041, candidate wins 0/12
mixed Prior changing_ns paired median candidate/peer 0.7816, candidate wins 10/12
mixed Prior staged_ns paired median candidate/peer 0.7420, candidate wins 11/12
padded CTable changing_ns paired median candidate/peer 1.6197, candidate wins 0/12
padded CTable staged_ns paired median candidate/peer 2.8576, candidate wins 0/12
padded Rust changing_ns paired median candidate/peer 2.0359, candidate wins 0/12
padded Rust staged_ns paired median candidate/peer 2.3423, candidate wins 0/12
padded RustTable changing_ns paired median candidate/peer 1.6701, candidate wins 0/12
padded RustTable staged_ns paired median candidate/peer 2.2477, candidate wins 0/12
padded C changing_ns paired median candidate/peer 2.3295, candidate wins 0/12
padded C staged_ns paired median candidate/peer 3.2907, candidate wins 0/12
padded Prior changing_ns paired median candidate/peer 0.8299, candidate wins 10/12
padded Prior staged_ns paired median candidate/peer 0.7406, candidate wins 12/12
```
