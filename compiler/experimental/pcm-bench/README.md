# PCM16 native microbenchmark

This measures one synthetic #83 Mana-derived scalar consumer, not an audio
pipeline. The source is blob 0e51c6b3570ad308e777dac89cfca8fc3fd81d1c.
Runelle uses compileExpression at c687be2062dd1e43bea88a348f0ab36321becd4b.
The pinned compiler supplies only the source identity check. All test data
are synthetic. No file decoding, capture, device I/O or application latency
is measured.

From a trusted checkout root on Linux x64 with the tools below on PATH:

    node --test compiler/experimental/bytes-*.test.js
    node compiler/experimental/linux-x64.test.js
    node compiler/experimental/pcm-bench/run.js
    node compiler/experimental/pcm-bench/run.js --confirm

Run the confirmation only if the initial six rounds show a meaningful
difference. Here Runelle took longer in every initial round than either
competitor. No observations were dropped. The 12 further rounds corroborate
that ordering. CSVs include position, calls, elapsed ns and batch checksum.

| Mode | Quick median ns | Confirmation median ns | Confirmation min–max ns | Million calls/s at median |
| --- | ---: | ---: | ---: | ---: |
| Reusable Runelle | 625.55 | 568.66 | 438.16–657.30 | 1.76 |
| Checked C | 60.89 | 67.37 | 47.16–229.83 | 14.84 |
| Checked Rust | 94.64 | 88.94 | 76.22–128.95 | 11.24 |
| Copy and validate alone | 106.15 | 127.74 | 98.07–326.91 | 7.83 |

Each row uses elapsed_ns / calls within a round, then the median across
rounds. Median paired Runelle time ratios were 8.03× C and 6.88× Rust in
confirmation. Cloud noise is visible. These results describe these builds
and this input distribution only. They do not isolate a single bottleneck.

## Setup and scope

One managed cloud Linux 6.18.64 x86-64 instance, AMD EPYC 9V74, CPU 0
affinity, cgroup quota 400000/100000, Debian 13, Node 24.22.3, GCC 14.2.0
-O3, Debian rustc 1.85.1 opt-level 3 with overflow checks and panic abort,
GNU binutils 2.44. No LTO. Rust was unpacked locally from Debian packages.
Each run builds a single binary. The test compares the complete generated
Runelle ELF against independently assembled AST code and checks the linked
symbol bytes. For C and Rust the checked-in source is trusted. Their
relocation-free function sections must match their linked symbols exactly.

Before timing, the full regression run passed 14 Bytes tests and 35 scalar
cases including separate fault-order and exhaustion coverage. The benchmark
checks all 576 valid outputs, visits and reads against the interpreter, IR
and signed oracle, plus one missing input and 14 malformed frames through
the shared host. Missing and malformed frames never reach the kernels.
Valid PCM cannot exceed 4372 visits or trigger a language fault. C and Rust
use signed 16-bit samples, checked counter additions and PCM-specific
per-step costs, including skipped steps. Runelle executes per-node fuel and
language checks. The observable contract is equal, the work differs.

The 576 frames include all 257 lengths with zero data, 315 signed sample
placements, two all-ones and two early/late loud cases. Each batch visits
this set in a fixed permutation. Inputs stay hot. Each mode warms for 16
batches. CLOCK_MONOTONIC_RAW measures rotating interleaved rounds of 64
batches for Runelle and 512 for the other modes to keep durations comparable.
Call-only timings include the loop, indirect call and checksum on prevalidated
owned frames. The fourth mode independently copies a 264-byte frame and
checks version, length and padding, consuming the returned length and one
byte. It excludes kernel calls and frame production. No subtraction or
synthetic end-to-end sum is used.
