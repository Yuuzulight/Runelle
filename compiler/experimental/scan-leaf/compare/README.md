# Checked scanner comparison

The frozen leaf fa5cb51146d5d8c6eba018a9a11a447701321467 is the first
commit above #288. The comparison adds no compiler or application changes.
The [actual source](../../../../scan.runelle) and its 2180-byte generated
text are unchanged. The [original proof](../README.md) describes the
narrow private ABI. This timed follow-up uses the same object hash and
verifier. The default CLI remains interpreted.

## Qualification

Run check.js without arguments first. It runs the original suite (849
valid-length Runelle cases including 80 holdouts plus 34 invalid-length
rows). It then links three separate executables with the same driver and
probes. The generated Runelle bytes must match the pinned hash and GNU
assembler reference before linking, and the verified symbol must still
match after linking. The trusted C and Rust controls are built from these
sources. Their linked disassemblies also go to stderr.

Each executable checks the original 769 scanner cases and 768 timing
inputs against the interpreter and profiler, including exact fuel. Five
oversized lengths are checked with each set (257, 258, 65535, 2^31,
2^32-1), returning 2147483651 with zero visits. Each executable rejects
truncated frames. Check both ordinary and probed ABI calls, and compare
three consecutive calls on one staged copy to the individual result.
The probe checks nonvolatile registers, stack restoration and immutability.
The original 80 other-program cases are outside the scanner controls.

Both controls implement the complete loop, including six charged visits
per iteration after the first failed digit. There is no early exit or
closed-form replacement for the tail. Only a matching width and index
read an octet. Iteration and width are bounded by the validated length
of at most 256. Width grows by at most one per iteration. The initial
cost is 8, a growing step costs 24 and the final digit arm costs 14.
A failure costs at most 18, saving at least six visits even if the final
arm costs 18. Thus the maximum is 6166. Bounds, Int32 overflow and fuel
exhaustion cannot occur on valid scanner inputs. The controls exploit
these facts by accumulating exact path costs. Runelle checks each visit
and each byte access dynamically. These controls measure the gap to
hand-written equivalent code with the same observable result and fuel.

## Timing

Host Linux 6.18.64 x86-64 VM, Intel Xeon Platinum 8573C, taskset CPU 2.
Node 24.22.3, GCC 14.2.0 -O3 -std=c11 -Wall -Wextra -Werror, rustc 1.85.0
--crate-type=staticlib -O -C overflow-checks=yes -C panic=abort, GNU as
2.44 --64, system cc link, no LTO. Run from this directory.

    taskset -c 2 node check.js
    taskset -c 2 node check.js pilot > /tmp/scan-pilot.csv
    taskset -c 2 node check.js confirm > /tmp/scan-confirm.csv
    python3 stats.py pilot.csv
    python3 stats.py confirm.csv

[Six pilot rounds](pilot.csv) and [twelve confirmation rounds](confirm.csv)
use different randomization seeds. Every six rounds shuffle all six orders
of the three executables. There are no discarded samples. Each executable
reads the same 256 records at runtime. Mixed permutes 256 lengths from
0..256 with varied leading digit widths. Digits and early use lengths
192..256 with all digits or 0..4 leading digits respectively. The first
non-digit is sampled from 0, 47, 58 and 255. Remaining bytes vary. This
is synthetic hot data for a real source program, with no application trace.

After an untimed batch, each timed process warms all 256 records once.
CLOCK_MONOTONIC_RAW measures 65536 calls per phase. The checksum consumes
both signed result and fuel, and is independently recomputed in JS.
Scanner calls remain out of line across translation units. Assembly
explicitly invokes every staged repetition. The four phases run in fixed
order for all executables. They are independent measurements, not additive.

* Changing is the primary result. Each of 256 passes invokes all records
  in order including the ordinary by-value ABI copy and checksum.
* Staged approximates hot scan-only cost. A private assembly caller stages
  one outgoing argument for 256 consecutive invocations before changing
  record. It includes call/return, checksum, amortized staging and a final
  immutability check. This improves prediction and locality, so subtracting
  staged from changing would not isolate the ABI.
* ABI measures a separate out-of-line function reading length and the first
  stored octet with identical by-value transport and digest.
* Snapshot measures bounded C copy, zero-fill and validation from runtime
  octets, plus digest. JS view validation, process transport and file I/O
  are excluded. The two setup columns measure common harness operations.
* Startup measures spawn through ready output and exit in a separate
  process with warm filesystem caches. No compiler or scanner work.

## Confirmation medians [minimum, maximum]

| Distribution | Implementation | Changing ns | Staged ns | ABI ns | Snapshot ns | Startup ms |
|---|---|---:|---:|---:|---:|---:|
| mixed | Runelle | 712.941 [693.809, 848.481] | 667.460 [640.919, 704.976] | 26.754 [23.187, 34.632] | 32.931 [30.579, 40.081] | 1.837 [1.519, 3.374] |
| mixed | C | 104.137 [95.187, 173.636] | 66.414 [62.902, 92.301] | 26.846 [24.285, 32.348] | 34.511 [31.622, 38.130] | 1.786 [1.582, 3.915] |
| mixed | Rust | 124.482 [113.667, 144.942] | 94.192 [89.963, 106.866] | 27.119 [23.890, 34.449] | 34.896 [31.456, 57.682] | 2.034 [1.788, 2.228] |
| digits | Runelle | 1791.100 [1771.496, 2459.280] | 1788.185 [1755.772, 2018.864] | 25.404 [23.108, 50.600] | 37.041 [32.837, 44.590] | 1.813 [1.594, 2.287] |
| digits | C | 186.685 [173.990, 202.626] | 165.577 [154.840, 197.193] | 25.153 [22.985, 49.698] | 37.019 [31.908, 66.761] | 1.950 [1.606, 2.554] |
| digits | Rust | 261.909 [245.199, 474.248] | 226.441 [213.641, 362.324] | 29.657 [23.452, 32.197] | 36.965 [33.673, 58.283] | 2.075 [1.834, 2.699] |
| early | Runelle | 624.510 [588.115, 677.522] | 581.655 [538.387, 596.564] | 25.110 [23.547, 32.516] | 36.703 [32.296, 40.348] | 1.930 [1.546, 2.482] |
| early | C | 128.537 [121.337, 156.170] | 92.826 [84.096, 100.023] | 25.644 [23.587, 43.143] | 36.731 [32.592, 77.181] | 1.955 [1.778, 2.854] |
| early | Rust | 157.523 [147.875, 166.668] | 125.699 [115.875, 136.290] | 24.657 [23.824, 28.160] | 34.872 [32.903, 61.131] | 1.976 [1.695, 4.185] |

Both controls won every changing and staged round against Runelle in
the pilot, which justified confirmation. Each then won 12/12 on each
distribution in both phases. Median paired changing-call Runelle/C ratios
were 6.906, 9.755 and 4.750, and Runelle/Rust ratios were 5.811, 6.833
and 3.981 for mixed, digits and early. Startup overlaps. No claim about
other hosts, general Bytes support or application performance.

The disassembly shows a check, conditional jump and increment per charged
node in Runelle. An accepted digit alone executes 24 such sequences.
Across all paths the static repeat body includes 27 charge sites and 26
each of local loads and stores. C and Rust both keep width and index in
registers and add 24 once on the digit path. Rust also checks carry.
The gap persists on staged calls. These are candidates for future generic
path-cost analysis and local value forwarding. No hardware counters or
isolated attribution of the gap to any one instruction.
