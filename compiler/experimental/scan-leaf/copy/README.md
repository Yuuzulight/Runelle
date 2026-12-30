# Coalescing local copies in a guarded repeat step

Opt-in compileCopy above #303 128caf2e0b865e1ec1b8c3501d2ea69355f0fe45.
No source, ABI, default compiler, control, fixture or workload changes.

## Evidence and rule

In the #303 read256 disassembly, a width mismatch jumps to +0x2b4.
From there through +0x304 twelve mov instructions copy two fields
from stack offsets 16/20 to 48/52, then 128/132 and back to 16/20.
Only an increment of the visit count separates those moves. Earlier,
+0x10a through +0x118 copy width through another temporary. The C and
Rust controls keep the state in registers. The new width mismatch goes
to +0x21a, adds one visit and rejoins at +0x21d. The five preceding
visits and per-step budget test are still present. The digit arm
commits width directly at +0x206 after the overflow branch.

The transformation uses no source names, field numbers or constants.
Only the guarded forward step of the existing fuel plan is considered.
Compute liveness backwards over both edges of conditionals. Pin words
used by surrounding operations and incoming reads. Protect these words
also at potential faults. A store interferes with every distinct live
word except a direct copy source (same value at that point). Greedily
merge noninterfering source and destination groups in reverse order,
never joining two pinned words. Remove redundant self copies, retaining
a load when eax remains live. The common increment and back edge lead
to a fresh eax load before use.

Before encoding, a separate bounded symbolic traversal checks the
proposed change. It starts with distinct symbols for every external word,
rejects unknown scratch reads, and explores both successors without
assuming any predicate outcome. It compares exact branch operands,
visit increments, checked operands, visible state at each potential
fault, and every outgoing word. The original checked body, guard and
continuation must match as instructions. The encoder resolves changed
branch distances. If the proposal or traversal fails, including exceeding
16384 traversal steps per body, return the prior object. The step cannot
observe flags across operations. Its source has no access to private
scratch. This check is specific to the existing internal instruction set.

Text shrank from 2710 to 2472 bytes. New ELF SHA-256
`6e0475fa6e2002f2a63649da1a2c0a66888c1cc36414495603cf22c29814d4cd`.
The original and #303 pins remain active. No timing of compilation here.

## Reproduction

From compiler/experimental/scan-leaf on a trusted Linux x64 checkout

    node qualify.js copy
    taskset -c 2 node compare/check.js copy
    taskset -c 2 node compare/check.js copy pilot > /tmp/copy-pilot.csv
    taskset -c 2 node compare/check.js copy confirm > /tmp/copy-confirm.csv
    python3 fuel/stats.py copy/pilot.csv
    python3 fuel/stats.py copy/confirm.csv

The comparison runs all three qualifications first. The candidate passed
1069 valid-length and 122 malformed rows, including seven extra programs
covering swaps, repeated fields, conditional permutations and competing
faults. Deliberate plan mutations test rejection. Each of the four
executables passed 1537 identical scanner records, five oversized lengths
per set and truncation. Interpreter, independent profiler, threshold and
low-fuel tests, assembly, ELF and linked verification, immutability and
nonvolatile register probes remain active. Eight earlier scalar/pair/parity
tests passed and the historical remainder gate retained its pinned objects.

## Measurements

[Six pilot rounds](pilot.csv) and [12 confirmation rounds](confirm.csv)
on a Linux 6.18.64 x86-64 VM, Xeon Platinum 8573C, CPU 2, Node 24.22.3,
GCC 14.2 -O3, rustc 1.85.0 -O -C overflow-checks=yes -C panic=abort,
binutils 2.44. [Baseline method](../compare/README.md) with four separate
executables, seeded randomized order followed by its reverse. No discards.
Changing uses 65536 calls on a sequence of 256 runtime snapshots with
ordinary by-value calls. Staged invokes each snapshot 256 times with
amortized copying, still including call and checksum. ABI and snapshot
columns are independent harness measurements. Startup covers spawn,
ready and exit with warm caches. Do not subtract these measurements.
Confirmation medians [minimum, maximum] follow.

| Distribution | Implementation | Changing ns | Staged ns | ABI ns | Snapshot ns | Startup ms |
|---|---|---:|---:|---:|---:|---:|
| mixed | Prior | 480.335 [458.049, 674.740] | 445.823 [420.308, 673.949] | 24.458 [22.772, 32.463] | 32.725 [30.370, 41.242] | 1.895 [1.546, 2.704] |
| mixed | Runelle | 365.337 [337.896, 387.265] | 323.484 [303.602, 360.270] | 24.918 [22.769, 31.871] | 32.159 [30.395, 35.960] | 1.886 [1.592, 3.757] |
| mixed | C | 101.242 [91.357, 133.300] | 66.781 [61.948, 75.612] | 25.876 [23.394, 35.444] | 35.185 [30.295, 46.685] | 1.744 [1.511, 2.293] |
| mixed | Rust | 124.386 [117.415, 133.985] | 90.725 [83.893, 99.212] | 24.725 [22.646, 32.394] | 33.786 [30.589, 39.756] | 2.170 [1.878, 2.591] |
| digits | Prior | 1076.054 [1031.619, 1086.871] | 1044.548 [1021.925, 1157.586] | 24.607 [22.671, 28.104] | 33.371 [32.667, 60.211] | 1.834 [1.570, 2.521] |
| digits | Runelle | 746.951 [710.866, 1002.026] | 739.297 [707.007, 938.170] | 26.001 [23.132, 56.340] | 34.662 [32.145, 76.710] | 1.835 [1.561, 2.437] |
| digits | C | 185.202 [172.895, 220.562] | 159.181 [145.599, 168.897] | 25.712 [23.264, 30.294] | 35.647 [33.327, 42.357] | 1.751 [1.532, 2.440] |
| digits | Rust | 256.730 [240.606, 279.272] | 226.424 [204.661, 279.277] | 25.746 [23.266, 55.631] | 35.388 [34.192, 41.624] | 2.329 [1.774, 3.090] |
| early | Prior | 618.991 [558.013, 652.195] | 636.804 [583.531, 1241.458] | 25.493 [22.797, 30.277] | 35.835 [32.281, 47.849] | 1.907 [1.587, 5.480] |
| early | Runelle | 452.118 [432.915, 525.715] | 391.670 [363.938, 440.096] | 25.451 [22.677, 35.735] | 35.100 [33.431, 40.284] | 1.949 [1.610, 2.051] |
| early | C | 130.832 [119.621, 143.095] | 91.992 [84.672, 99.367] | 26.078 [24.377, 30.847] | 34.284 [32.660, 40.496] | 1.927 [1.562, 2.586] |
| early | Rust | 164.191 [147.298, 182.056] | 124.129 [111.494, 262.748] | 25.339 [23.225, 30.449] | 36.153 [32.452, 40.232] | 2.164 [1.748, 4.532] |

Prior is #303. The candidate won 6/6 pilot pairs on each changing set
and each staged set except staged mixed (5/6). It won all 12 confirmation
pairs in each of the six comparisons. Changing medians fell 23.9% mixed,
30.6% digits and 27.0% early. Staged early fell 38.5%. Median paired
candidate/prior ratios were 0.7435, 0.7085, 0.7398 changing and 0.7267,
0.6967, 0.6251 staged. Both controls were faster in every confirmation
pair. Candidate changing times remained 3.47–4.04 times C and 2.81–2.96
times Rust by paired medians. Setup and startup ranges overlap. No
application claim, hardware counters or direct timing against #298.
