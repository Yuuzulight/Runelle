# Direct branches for comparisons at guarded repeat entry

Opt in with compileCarry(source,'linux-x64') above [#328](../byteclass/README.md)
at 3573e70d0c38e9da8ef8d444082d45e99a0dfb2e. The [endpoint](../endpoint/source.js),
input generator, by-value ABI, table and all four controls are unchanged.

## Decision and validation

In the #328 linked suffix loop, 0x1d71 through 0x1d84 materialize a
comparison, save and reload its Boolean, then test it to branch. The
first loop does the same. GCC table code at 0x1a10 uses cmp and je,
and Rust also directly compares loop state. This difference occurs
on every fast step including inactive steps. No hardware counters used.

Match only the first six operations after a verified step guard.
They must load a register, compare against another register with signed
lt or eq, store and reload one temporary, add a visit count and branch
on false. Move that exact charge across only total register operations
and an internal temporary. Branch with signed jge or jne respectively.
No input access, checked operation, label, conditional transfer or
per-expression fuel check moves. The scratch Boolean need never exist.

The independent verifier reconstructs the deleted operations against
the original validated plan. It follows both successors on the new
graph, tracking possible differences in eax and the physical register
or stack location of the deleted store until overwritten. It rejects
any affected read, including through an alias or loop back edge, or
observable return. The new comparison reads neither flags nor eax.
Fault exits use their own result and the unchanged visit count.
Both original 19/23 maximum step guards, exact charges, slow paths,
read bounds, overflow checks, full passes and cursor updates remain.
An unproved candidate retains the prior plan.

The linked entry now shows add, cmp, jne at 0x1a79 and 0x1d63 instead
of nine instructions each. Text including the 256-byte table shrinks
2170 to 2142 bytes. ELF SHA-256
`eabe562ef64540dea733a22e36e067583be7db926dddb32197ea49b5773c242e`.

## Verification and reproduction

From compiler/experimental/scan-leaf on trusted Linux x64

    taskset -c 2 node endpoint/check.js carry
    taskset -c 2 node endpoint/check.js carry pilot > /tmp/carry-pilot.csv
    taskset -c 2 node endpoint/check.js carry confirm > /tmp/carry-confirm.csv
    python3 byteclass/stats.py carry/pilot.csv
    python3 byteclass/stats.py carry/confirm.csv

The driver includes qualify.js carry. It verified 3,307 valid-length
cases and 206 malformed lengths, including the old scanner, threshold
and fault fixtures and four independent recurrences at every length
0..256. These exercise signed operand order, equality, overflow and
ineligible checked arithmetic. Mutations to polarity, operand, target,
charge, guard and newly live results fail verification. Prior hashes,
GNU as text, no relocations, ELF structure and linked bytes are checked
before native Runelle execution. Six implementations each check 1,536
valid records and 20 malformed lengths plus truncated input refusal.
The profiler, interpreter, original lexer resume on timed inputs and
independent charge calculations agree. The controls use the previously
proved fixed-budget bound. Only Runelle tests variable remaining fuel.

## Measurement

Linux 6.18.64 x64 VM, Xeon Platinum 8573C CPU 2, Node 24.22.3,
binutils 2.44, GCC 14.2 -O3, rustc 1.85 -O with overflow checks and
panic abort. Six shuffled pilot rounds (35/36 wins over #328), then
12 fresh rounds, each permutation paired with its reverse. Each batch
warms up and checks output and visit digests for 65,536 calls per mode.
Changing cycles over 256 snapshots, staged repeats one 256 times before
switching. Envelope and snapshot preparation are separate measurements,
never subtracted. Startup covers Node spawning the ready process through
exit. No compilation or application timing is inferred.

Paired median time relative to #328 fell 16.07% / 15.60% mixed,
7.05% / 3.66% digits, 28.13% / 28.57% suffix (changing / staged).
Runelle won 70/72. No median regression was observed in these six
cells. Long suffix beats RustTable in both modes, but original Rust
still has the better staged median. Both C controls win every pair.
All outliers retained. This is one endpoint on one host only.

Confirmation medians [min, max], ns per call except startup in ms.
Prior means #328 and Runelle means compileCarry.

| Distribution | Implementation | Changing | Staged | Envelope | Snapshot | Startup |
|---|---|---|---|---|---|---|
| mixed | Prior | 758.032 [733.174, 1482.554] | 708.130 [679.922, 759.180] | 24.476 [22.884, 37.662] | 33.593 [31.520, 41.210] | 1.941 [1.609, 2.323] |
| mixed | Runelle | 632.740 [595.811, 676.929] | 610.475 [581.315, 635.009] | 23.650 [22.756, 28.358] | 34.744 [30.795, 49.438] | 1.714 [1.587, 2.280] |
| mixed | C | 355.833 [325.139, 379.310] | 315.350 [295.477, 345.594] | 26.793 [24.208, 30.002] | 34.013 [31.202, 39.653] | 1.771 [1.632, 2.566] |
| mixed | Rust | 514.715 [469.733, 687.420] | 334.694 [314.402, 361.097] | 24.101 [22.996, 31.094] | 34.080 [31.120, 36.897] | 1.996 [1.877, 2.596] |
| mixed | CTable | 266.012 [251.072, 288.683] | 223.348 [206.911, 245.282] | 24.390 [22.727, 35.494] | 34.578 [30.948, 42.979] | 1.844 [1.606, 2.238] |
| mixed | RustTable | 433.925 [419.217, 509.027] | 388.029 [353.898, 441.093] | 24.479 [22.897, 27.927] | 33.250 [31.199, 37.329] | 2.068 [1.848, 4.987] |
| digits | Prior | 778.131 [759.248, 810.663] | 748.406 [717.411, 795.610] | 24.770 [23.084, 26.981] | 34.589 [31.686, 38.801] | 1.937 [1.740, 2.566] |
| digits | Runelle | 734.575 [699.957, 769.376] | 719.079 [671.546, 743.365] | 25.142 [23.166, 33.853] | 36.341 [32.345, 41.289] | 1.907 [1.690, 2.980] |
| digits | C | 332.652 [314.376, 366.227] | 312.296 [301.000, 342.218] | 25.633 [22.721, 57.075] | 35.277 [31.960, 38.754] | 1.849 [1.663, 2.933] |
| digits | Rust | 390.076 [370.261, 422.383] | 413.575 [391.867, 440.453] | 25.813 [23.627, 31.102] | 36.375 [31.646, 40.570] | 2.023 [1.860, 2.596] |
| digits | CTable | 277.592 [262.620, 306.102] | 245.996 [223.904, 322.553] | 24.956 [22.842, 39.739] | 33.549 [31.865, 37.538] | 1.884 [1.614, 2.095] |
| digits | RustTable | 362.438 [345.407, 376.642] | 398.514 [373.508, 445.337] | 25.818 [22.864, 32.855] | 34.667 [31.432, 43.916] | 2.151 [1.870, 2.630] |
| suffix | Prior | 925.443 [847.957, 1307.469] | 850.868 [806.801, 1563.170] | 25.814 [23.132, 29.415] | 33.964 [31.717, 39.019] | 1.919 [1.671, 3.370] |
| suffix | Runelle | 640.552 [622.281, 993.642] | 625.832 [581.518, 1022.829] | 25.579 [23.239, 38.199] | 34.760 [32.120, 59.999] | 1.865 [1.709, 2.391] |
| suffix | C | 307.983 [293.701, 496.413] | 273.738 [257.107, 393.976] | 25.816 [23.371, 30.588] | 34.960 [32.878, 59.847] | 2.071 [1.610, 2.437] |
| suffix | Rust | 1124.811 [1111.197, 1656.842] | 465.347 [437.511, 775.886] | 25.422 [22.800, 40.444] | 34.374 [31.662, 50.224] | 2.257 [1.907, 4.115] |
| suffix | CTable | 270.493 [258.581, 532.672] | 240.699 [217.893, 352.612] | 25.188 [23.464, 33.590] | 34.544 [31.794, 55.601] | 1.875 [1.650, 4.435] |
| suffix | RustTable | 794.219 [759.239, 1151.048] | 779.200 [749.223, 1405.909] | 26.992 [22.565, 41.917] | 37.926 [32.306, 52.468] | 2.233 [1.917, 4.246] |

Candidate pair ratios and strict win counts

```text
mixed Prior changing_ns paired median candidate/peer 0.8393, candidate wins 12/12
mixed Prior staged_ns paired median candidate/peer 0.8440, candidate wins 12/12
mixed C changing_ns paired median candidate/peer 1.8171, candidate wins 0/12
mixed C staged_ns paired median candidate/peer 1.9233, candidate wins 0/12
mixed Rust changing_ns paired median candidate/peer 1.2567, candidate wins 1/12
mixed Rust staged_ns paired median candidate/peer 1.8202, candidate wins 0/12
mixed CTable changing_ns paired median candidate/peer 2.3952, candidate wins 0/12
mixed CTable staged_ns paired median candidate/peer 2.7045, candidate wins 0/12
mixed RustTable changing_ns paired median candidate/peer 1.4680, candidate wins 0/12
mixed RustTable staged_ns paired median candidate/peer 1.5747, candidate wins 0/12
digits Prior changing_ns paired median candidate/peer 0.9295, candidate wins 11/12
digits Prior staged_ns paired median candidate/peer 0.9634, candidate wins 11/12
digits C changing_ns paired median candidate/peer 2.2112, candidate wins 0/12
digits C staged_ns paired median candidate/peer 2.3026, candidate wins 0/12
digits Rust changing_ns paired median candidate/peer 1.8737, candidate wins 0/12
digits Rust staged_ns paired median candidate/peer 1.7180, candidate wins 0/12
digits CTable changing_ns paired median candidate/peer 2.6104, candidate wins 0/12
digits CTable staged_ns paired median candidate/peer 2.9488, candidate wins 0/12
digits RustTable changing_ns paired median candidate/peer 2.0200, candidate wins 0/12
digits RustTable staged_ns paired median candidate/peer 1.8090, candidate wins 0/12
suffix Prior changing_ns paired median candidate/peer 0.7187, candidate wins 12/12
suffix Prior staged_ns paired median candidate/peer 0.7143, candidate wins 12/12
suffix C changing_ns paired median candidate/peer 2.1029, candidate wins 0/12
suffix C staged_ns paired median candidate/peer 2.3059, candidate wins 0/12
suffix Rust changing_ns paired median candidate/peer 0.5659, candidate wins 12/12
suffix Rust staged_ns paired median candidate/peer 1.3574, candidate wins 1/12
suffix CTable changing_ns paired median candidate/peer 2.3701, candidate wins 0/12
suffix CTable staged_ns paired median candidate/peer 2.6732, candidate wins 0/12
suffix RustTable changing_ns paired median candidate/peer 0.8079, candidate wins 12/12
suffix RustTable staged_ns paired median candidate/peer 0.7989, candidate wins 11/12
```
