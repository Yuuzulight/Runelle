# Independent fuel guards for successive repeat steps

Opt-in compileSequence on frozen #316 5284bd482b6532c0b1f11aa88ef4bd01a960001e.
The [numeric endpoint](../endpoint/README.md), data generator, ABI,
GCC and Rust sources, prior raw trials and rejected scanner trial are
unchanged. This kernel covers the two source repeats that determine
the first numeric token's endpoint. The entire lexer is not compiled.

## Transformation and proof

Start with the #313 verified register plan. If the last repeat already
has its maximum-cost guard, look for one preceding complete repeat that
finishes before that header. Reuse the backward step cost analysis on
the prefix ending after the preceding back edge. Require a forward-only
step with one entry. Give this guard a distinct slow label and join.
The original body is still present on the insufficient-budget edge.
Reuse the exact same register map. No source names, input assumptions,
bounds derived from samples or fixed step costs enter the selection.

The independent validator reconstructs the previous instruction list,
checks label isolation, the original slow body, entry and exit, and
the entire unchanged continuation. Forward enumeration explores both
arms of each conditional. It compares all non-accounting operations,
jump destinations and exact visit totals before each possible fault,
branch, join and exit. It independently recovers the maximum. Reject
on proof failure or enumeration budget exhaustion. A second forward
analysis verifies every register use including both slow edges. If
ineligible or unproven the original compiler result is retained.

The first step costs 5 inactive, 15 below ASCII 48, 17 above 57 and
19 on a digit. The second costs 5 inactive, 19 on a nonletter below
97, 21 on an uppercase letter or nonletter at least 97, and 23 on a
lowercase letter. The tests independently verify maxima 19 and 23
and compare the exact total from prefix lengths, case counts and
first rejection bytes against the profiler on every input. Nine
outer visits plus both full passes include all inactive iterations.

At the first step the machine checks unsigned used visits against
9981 (10000 minus 19). Above that, execute the original expression
checks in order. At equality all paths fit. No worst-case cost is
debited. Only the selected path is charged. Fast charges settle before
all checked or observable operations. No reads or arithmetic move
across guards. Second-pass entry keeps the actual count and cursor,
and checks its own bound on each iteration. A malformed snapshot
still returns InputLimit before any visits. The original checked
overflow and byte bounds stay in place on both paths. The first
pass now has a separate fast body, increasing text 1844 to 2069 bytes.
Candidate ELF SHA-256
`564521e2567a9d529fbbdd30043a3288ea29567432a5edfa0ebcd53024db8218`.

## Reproduction and coverage

From compiler/experimental/scan-leaf on a trusted Linux x64 checkout

    node qualify.js sequence
    taskset -c 2 node endpoint/check.js sequence
    taskset -c 2 node endpoint/check.js sequence pilot > /tmp/seq-pilot.csv
    taskset -c 2 node endpoint/check.js sequence confirm > /tmp/seq-confirm.csv
    python3 sequence/stats.py sequence/pilot.csv
    python3 sequence/stats.py sequence/confirm.csv

The endpoint driver first runs the sequence qualification. It includes
prior scanner pins, unchanged single-repeat output, 30 additional
programs and 1255 total valid-length cases plus 190 malformed lengths.
Sixteen wrappers spend known visits before the unchanged endpoint
expression, including 18/19/20 remaining before the first step and
23/24/25 for a full single-digit input costing 19+5. For input 1a,
the first pass costs 19+17, the inactive suffix step costs 5, then
63/64/65 available at initial entry leave 22/23/24 for the active
suffix. Fourteen other programs exercise earlier Bounds, Overflow,
a short arm with less than maximum fuel, Limit and faults in a later
pass. Interpreter and profiler check all fault codes and visit totals.
The C and Rust controls cover the original full-budget endpoint only.

All four implementations passed the same 1536 records (768 edge,
768 runtime) and five malformed lengths per set plus truncation.
All timed results also match the full lexer interpreter's one-token
page result. Both Runelle binaries pass assembly, ELF, linked-byte
and register checks. The shared harness verifies ABI, snapshot
immutability and checksums. Plan mutations must fail. The historical
remainder gate and eight scalar/pair/parity tests also passed.

## Measurement

[Six pilot rounds](pilot.csv) and [12 fresh rounds](confirm.csv)
on Linux 6.18.64 x86-64 Xeon Platinum 8573C VM CPU 2, Node 24.22.3,
GCC 14.2 -O3, rustc 1.85.0 -O -C overflow-checks=yes -C panic=abort,
GNU binutils 2.44. Same [driver](../compare/README.md), seeded order
of four executables then its reverse, no samples discarded. Changing
is primary with 65536 normal by-value calls per phase. Staged repeats
each snapshot 256 times including calls, checksum and amortized copy.
ABI and snapshot columns measure separate harness work. Warm-cache
startup covers spawn through ready and exit. Do not subtract columns.
Confirmation medians [minimum, maximum] follow.

| Distribution | Implementation | Changing ns | Staged ns | ABI ns | Snapshot ns | Startup ms |
|---|---|---:|---:|---:|---:|---:|
| mixed | Prior | 1256.538 [1214.809, 1542.175] | 1028.356 [995.657, 1098.141] | 24.147 [22.746, 29.765] | 32.995 [31.655, 37.467] | 1.769 [1.631, 2.402] |
| mixed | Runelle | 968.035 [933.882, 1121.254] | 752.090 [723.993, 795.219] | 25.481 [23.091, 26.927] | 33.113 [30.858, 38.739] | 1.916 [1.666, 2.232] |
| mixed | C | 348.639 [329.188, 380.278] | 307.939 [297.349, 446.615] | 23.684 [22.620, 28.553] | 33.813 [32.138, 37.170] | 1.752 [1.591, 2.408] |
| mixed | Rust | 498.510 [484.051, 589.335] | 344.824 [332.073, 381.777] | 23.792 [22.800, 31.299] | 32.622 [32.000, 38.009] | 2.096 [1.774, 2.515] |
| digits | Prior | 1542.226 [1500.883, 2267.319] | 1500.858 [1466.278, 2727.000] | 24.914 [22.750, 30.666] | 33.268 [31.791, 36.308] | 1.958 [1.544, 3.628] |
| digits | Runelle | 782.226 [756.554, 980.224] | 760.450 [695.879, 888.695] | 25.512 [24.096, 55.406] | 32.994 [31.656, 42.577] | 2.007 [1.685, 2.701] |
| digits | C | 330.527 [299.719, 418.521] | 319.883 [294.379, 401.752] | 25.329 [22.970, 39.201] | 34.165 [32.217, 69.460] | 1.765 [1.584, 3.840] |
| digits | Rust | 388.071 [355.527, 516.395] | 401.005 [368.788, 439.251] | 26.087 [23.444, 32.420] | 34.083 [31.818, 42.283] | 2.157 [1.757, 3.158] |
| suffix | Prior | 1822.552 [1727.766, 2073.558] | 1241.949 [1199.070, 1976.861] | 24.463 [22.714, 27.090] | 36.030 [31.763, 42.414] | 1.850 [1.626, 2.705] |
| suffix | Runelle | 1838.190 [1764.318, 1895.804] | 1298.746 [1249.636, 1408.763] | 25.013 [22.869, 33.687] | 33.906 [31.735, 44.028] | 1.837 [1.599, 2.315] |
| suffix | C | 299.850 [283.173, 414.743] | 278.912 [260.484, 359.115] | 25.421 [22.901, 45.342] | 34.933 [33.093, 48.333] | 1.845 [1.586, 2.429] |
| suffix | Rust | 1087.096 [1073.889, 1178.305] | 469.825 [421.086, 669.196] | 24.204 [22.672, 34.390] | 33.716 [31.711, 43.594] | 2.229 [1.839, 2.672] |

Prior is #316. Mixed and digits won all six pilot and all twelve
confirmation pairs in both modes. Changing medians fell 23.0% and
49.3%. Median paired candidate/prior ratios were 0.7815 and 0.5054,
and staged ratios were 0.7246 and 0.4994. Long suffixes begin with
only one to four digits and spend most of pass one in the inactive
arm. Suffix pilot wins were 0/6 changing and 1/6 staged. Confirmation
wins were 7/12 and 4/12 respectively. Changing median rose 0.9%
despite a 0.9760 median paired ratio, staged median rose 4.6% (ratio
1.0418). No suffix gain claimed. Both peers won all 72 confirmation
comparisons each. Setup ranges overlap. Keep opt-in only. No full
lexer throughput, startup or cross-host claim.
