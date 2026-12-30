# Held-out identifier endpoint

Benchmark only on frozen #332 91bfed601ce28ad7a4f3dc48537b3cd655fedcf2.
No compiler changes. [Source extraction](source.js) takes the expression
in Token(1,p,...) and digit, word and words directly from the pinned
[lexer](../../../../lexer/lexer.runelle). The wrapper supplies offset
zero and the snapshot length. This measures one endpoint, excluding
token dispatch, collections and page assembly. Synthetic inputs only.

## First experiment rejected

Before switching workloads, a local candidate lowered contiguous byte
predicates to unsigned subtraction, borrow-derived visit adjustment and
range comparison. It passed 4,843 valid-length and 218 malformed
qualification cases and the numeric endpoint controls. Its six-round
[pilot](rejected.csv) against #332 reduced mixed times 6.04% and 6.75%,
digits 3.05% and 10.66% (changing and staged). Suffix times rose 11.71%
and 11.35%, losing all 12 pairs. Text shrank by 63 bytes, shifting the
later loop. The cause of the slowdown is unproven. No confirmation.
This archive contains only the negative measurements for that experiment.
Use python3 byteclass/stats.py words/rejected.csv to summarize.

## Identifier contract

The seven outer visits plus 29 per step at most give 7,431 at length
256. Even the worst case fits the fixed 10,000 budget. Each control
rejects an oversized length before any visit. At i equal to the cursor
the step costs 29 for digits, 21 for uppercase and 23 for lowercase
or underscore. A rejecting byte costs 25 below 48, 27 in 58..64,
otherwise 21. Every inactive iteration costs five. The index is below
length, the cursor never exceeds length and no arithmetic can overflow.
All implementations run all n iterations. Table controls encode the
entire active step, including the increment bit. The branch controls
use the same path costs. Verified outcomes include both value and cost.

The 769 additional cases include every length, all first octets and
all second octets after underscore. These check the isolated repeat,
even for inputs where dispatch would select another token. All 768
timed snapshots start with a letter or underscore and are 101..256
bytes long. With the original single-token page budget, interpreter
resume must equal the endpoint or zero on complete consumption.
Mixed uses varied word lengths, names fills the buffer, early stops
after 1..8 characters. Every implementation checked 1,537 valid rows,
20 malformed lengths and truncated input refusal. Independent GNU as,
ELF, linked bytes and ABI gates precede timing. The historical numeric
and low-fuel checks run separately.

## Reproduction from compiler/experimental/scan-leaf

    node endpoint/check.js carry
    taskset -c 2 node words/check.js
    taskset -c 2 node words/check.js pilot > /tmp/words-pilot.csv
    taskset -c 2 node words/check.js confirm > /tmp/words-confirm.csv
    python3 words/stats.py words/pilot.csv
    python3 words/stats.py words/confirm.csv

Linux 6.18.64 x64 VM, Xeon Platinum 8573C CPU 2, GCC 14.2 -O3,
rustc 1.85 -O with overflow checks and panic abort, Node 24.22.3,
binutils 2.44. Six pilot rounds, 12 fresh confirmation rounds,
shuffled permutations paired with their reverses. 65,536 calls per
mode after warmup with result and visit checksums. Changing cycles
over 256 snapshots and staged reuses each snapshot 256 times. The
envelope and snapshot diagnostics are separate and never subtracted.
Startup spans Node spawn through ready process exit.

## Confirmation

Prior means #328 and Runelle means #332. The direct branch won 64/72
pairs over #328, including 47/48 on mixed and full names. Early stops
were weaker at 8/12 and 9/12. Changing mixed and full names beat both
branch controls 12/12 each. The C table control won every pair. In
linked read256, GCC hoists both bases at 0x19c1 and 0x19ca and uses
two direct increments from the packed entry. Runelle retains a maximum
fuel check at 0x1a51, reloads length for an unsigned bounds comparison
at 0x1a6d despite the index check at 0x1a48, and tests the Boolean
again at 0x1a9a. Proving length identity across all incoming paths and
unchanged index between those checks is an opportunity for a future
pass. This disassembly alone does not isolate the cost of each check.

Medians [min, max] in ns per call except startup in ms.

| Input | Implementation | Changing | Staged | Envelope | Snapshot | Startup |
|---|---|---|---|---|---|---|
| mixed | Prior | 376.009 [353.626, 423.713] | 323.246 [306.584, 345.678] | 24.873 [22.585, 29.668] | 35.431 [31.460, 42.729] | 2.064 [1.809, 3.194] |
| mixed | Runelle | 314.656 [306.190, 445.669] | 270.268 [261.404, 287.895] | 25.048 [22.645, 37.383] | 34.743 [31.846, 43.549] | 1.912 [1.662, 3.136] |
| mixed | C | 544.984 [515.174, 762.795] | 165.862 [149.788, 179.193] | 27.256 [22.728, 31.507] | 33.938 [32.359, 39.563] | 2.001 [1.665, 2.817] |
| mixed | Rust | 714.317 [690.681, 814.660] | 245.552 [227.072, 267.240] | 25.043 [24.423, 29.859] | 37.114 [31.283, 43.724] | 2.190 [1.944, 2.896] |
| mixed | CTable | 163.383 [145.501, 211.949] | 124.490 [106.274, 142.311] | 25.628 [23.401, 31.948] | 37.304 [32.549, 48.961] | 1.933 [1.647, 2.704] |
| mixed | RustTable | 471.443 [428.917, 516.613] | 429.545 [395.740, 491.952] | 25.086 [23.727, 31.048] | 35.796 [31.598, 47.639] | 2.183 [1.914, 3.420] |
| names | Prior | 489.070 [460.577, 551.737] | 523.168 [502.571, 742.452] | 26.018 [23.247, 33.599] | 35.034 [31.869, 55.192] | 1.992 [1.783, 3.311] |
| names | Runelle | 389.233 [368.645, 440.223] | 372.401 [340.088, 409.400] | 26.975 [25.125, 32.599] | 36.048 [32.381, 47.422] | 1.985 [1.827, 2.833] |
| names | C | 964.233 [923.841, 1061.968] | 238.896 [221.468, 261.193] | 23.958 [22.699, 34.691] | 35.439 [32.562, 41.676] | 2.056 [1.711, 2.419] |
| names | Rust | 1255.970 [1200.223, 1317.153] | 376.567 [351.550, 396.845] | 26.077 [24.294, 35.643] | 34.715 [31.679, 42.878] | 2.345 [1.973, 2.891] |
| names | CTable | 164.801 [143.778, 181.660] | 136.154 [124.114, 226.207] | 26.170 [22.859, 32.258] | 36.401 [32.344, 55.057] | 2.012 [1.680, 3.216] |
| names | RustTable | 693.654 [676.097, 801.380] | 649.732 [621.047, 836.773] | 26.895 [23.803, 32.915] | 37.378 [32.400, 50.890] | 2.394 [1.927, 3.953] |
| early | Prior | 237.484 [221.395, 271.620] | 198.261 [187.902, 226.282] | 25.450 [23.218, 30.274] | 34.294 [32.368, 40.457] | 1.934 [1.709, 3.409] |
| early | Runelle | 222.629 [209.679, 251.822] | 188.296 [174.761, 224.970] | 27.049 [23.636, 29.764] | 36.239 [32.083, 38.050] | 2.052 [1.645, 3.233] |
| early | C | 113.066 [104.898, 159.378] | 75.583 [67.762, 87.481] | 25.023 [23.011, 28.112] | 35.093 [32.752, 67.596] | 1.904 [1.666, 2.656] |
| early | Rust | 150.910 [135.233, 284.824] | 107.766 [98.112, 237.762] | 25.376 [24.204, 27.339] | 34.769 [32.304, 44.662] | 2.349 [1.918, 5.499] |
| early | CTable | 127.159 [110.370, 137.306] | 78.894 [67.620, 144.897] | 25.944 [22.914, 32.630] | 35.011 [31.495, 40.309] | 1.848 [1.715, 2.674] |
| early | RustTable | 143.672 [130.007, 152.615] | 106.122 [98.479, 123.536] | 27.488 [23.368, 35.468] | 38.162 [32.635, 49.357] | 2.173 [1.933, 3.945] |

Runelle paired ratios and wins

```text
mixed Prior changing_ns paired median candidate/peer 0.8773, candidate wins 11/12
mixed Prior staged_ns paired median candidate/peer 0.8409, candidate wins 12/12
mixed C changing_ns paired median candidate/peer 0.5894, candidate wins 12/12
mixed C staged_ns paired median candidate/peer 1.6415, candidate wins 0/12
mixed Rust changing_ns paired median candidate/peer 0.4372, candidate wins 12/12
mixed Rust staged_ns paired median candidate/peer 1.0901, candidate wins 1/12
mixed CTable changing_ns paired median candidate/peer 1.9885, candidate wins 0/12
mixed CTable staged_ns paired median candidate/peer 2.2185, candidate wins 0/12
mixed RustTable changing_ns paired median candidate/peer 0.6644, candidate wins 11/12
mixed RustTable staged_ns paired median candidate/peer 0.6377, candidate wins 12/12
names Prior changing_ns paired median candidate/peer 0.7940, candidate wins 12/12
names Prior staged_ns paired median candidate/peer 0.7089, candidate wins 12/12
names C changing_ns paired median candidate/peer 0.4035, candidate wins 12/12
names C staged_ns paired median candidate/peer 1.5114, candidate wins 0/12
names Rust changing_ns paired median candidate/peer 0.3130, candidate wins 12/12
names Rust staged_ns paired median candidate/peer 0.9982, candidate wins 6/12
names CTable changing_ns paired median candidate/peer 2.4681, candidate wins 0/12
names CTable staged_ns paired median candidate/peer 2.6722, candidate wins 0/12
names RustTable changing_ns paired median candidate/peer 0.5492, candidate wins 12/12
names RustTable staged_ns paired median candidate/peer 0.5558, candidate wins 12/12
early Prior changing_ns paired median candidate/peer 0.9389, candidate wins 8/12
early Prior staged_ns paired median candidate/peer 0.9414, candidate wins 9/12
early C changing_ns paired median candidate/peer 1.9942, candidate wins 0/12
early C staged_ns paired median candidate/peer 2.5596, candidate wins 0/12
early Rust changing_ns paired median candidate/peer 1.5123, candidate wins 1/12
early Rust staged_ns paired median candidate/peer 1.7133, candidate wins 1/12
early CTable changing_ns paired median candidate/peer 1.8128, candidate wins 0/12
early CTable staged_ns paired median candidate/peer 2.4669, candidate wins 0/12
early RustTable changing_ns paired median candidate/peer 1.5682, candidate wins 0/12
early RustTable staged_ns paired median candidate/peer 1.7602, candidate wins 0/12
```
