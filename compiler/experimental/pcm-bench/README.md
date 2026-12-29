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

## Matched fuel experiment

    node compiler/experimental/pcm-bench/run.js --fuel
    node compiler/experimental/pcm-bench/run.js --fuel --confirm

The original commands still select the original per-visit emitter for
the C and Rust baseline. The fuel comparison links three independently
checked Runelle objects in one binary. Only their ELF names differ from
the individual builds. The original and specialized control objects before
renaming match the prior builds byte for byte. Each kernel uses exactly
128 passes over the same 576 inputs per round (73728 calls). Snapshot
timing stays separate. Same host, affinity, toolchain, clock and warmup
as above. All preflight comparisons precede timing.

| Mode | Quick median ns | Confirmation median ns | Confirmation min–max ns |
|---|---:|---:|---:|
| Original reusable | 426.42 | 514.25 | 395.69–786.32 |
| Grouped reusable | 246.56 | 274.06 | 193.50–454.77 |
| Pinned specialized | 414.60 | 445.30 | 361.47–631.25 |
| Snapshot alone | 98.58 | 95.98 | 70.15–118.20 |

The candidate won six of six quick rounds and eleven of twelve confirmation
rounds against original reusable lowering. In confirmation the median of
1 minus grouped time divided by original time within each round was 47.25%.
The median paired speed ratio was 1.90. Raw data are in fuel-quick.csv and
fuel-confirm.csv. One noisy confirmation round favored the original.

Disassembly of the original 1618-byte function showed 63 static fuel
checks, each a compare, conditional jump and increment (14 bytes). Its
loop contains consecutive checks. The specialized code retained all 63
checks while eliminating two division sites. Across one corpus pass the
oracle counts 635201 charged nodes (1102.78 per call) and only 1021
divisions (1.77 per call). The grouped function is 1046 bytes with 20
static fuel checks. Both reusable versions have 59 stack references and
two IDIV sites. The matched test isolates the change to fuel accounting,
including the resulting code layout. It cannot separate branch cost from
instruction footprint or prove which remaining bottleneck dominates.
No new C or Rust comparison or application performance claim follows.

## Grouped compiler versus checked kernels

    node compiler/experimental/pcm-bench/run.js --grouped

On the same cloud instance described above, grouped.csv records a fresh
six-round comparison of the grouped compiler (tree f19a5757d8d51dff90645ee8a29bd83490281a9d),
C and Rust in one process. Each mode processed 256 passes of the same
576 frames per round (147456 calls). Native modes use the same indirect
call, counter checksum and prevalidated frames. The separate snapshot mode
measures copy, validation and consumption of the length and first byte.
All kernels matched the preflight corpus. No timing from another run enters
this table.

| Mode | Median ns | Median paired Runelle time / kernel time |
|---|---:|---:|
| Grouped Runelle | 431.24 | 1.00 |
| Checked C | 68.06 | 6.68 |
| Checked Rust | 117.70 | 3.32 |
| Snapshot alone | 182.04 | — |

This is a short noisy comparison of synthetic native calls. C and Rust use
the PCM-specific counter formula. Runelle keeps dynamic checked arithmetic,
bounds, per-path fuel and first-fault semantics. No end-to-end timing follows.

### Rejected outer-loop register candidate

The separate experiment at local 2c554931724da586a0271e9a38810fde1d0a3269
ran with --loop. Its loop-quick.csv records five interleaved rounds in one
binary, including contemporary C and Rust controls. The candidate freed
ten static stack references by keeping the outer count, accumulator and
index in ESI, R10D and R11D. Nested repeats retained stack slots. It passed
independent AST assembly, full generated object and linked symbol checks,
14 Bytes tests and 35 legacy cases. The median paired time was 0.75% higher
than the grouped control. It lost four of five rounds (295.09 vs 291.75 ns
median). No confirmation was warranted. The candidate is excluded here.

The grouped disassembly has no calls, two payload load sites and 59 static
stack references. Both reads separately form twice the loop index with
checked multiplication. Each literal operand spills its left sibling and
reloads it even when the right subtree contains no call or branch. A narrow
next question is whether lowering a literal right operand directly into
an immediate instruction can avoid that spill while retaining the literal
visit and checked overflow edge. There is no evidence yet that this will
improve elapsed time. The measured loop-state change did not establish a
stack bottleneck.
