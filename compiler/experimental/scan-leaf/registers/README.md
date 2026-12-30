# Private leaf register allocation

Base #309 45fd57dbc715b66958695da5507b96b9e8693583. Opt-in
compileRegisters. Same source, input sequence, private ABI, instruction
plan, checked slow path, controls and driver. No default compiler change.

## Disassembly and implementation

The previous read256 loop at offsets 0xea and 0xf1 reads the index and
count from stack. Even the inactive tail reloads the width and index,
then stores and reloads the predicate at 0x11e and 0x125. On active
iterations the fetched octet is stored at 0x156 then reloaded at 0x169
and potentially 0x1b6. The GCC and Rust controls keep the corresponding
values in registers. The candidate header at 0xbf uses esi for the
index, r10d for count and ecx for width. No local spills on this source.
The snapshot and its bounds still reside on the stack.

The allocator takes the validated #309 plan, computing live words at
each instruction by backward fixed point over branches, back edges and
the insufficient-fuel transfer. Each store or increment conflicts with
other words live at its exit. Greedy coloring in descending static
reference count uses only ecx, esi, edi and r8d through r11d. Uncolored
words retain their own stack slots. There are no calls within the leaf.
The allocation does not touch eax (accumulator), edx (exact visits),
rsp or any callee-saved register. Arithmetic and comparison register
forms preserve operand order, width and checked flags.

A separate forward analysis starts with unknown register contents.
Stores establish a slot identity. All incoming paths must agree on
that identity before each read, including read-modify-write increments.
A join that loses knowledge forces rechecking its successors. Any
conflict, unsupported operation, failed proof or failure to converge
within 64 backward passes retains the #309 object. The scanner uses
six registers across 54 distinct local words. Its text shrinks from
2472 to 1728 bytes. ELF SHA-256
`2b41fb049dd8ff39d0b4db825b1ede546f075e40c957d8e528721a1e8583d9f3`.

The comparison runs the original, fuel, copy and register qualifications.
Checks include all earlier object hashes, an identical operation list,
bad allocation rejection, independent GNU assembly, object and linked
bytes, input immutability, ABI probes, exact interpreter and profiler
comparisons and fuel/fault ordering. The register suite passed 1089
valid-length rows and 130 malformed lengths. Four additional fixtures
cover forced spills, checked multiplication, signed predicates and nested
repeat back edges. Each of the four timed implementations passed 1537
scanner records plus oversized and truncated frames. Eight earlier
scalar/pair/parity tests and the historical remainder gate passed.

## Reproduce from compiler/experimental/scan-leaf

    node qualify.js registers
    taskset -c 2 node compare/check.js registers
    taskset -c 2 node compare/check.js registers pilot > /tmp/reg-pilot.csv
    taskset -c 2 node compare/check.js registers confirm > /tmp/reg-confirm.csv
    python3 fuel/stats.py registers/pilot.csv
    python3 fuel/stats.py registers/confirm.csv

[Six pilot rounds](pilot.csv) and [twelve confirmation rounds](confirm.csv).
Same [protocol](../compare/README.md) with four shuffled executables
and the order reversed on alternating rounds. No discarded samples.
Linux 6.18.64 Xeon Platinum 8573C VM, taskset CPU 2, Node 24.22.3,
GCC 14.2 -O3, rustc 1.85.0 -O -C overflow-checks=yes -C panic=abort,
GNU binutils 2.44. Changing is primary, with 65536 normal by-value
calls on runtime records. Staged reuses each outgoing argument for
256 invocations, including calls, checksum and amortized staging.
ABI transport and native snapshot preparation are independent harness
measurements. Startup covers spawn through ready and exit with warm
filesystem caches. Do not subtract columns. Confirmation medians
[minimum, maximum] follow.

| Distribution | Implementation | Changing ns | Staged ns | ABI ns | Snapshot ns | Startup ms |
|---|---|---:|---:|---:|---:|---:|
| mixed | Prior | 344.379 [327.759, 384.333] | 318.701 [294.538, 392.806] | 24.725 [22.762, 29.029] | 32.020 [30.057, 46.117] | 1.742 [1.638, 2.088] |
| mixed | Runelle | 310.817 [281.945, 332.726] | 261.354 [247.634, 312.585] | 25.969 [22.715, 31.700] | 33.714 [30.398, 35.490] | 1.758 [1.546, 1.984] |
| mixed | C | 103.167 [90.964, 115.704] | 62.951 [58.816, 77.333] | 24.522 [22.665, 30.555] | 32.231 [30.788, 35.434] | 1.800 [1.552, 2.192] |
| mixed | Rust | 126.376 [112.457, 151.424] | 91.709 [79.348, 100.960] | 25.054 [22.846, 30.262] | 32.577 [30.076, 41.223] | 1.943 [1.759, 2.524] |
| digits | Prior | 756.091 [723.012, 2043.886] | 730.551 [694.836, 776.046] | 25.880 [23.327, 34.025] | 36.699 [32.309, 43.129] | 2.129 [1.631, 3.079] |
| digits | Runelle | 670.143 [641.519, 788.723] | 643.300 [615.066, 862.651] | 25.937 [23.484, 33.478] | 34.380 [33.543, 55.673] | 1.962 [1.725, 2.554] |
| digits | C | 185.882 [174.923, 199.433] | 156.156 [145.047, 172.366] | 23.831 [22.771, 30.255] | 36.328 [32.554, 39.826] | 1.723 [1.537, 2.194] |
| digits | Rust | 248.659 [241.672, 272.529] | 225.678 [207.194, 279.532] | 24.009 [22.888, 28.943] | 34.883 [32.492, 40.694] | 2.033 [1.807, 2.591] |
| early | Prior | 442.135 [422.225, 472.137] | 393.859 [377.031, 627.782] | 25.120 [22.659, 56.517] | 34.232 [32.329, 69.723] | 1.838 [1.566, 2.448] |
| early | Runelle | 327.299 [300.859, 374.190] | 294.464 [269.945, 339.549] | 24.259 [22.969, 30.756] | 35.997 [33.142, 43.530] | 1.937 [1.543, 4.397] |
| early | C | 124.926 [116.114, 148.585] | 91.131 [86.089, 110.184] | 25.965 [22.907, 33.552] | 35.665 [32.840, 54.006] | 1.788 [1.578, 2.406] |
| early | Rust | 158.167 [148.611, 174.089] | 122.523 [113.714, 159.018] | 24.711 [22.834, 33.446] | 36.272 [32.780, 57.530] | 1.979 [1.823, 2.628] |

Prior is #309. Pilot wins over Prior were 5/6 in each mixed mode,
6/6 otherwise. Confirmation wins for changing and staged respectively
were mixed 12/12 and 11/12, digits 10/12 and 11/12, early 12/12 and
12/12. Changing medians fell 9.7%, 11.4% and 26.0%. Candidate wins
against C and against Rust were each 0/12 in every distribution and
mode. Median paired candidate/C ratios were 3.08, 3.65, 2.59 changing
and 4.19, 4.12, 3.16 staged. Candidate/Rust ratios were 2.41, 2.71,
2.02 changing and 2.91, 2.92, 2.40 staged. The compiler still materializes
booleans and emits register copies and per-step guards. No hardware
counter attribution, compile-time gain, startup benefit or application
performance claim. The synthetic snapshots are for the unchanged scanner.
