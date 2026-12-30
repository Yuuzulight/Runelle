# Reuse a proved loop bound on one guarded byte read

Opt-in experiment above #338 0232bccf7a5875772d9de75d7a3cf860f41dc368.
The baseline here is #332 compileCarry, the frozen compiler in #338.
Only the [identifier endpoint](../words/README.md) was timed. The lexer
source, extraction, distributions, original and table controls, ABI,
batch code, timing order and analysis script are unchanged.

## What is proved

compileBounds accepts source and target only. It first obtains a complete
compileCarry result. In a single guarded repeat it looks for a read
immediately preceded by a reload of the loop index and visit addition.
This local match is insufficient to authorize removal.

The independent forward analysis starts without assumptions on registers
or locals. It follows fallthrough and taken edges, including the original
slow body and loop back edge. Each incoming fact must hold on every path.
Locations use physical register numbers or distinct aligned stack words.
Only the length load can introduce the snapshot length, which may then be
copied. The existing entry size limit, immutable by-value snapshot and
disjoint local frame are prerequisites. Writes through aliases kill the
corresponding facts. Joins intersect incoming facts until convergence.
There are five bits per instruction and facts can only be lost after the
first incoming edge.

The unsigned finished comparison establishes index < length exclusively
on its continuing edge and only with a proven length and matching index.
A separate bit identifies successful fast fuel reservation. At the read,
both bits, the original length identity and a zero-extended reload of the
same index must hold. The validator checks that this read is the sole
operation changed. The unreachable bounds fault edge can then be removed.
The byte load stays in place, and the next operation never depends on
comparison flags. Ineligible sources keep the old object.

For the endpoint, linked read256 compares esi (via eax) against r9d at
0x1a48 and exits on unsigned greater or equal. The 29-visit guard at
0x1a51, cursor branch, charges and reload of esi remain. At 0x1a6d the
load now directly replaces the duplicate compare and branch followed by
that load. The low-budget read still compares against 0xc08(%rsp) at
0x1b56. No step, charge or failing operation moved. Text shrinks from
1605 to 1592 bytes including the table. New ELF SHA-256
`2f3f90ff8078a797e84601f2046e6332cae268eeea837b788de1762df33c7737`.

## Reproduction and tests

From compiler/experimental/scan-leaf on a trusted Linux x64 checkout

    node qualify.js bounds
    node endpoint/check.js carry
    taskset -c 2 node words/check.js bounds
    taskset -c 2 node words/check.js bounds pilot > /tmp/bounds-pilot.csv
    taskset -c 2 node words/check.js bounds confirm > /tmp/bounds-confirm.csv
    python3 words/stats.py bounds/pilot.csv
    python3 words/stats.py bounds/confirm.csv

Qualification passed 5,348 valid-length cases and 264 malformed lengths.
This includes seven additional programs at every length, checking
direct indexing, accumulation, mismatched count, cursor, offset,
negative index and count beyond length. Twenty-two wrappers keep the
identifier expression intact and leave budgets around step boundaries
including 28, 29 and 30. Value or first fault and actual visits match
the interpreter and profiler. Negative plans exercise alias writes on
one predecessor, changed limit on a back edge, wrong index, missing
dominance, altered charges and substitution of a slow read. They run
only through the verifier. The historical numeric check passed separately.
All six endpoint implementations verified 1,537 valid inputs and 20
malformed lengths each plus truncation refusal. The timed input digests
match #338. Pinned old objects, GNU as bytes, ELF, linked text and ABI
checks precede timing.

## Results and limitations

Linux 6.18.64 x64 VM, Xeon Platinum 8573C CPU 2, Node 24.22.3,
GCC 14.2 -O3, rustc 1.85 -O with overflow checks and panic abort,
binutils 2.44. Same six-round shuffled pilot and 12 fresh confirmation
rounds with reversed pairs as #338. Warmed batches include 65,536 calls
each, changing across 256 records or repeating a staged record 256 times
before switching. Output and visit digests checked. Envelope and snapshot
are separate diagnostics. Startup covers Node spawn through ready exit.

Full names showed the strongest signal. Pilot paired times fell 8.44%
changing and 14.06% staged, then 5.04% and 5.23% in confirmation with
8/12 and 9/12 wins. Mixed staged reversed from 3.15% slower in pilot
to 3.11% faster. Mixed changing had a 1.71% lower paired median ratio
but a slightly higher absolute median. Early staged split 6/12 with
paired time 0.57% higher despite the lower absolute median. Early changing
won 8/12. Mixed and early are inconclusive. No evidence of broad wins
or a guarantee against regressions. The C table still won every pair.
Keep this pass optional. No full lexer or application speed conclusion.

Confirmation medians [min, max] in ns per call except startup in ms.
Prior is #332, Runelle is the optional bound reuse.

| Input | Implementation | Changing | Staged | Envelope | Snapshot | Startup |
|---|---|---|---|---|---|---|
| mixed | Prior | 303.813 [289.198, 317.237] | 280.006 [256.538, 297.460] | 25.214 [22.850, 29.576] | 34.859 [31.799, 50.057] | 1.867 [1.665, 2.170] |
| mixed | Runelle | 304.501 [278.227, 319.501] | 269.430 [249.615, 289.618] | 24.582 [22.717, 30.998] | 33.879 [31.181, 46.627] | 1.807 [1.642, 3.070] |
| mixed | C | 520.111 [475.651, 573.242] | 164.603 [144.328, 178.145] | 23.924 [22.974, 27.252] | 34.654 [31.974, 69.657] | 1.868 [1.713, 3.755] |
| mixed | Rust | 701.104 [661.462, 836.116] | 248.304 [234.874, 289.390] | 25.572 [23.059, 29.044] | 35.846 [31.337, 40.920] | 1.998 [1.809, 2.329] |
| mixed | CTable | 167.081 [150.163, 197.592] | 127.662 [111.036, 158.591] | 25.394 [23.241, 30.040] | 35.303 [31.680, 46.514] | 1.809 [1.655, 2.818] |
| mixed | RustTable | 448.770 [421.917, 464.796] | 412.619 [385.844, 453.683] | 26.175 [23.130, 42.176] | 35.688 [31.796, 94.329] | 2.111 [1.898, 2.566] |
| names | Prior | 376.616 [354.805, 394.740] | 348.466 [328.027, 396.905] | 27.181 [23.230, 31.311] | 34.879 [31.764, 56.555] | 2.001 [1.635, 2.519] |
| names | Runelle | 354.238 [322.643, 389.085] | 333.399 [317.417, 374.442] | 23.975 [22.920, 30.508] | 33.571 [31.444, 36.093] | 2.117 [1.631, 2.512] |
| names | C | 939.105 [902.895, 974.510] | 243.514 [224.483, 277.118] | 25.230 [22.764, 31.245] | 34.982 [31.652, 40.408] | 1.915 [1.753, 8.020] |
| names | Rust | 1224.923 [1173.485, 1290.114] | 353.155 [342.536, 373.151] | 26.027 [23.085, 45.057] | 35.725 [31.276, 52.580] | 2.154 [1.876, 3.771] |
| names | CTable | 159.154 [142.884, 192.045] | 134.794 [124.094, 165.763] | 25.178 [22.912, 31.068] | 33.417 [31.427, 45.469] | 1.951 [1.711, 4.032] |
| names | RustTable | 676.125 [646.017, 724.018] | 610.719 [590.096, 664.238] | 25.212 [23.128, 64.517] | 34.535 [31.830, 48.015] | 2.225 [1.915, 2.957] |
| early | Prior | 219.234 [209.453, 250.801] | 182.693 [170.211, 215.936] | 25.076 [24.312, 32.026] | 35.929 [32.135, 42.766] | 1.777 [1.587, 2.178] |
| early | Runelle | 217.538 [206.810, 230.008] | 181.341 [172.589, 199.764] | 24.630 [23.344, 30.080] | 34.181 [31.403, 43.672] | 1.911 [1.736, 2.158] |
| early | C | 114.015 [103.205, 132.671] | 73.348 [67.383, 86.824] | 24.825 [22.838, 32.470] | 35.891 [32.527, 43.844] | 2.024 [1.663, 2.931] |
| early | Rust | 143.391 [136.086, 156.573] | 106.456 [94.480, 111.519] | 24.402 [22.898, 28.283] | 34.527 [31.364, 38.119] | 2.200 [1.850, 2.711] |
| early | CTable | 127.450 [108.645, 169.316] | 77.567 [65.955, 105.008] | 25.619 [22.804, 34.267] | 34.001 [32.185, 46.916] | 1.934 [1.633, 2.675] |
| early | RustTable | 141.671 [128.524, 151.125] | 101.022 [94.163, 110.848] | 25.979 [23.953, 41.677] | 34.427 [31.944, 38.769] | 2.008 [1.839, 4.206] |

Paired ratios and candidate wins

```text
mixed Prior changing_ns paired median candidate/peer 0.9829, candidate wins 8/12
mixed Prior staged_ns paired median candidate/peer 0.9689, candidate wins 9/12
mixed C changing_ns paired median candidate/peer 0.5717, candidate wins 12/12
mixed C staged_ns paired median candidate/peer 1.6437, candidate wins 0/12
mixed Rust changing_ns paired median candidate/peer 0.4320, candidate wins 12/12
mixed Rust staged_ns paired median candidate/peer 1.0720, candidate wins 3/12
mixed CTable changing_ns paired median candidate/peer 1.8245, candidate wins 0/12
mixed CTable staged_ns paired median candidate/peer 2.1058, candidate wins 0/12
mixed RustTable changing_ns paired median candidate/peer 0.6877, candidate wins 12/12
mixed RustTable staged_ns paired median candidate/peer 0.6375, candidate wins 12/12
names Prior changing_ns paired median candidate/peer 0.9496, candidate wins 8/12
names Prior staged_ns paired median candidate/peer 0.9477, candidate wins 9/12
names C changing_ns paired median candidate/peer 0.3789, candidate wins 12/12
names C staged_ns paired median candidate/peer 1.3459, candidate wins 0/12
names Rust changing_ns paired median candidate/peer 0.2923, candidate wins 12/12
names Rust staged_ns paired median candidate/peer 0.9431, candidate wins 11/12
names CTable changing_ns paired median candidate/peer 2.1932, candidate wins 0/12
names CTable staged_ns paired median candidate/peer 2.4690, candidate wins 0/12
names RustTable changing_ns paired median candidate/peer 0.5320, candidate wins 12/12
names RustTable staged_ns paired median candidate/peer 0.5474, candidate wins 12/12
early Prior changing_ns paired median candidate/peer 0.9784, candidate wins 8/12
early Prior staged_ns paired median candidate/peer 1.0057, candidate wins 6/12
early C changing_ns paired median candidate/peer 1.9441, candidate wins 0/12
early C staged_ns paired median candidate/peer 2.4917, candidate wins 0/12
early Rust changing_ns paired median candidate/peer 1.5018, candidate wins 0/12
early Rust staged_ns paired median candidate/peer 1.7040, candidate wins 0/12
early CTable changing_ns paired median candidate/peer 1.7608, candidate wins 0/12
early CTable staged_ns paired median candidate/peer 2.3411, candidate wins 0/12
early RustTable changing_ns paired median candidate/peer 1.5347, candidate wins 0/12
early RustTable staged_ns paired median candidate/peer 1.7920, candidate wins 0/12
```
