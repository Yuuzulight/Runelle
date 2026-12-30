# Checked byte predicates in a guarded repeat

Opt in with compileClass(source,'linux-x64'). Based on [#321](../sequence/README.md)
at 023158e1f9803c61383b2104530b409e8aff994c. This tests the existing
[numeric endpoint](../endpoint/README.md) in isolation. No CLI change.
Both complete repeats and all 1,536 valid records are unchanged.

## Evidence and limits

In the prior linked read256 the checked byte load at 0x1d9c was followed
by comparisons against 91, 65, 97 and 123, conditional jumps at
0x1dc4, 0x1de6 and 0x1e28, and separate visit additions. Changing
letter case selects different paths. These are disassembly observations,
without hardware misprediction counters. The new 0x1da4 sequence uses
six instructions to load and unpack a byte, charge visits and leave the
Boolean in eax. The result branch, cursor addition and its overflow
check remain. Instructions shrink from 2069 to 1914 bytes. The read-only
table after ret makes .text 2170 bytes. GNU as and linked bytes include
the table. Candidate object SHA-256
`eb572e6d85e939a4dd3256d147b4fdea2e5ff4dae54e8ea35740e7969375a580`.

The pass starts only from a compiler-generated sequence plan. It tries
one region after a checked, zero-extending byte load and before a Boolean
branch, with at least two internal conditional decisions and at most 96
operations. It evaluates only local copies, constants, signed comparisons,
forward branches and exact visit additions on all 256 byte values.
Reads of other data, unchecked incoming locals, arithmetic and calls are
excluded. Only the selected path contributes. The packed value is twice
the exact visits plus the Boolean. Each cost must fit seven bits.
An independent forward partition over physical locations checks every
entry. It checks the unchanged prefix and tail, isolated edges, the
enclosing guard and dead writes through both successor arms, slow paths
and back edges. A globally free r11 is required. Otherwise keep the prior
plan. No external table, pointers or executable input are accepted.

The prior independent guards still bound each step at 19 and 23 visits.
The fast region cannot fault. Suffix classification itself costs 9 below
97 and 11 otherwise. The consumer still charges for the selected arm.
Insufficient budgets use the original expression checks. Input length,
bounds, first fault and immutable by-value ABI remain unchanged.
Neither control requires a low-fuel slow path on these fixed-budget
records. An accepted byte can be active in just one pass, and there
are at most two rejecting active steps, so even 9 + 28*256 + 12 + 16
fits 10,000. The tests separately exercise near-limit wrappers.

## Reproduce

From compiler/experimental/scan-leaf on trusted Linux x64, select an
available logical CPU. The endpoint command includes qualify.js classes.

    taskset -c 2 node endpoint/check.js classes
    taskset -c 2 node endpoint/check.js classes pilot > /tmp/class-pilot.csv
    taskset -c 2 node endpoint/check.js classes confirm > /tmp/class-confirm.csv
    python3 byteclass/stats.py byteclass/pilot.csv
    python3 byteclass/stats.py byteclass/confirm.csv

Qualification passed 2,279 valid-length and 198 malformed cases,
including the prior scanner pins, threshold and fault cases, a held-out
predicate and three fallback programs across all octets. Mutations of
cost, result, guard, scratch availability and live writes are rejected.
The six endpoint binaries each checked 1,536 valid and 20 malformed
rows plus short-input refusal, including interpreter and profiler
comparison and original lexer resume checks for the timed data.
Assembly, ELF and linked text checks precede native execution of both
Runelle objects. The original C and Rust controls remain. Additional
table controls encode the whole active suffix step, including the
cursor increment, in one lookup. The preflight caught a one-visit
error in the initial C table before any timing. The fixed controls
passed all checks. Final extra proof bounds and mutation tests were
requalified with the same pinned object after timing.

## Paired evidence

Linux 6.18.64 x64 VM, Xeon Platinum 8573C CPU 2, Node 24.22.3,
binutils 2.44, GCC 14.2.0 -O3, rustc 1.85.0 -O with overflow checks
and panic abort. Six randomized pilot rounds, then 12 fresh confirmation
rounds, reversing each permutation once. Each run checks 65,536 results
by checksum per mode after warmup. Changing cycles through 256 snapshots.
Staged reuses one snapshot for 256 calls before moving to the next.
Envelope and snapshot preparation are separate diagnostics, never
subtracted. Startup measures spawning the ready process through exit
including Node overhead. No compilation time is included.

Median paired elapsed time fell 53.22% changing and 34.89% staged on
long suffixes (12/12 each), 22.69% and 6.47% on mixed (12/12 and 10/12).
Digits never enter this classifier. Changing digits were 0.51% lower
(6/12), staged 0.45% higher (4/12), inconclusive with the opposite
staged pilot sign. No digits gain or guaranteed nonregression.
Against original Rust the candidate won 12/12 changing suffix pairs
and 0/12 in each other cell. Against original C and both table controls
it won 0/12 in every cell. There is still a substantial gap on this
kernel. No full lexer or application result is implied.

Confirmation medians [min, max], ns per call except startup in ms.

| Distribution | Implementation | Changing | Staged | Envelope | Snapshot | Startup |
|---|---|---|---|---|---|---|
| mixed | Prior | 994.217 [948.492, 1102.111] | 764.850 [710.038, 825.511] | 26.711 [22.873, 34.513] | 35.071 [31.146, 56.967] | 1.987 [1.565, 2.722] |
| mixed | Runelle | 778.424 [724.957, 808.455] | 722.243 [678.260, 759.398] | 25.116 [23.396, 32.623] | 33.931 [31.162, 73.132] | 1.972 [1.617, 2.558] |
| mixed | C | 362.476 [330.325, 474.640] | 324.859 [294.466, 444.766] | 24.823 [22.664, 28.673] | 35.259 [32.106, 55.389] | 1.926 [1.671, 3.408] |
| mixed | Rust | 516.654 [477.121, 576.122] | 344.951 [326.759, 366.280] | 25.856 [22.658, 32.988] | 32.311 [30.810, 40.035] | 2.151 [1.806, 2.611] |
| mixed | CTable | 267.503 [248.888, 291.604] | 228.462 [207.684, 254.433] | 25.302 [23.356, 34.889] | 34.708 [31.643, 38.954] | 1.885 [1.606, 2.116] |
| mixed | RustTable | 434.276 [415.432, 462.806] | 377.581 [354.720, 479.586] | 25.123 [22.883, 43.227] | 34.157 [32.187, 48.497] | 2.071 [1.865, 3.182] |
| digits | Prior | 796.538 [765.363, 823.857] | 759.773 [717.371, 794.040] | 24.810 [22.553, 39.219] | 33.499 [31.446, 42.405] | 1.702 [1.604, 2.265] |
| digits | Runelle | 793.099 [741.866, 828.078] | 756.329 [729.368, 805.929] | 24.817 [23.172, 27.859] | 35.093 [32.349, 43.376] | 1.845 [1.686, 2.227] |
| digits | C | 340.531 [315.483, 355.617] | 305.931 [287.860, 374.045] | 24.857 [22.909, 34.086] | 34.546 [32.443, 45.217] | 1.772 [1.587, 2.552] |
| digits | Rust | 389.530 [361.547, 444.834] | 407.818 [384.529, 526.354] | 24.547 [22.930, 28.389] | 34.587 [32.852, 42.749] | 2.069 [1.885, 2.593] |
| digits | CTable | 280.664 [265.198, 330.292] | 244.977 [231.140, 274.319] | 24.410 [22.765, 27.419] | 34.471 [32.003, 36.838] | 1.736 [1.554, 3.054] |
| digits | RustTable | 377.683 [350.859, 429.216] | 401.939 [368.144, 422.194] | 25.994 [23.169, 47.763] | 35.544 [31.634, 41.673] | 2.171 [1.783, 2.519] |
| suffix | Prior | 1858.951 [1811.160, 1936.037] | 1306.527 [1254.721, 1346.807] | 25.176 [23.675, 32.218] | 34.404 [31.938, 40.227] | 2.020 [1.771, 3.645] |
| suffix | Runelle | 872.958 [847.591, 921.088] | 850.727 [808.395, 886.773] | 28.204 [22.891, 41.999] | 34.880 [31.769, 54.928] | 1.809 [1.666, 2.593] |
| suffix | C | 316.952 [295.894, 402.552] | 273.177 [259.947, 299.867] | 23.749 [22.523, 27.843] | 35.033 [32.371, 43.398] | 1.913 [1.613, 2.279] |
| suffix | Rust | 1128.532 [1102.559, 1173.145] | 452.558 [441.002, 532.784] | 25.715 [22.773, 33.707] | 34.625 [31.709, 39.633] | 2.051 [1.819, 2.916] |
| suffix | CTable | 272.765 [253.022, 290.998] | 235.695 [226.949, 271.875] | 25.139 [22.646, 30.912] | 35.794 [32.213, 44.810] | 1.874 [1.659, 2.909] |
| suffix | RustTable | 795.324 [771.247, 840.647] | 739.587 [721.219, 804.304] | 24.664 [22.833, 30.062] | 34.430 [31.721, 38.038] | 1.936 [1.810, 4.411] |
