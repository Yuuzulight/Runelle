# Direct signed comparison with an immediate in a guarded repeat

Opt-in Linux x64 experiment above #348 af18569e11ee5c05ff25c7c9d8c56eab2eb22416.
The [decimal accumulator](../bytemap/README.md), signed byte map, checked
arithmetic, by-value input ABI and C, Rust and table controls are unchanged.
Native compilation covers the five reachable functions in a pinned
standalone unit. The actual module entry remains the interpreter oracle.
No default, module loader or CLI change.

## Disassembly and scope

In the linked #348 read256, 0x1acd..0x1ae7 tests whether the accumulator
is already invalid. The second sequence at 0x1b2a..0x1b48 tests whether
the decoded integer is negative. Each executes 11 instructions including
constant materialization, register copies, setl, movzbl and a Boolean
test. GCC and Rust branch on the register directly. In the candidate
these sequences become three instructions each, add visits, cmp against
the immediate, then jle or jge (0x1acd..0x1ad3 and 0x1b16..0x1b1c).
That removes 16 instructions per active digit and eight on an inactive
step. This is a static path count backed by paired native measurements,
without hardware counters. The ELF shrinks 2399 to 2355 bytes. Both
include the same 512-byte map. Candidate SHA-256
`7a144e3eb637ddfb7b8033c7da298cd9fe94e9aeb4d2fb50377cec40f567d483`.

compileImmediate accepts the original source and target. It proposes
a direct compare only for an exact contiguous sequence in the guarded
fast body. There is no input or source-name matching. For signed
x < n the false edge is x >= n. For n < x it is x <= n. Either
equality order uses jne. The encoder sign-extends a one-byte immediate
only in -128..127, otherwise using a full 32-bit immediate.

An independent verifier reconstructs the eight prior operations and
compares every other operation exactly. It rejects physical aliases
between the constant temporary and the compared register. Backward
liveness runs on the proposed graph up to a fixed point, including
back edges, both successors, original low-fuel fallback and returned
eax. If the constant slot, Boolean slot or eax can be read before
replacement, or analysis fails to converge, keep the original object.
The exact same charge moves only over total internal moves and a pure
comparison, inside the already reserved step. No checked access,
arithmetic or branch crosses the charge. Both accumulator overflow
edges remain, one visit apart. No change to the 36-visit guard, byte
read, immutable lookup, first fault or iteration count.

## Reproduction from compiler/experimental/scan-leaf

    node qualify.js bounds
    node words/check.js bounds
    node endpoint/check.js carry
    node negative/check.js map
    taskset -c 2 node negative/check.js immediate
    taskset -c 2 node negative/check.js immediate pilot > /tmp/imm-pilot.csv
    taskset -c 2 node negative/check.js immediate confirm > /tmp/imm-confirm.csv
    python3 negative/stats.py immediate/pilot.csv
    python3 negative/stats.py immediate/confirm.csv

Every implementation verified 3,853 valid-length inputs (including
syntax failures and checked overflow), 20 malformed lengths and short
input refusal. The original module interpreter, both profiler forms
and an independent BigInt model agree on result or fault and exact
fuel. The native gate checks assembler text, no relocations, ELF,
linked bytes, ABI and input preservation. Nine extra recurrences run
all lengths 0..256 (2,313 cases), exercising Int32 endpoints, both
operand orders, immediate size boundaries, checked overflow and rejected
shapes. Twelve budget wrappers check 60 cases including low fuel and
the exact fast threshold. Negative plans test wrong operands, flags,
target, charge, guard, alias and newly live results on both edges.
They never run as machine code.

## Results

Linux 6.18.64 x64 VM, Xeon Platinum 8573C CPU 2, Node 24.22.3,
GCC 14.2 -O3, rustc 1.85 -O with overflow checks and panic abort,
binutils 2.44. The first 256 records per set are the original #348
data. Three more seeds of the same generator expand each set to 1,024.
Each warmed batch checks value and visit digests for 262,144 calls
per mode. Changing cycles through records. Staged reuses each record
256 times before switching. Envelope and snapshot preparation are
separate diagnostics, never subtracted. Startup measures Node spawning
the ready process through exit and excludes compilation. Compare within
this run only.

Six shuffled pilot rounds won 36/36 against #348. Twelve fresh rounds,
each permutation paired with its reverse, won 70/72. Paired median
elapsed times fell 6.82% / 30.19% on numbers, 17.26% / 29.88% on
mixed and 28.47% / 38.40% on padded (changing / staged). The two
losses were on changing numbers and mixed. Each C and Rust control
had lower medians in every cell. The candidate won only one of 72
against each control. The remaining loop still materializes a multiplier,
copies the accumulator and checks fuel and bounds on each active step.
Only this kernel and these synthetic distributions were measured.

Prior denotes frozen #348. Runelle denotes compileImmediate.
Confirmation medians [min,max] in ns per call except startup in ms.

| Input | Implementation | Changing | Staged | Envelope | Snapshot | Startup |
|---|---|---|---|---|---|---|
| numbers | CTable | 34.934 [32.818, 49.835] | 7.108 [6.301, 8.681] | 24.643 [23.676, 26.725] | 19.514 [18.987, 21.804] | 1.867 [1.756, 2.363] |
| numbers | Rust | 34.037 [31.513, 37.706] | 7.093 [6.574, 9.274] | 24.505 [23.771, 26.893] | 20.182 [19.039, 21.646] | 2.182 [1.935, 2.624] |
| numbers | RustTable | 36.816 [35.038, 42.740] | 11.121 [10.031, 12.843] | 24.474 [23.514, 27.080] | 20.154 [18.806, 23.517] | 2.301 [1.970, 3.136] |
| numbers | C | 33.267 [29.497, 40.397] | 5.400 [4.884, 6.914] | 24.896 [23.031, 40.425] | 20.862 [19.149, 26.969] | 2.016 [1.774, 2.400] |
| numbers | Runelle | 43.751 [40.908, 51.039] | 15.306 [13.976, 17.844] | 24.531 [23.760, 28.031] | 20.284 [19.544, 22.074] | 2.059 [1.796, 3.218] |
| numbers | Prior | 47.295 [45.520, 52.073] | 22.207 [20.486, 24.044] | 25.231 [22.909, 26.832] | 20.524 [19.293, 22.412] | 2.032 [1.774, 2.332] |
| mixed | CTable | 40.291 [38.131, 43.764] | 9.925 [8.583, 11.469] | 25.792 [23.706, 27.409] | 40.130 [38.482, 43.421] | 1.885 [1.713, 2.336] |
| mixed | Rust | 37.006 [35.214, 48.969] | 12.612 [11.748, 16.532] | 25.802 [23.880, 27.086] | 41.394 [38.281, 54.212] | 2.193 [1.945, 2.732] |
| mixed | RustTable | 41.724 [39.099, 48.289] | 15.960 [15.137, 23.742] | 26.568 [23.265, 34.479] | 41.266 [38.624, 51.649] | 2.126 [1.940, 2.817] |
| mixed | C | 35.069 [32.791, 66.855] | 7.421 [7.144, 17.518] | 25.080 [23.219, 28.082] | 41.622 [38.275, 52.607] | 1.964 [1.759, 2.916] |
| mixed | Runelle | 50.282 [47.330, 61.670] | 24.995 [22.324, 26.351] | 24.485 [23.138, 37.249] | 39.562 [37.905, 46.703] | 2.003 [1.744, 2.365] |
| mixed | Prior | 59.724 [56.550, 73.590] | 34.388 [33.163, 37.729] | 25.303 [23.396, 28.903] | 41.024 [38.195, 43.701] | 2.009 [1.717, 3.230] |
| padded | CTable | 64.262 [61.448, 67.852] | 25.646 [24.016, 31.162] | 24.635 [23.099, 27.288] | 31.007 [29.022, 33.452] | 1.942 [1.715, 2.482] |
| padded | Rust | 58.735 [54.188, 106.428] | 26.032 [23.883, 28.167] | 24.113 [23.206, 28.363] | 31.460 [29.239, 41.282] | 2.173 [1.988, 2.886] |
| padded | RustTable | 64.211 [62.984, 70.041] | 42.535 [39.296, 44.844] | 24.272 [23.343, 27.366] | 30.931 [28.643, 32.701] | 2.156 [1.917, 4.236] |
| padded | C | 51.964 [49.162, 57.334] | 18.631 [17.659, 20.146] | 24.682 [23.273, 29.247] | 30.415 [28.718, 33.782] | 1.897 [1.738, 2.756] |
| padded | Runelle | 82.357 [80.103, 96.139] | 54.034 [51.729, 59.881] | 24.106 [22.854, 25.825] | 30.827 [29.096, 34.199] | 1.916 [1.765, 2.547] |
| padded | Prior | 115.405 [112.092, 122.113] | 88.754 [84.083, 107.367] | 25.365 [23.511, 27.131] | 30.745 [28.783, 33.192] | 1.900 [1.770, 2.506] |

Paired median ratios and candidate wins

```text
numbers CTable changing_ns paired median candidate/peer 1.2653, candidate wins 1/12
numbers CTable staged_ns paired median candidate/peer 2.1526, candidate wins 0/12
numbers Rust changing_ns paired median candidate/peer 1.2972, candidate wins 0/12
numbers Rust staged_ns paired median candidate/peer 2.1016, candidate wins 0/12
numbers RustTable changing_ns paired median candidate/peer 1.1797, candidate wins 0/12
numbers RustTable staged_ns paired median candidate/peer 1.3125, candidate wins 0/12
numbers C changing_ns paired median candidate/peer 1.3136, candidate wins 0/12
numbers C staged_ns paired median candidate/peer 2.7641, candidate wins 0/12
numbers Prior changing_ns paired median candidate/peer 0.9318, candidate wins 11/12
numbers Prior staged_ns paired median candidate/peer 0.6981, candidate wins 12/12
mixed CTable changing_ns paired median candidate/peer 1.2596, candidate wins 0/12
mixed CTable staged_ns paired median candidate/peer 2.4951, candidate wins 0/12
mixed Rust changing_ns paired median candidate/peer 1.3466, candidate wins 0/12
mixed Rust staged_ns paired median candidate/peer 1.9193, candidate wins 0/12
mixed RustTable changing_ns paired median candidate/peer 1.2041, candidate wins 0/12
mixed RustTable staged_ns paired median candidate/peer 1.5579, candidate wins 1/12
mixed C changing_ns paired median candidate/peer 1.4041, candidate wins 1/12
mixed C staged_ns paired median candidate/peer 3.0980, candidate wins 0/12
mixed Prior changing_ns paired median candidate/peer 0.8274, candidate wins 11/12
mixed Prior staged_ns paired median candidate/peer 0.7012, candidate wins 12/12
padded CTable changing_ns paired median candidate/peer 1.3094, candidate wins 0/12
padded CTable staged_ns paired median candidate/peer 2.1091, candidate wins 0/12
padded Rust changing_ns paired median candidate/peer 1.4369, candidate wins 1/12
padded Rust staged_ns paired median candidate/peer 2.0307, candidate wins 0/12
padded RustTable changing_ns paired median candidate/peer 1.2858, candidate wins 0/12
padded RustTable staged_ns paired median candidate/peer 1.3113, candidate wins 0/12
padded C changing_ns paired median candidate/peer 1.6182, candidate wins 0/12
padded C staged_ns paired median candidate/peer 2.9267, candidate wins 0/12
padded Prior changing_ns paired median candidate/peer 0.7153, candidate wins 12/12
padded Prior staged_ns paired median candidate/peer 0.6160, candidate wins 12/12
```
