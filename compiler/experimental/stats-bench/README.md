# Statistics benchmark on Linux x64

The complete unchanged examples/statistics/digits.runelle at #183
(0d304e9e9bf838bd79e940ebb80715051eded983) ran on one cloud VM.
This measures repeated execution of a bounded program. The C and Rust
controls are hand-written implementations of this specific source.
No compiler optimization or deployment is included.

## Results

Median nanoseconds per input in 12 confirmation rounds. Each row covers
12 inputs. Times include formatting in all modes.

| Group | Boundary | Runelle native | C | Rust | Runelle interpreter |
| --- | --- | ---: | ---: | ---: | ---: |
| Small | Prepared call | 548 | 154 | 144 | 30,352 |
| Small | Full | 816 | 348 | 344 | 48,951 |
| Middle | Prepared call | 2,663 | 261 | 253 | 144,683 |
| Middle | Full | 2,678 | 500 | 450 | 143,872 |
| Large | Prepared call | 10,467 | 762 | 761 | 551,282 |
| Large | Full | 10,185 | 785 | 836 | 607,731 |

Median within-round full-call ratios follow. Ratios are computed before
taking medians, so they can differ from ratios of the table cells.

| Group | Interpreter / native | Native / C | Native / Rust |
| --- | ---: | ---: | ---: |
| Small | 62.3 | 2.35 | 2.43 |
| Middle | 52.1 | 5.64 | 5.92 |
| Large | 56.9 | 13.67 | 12.55 |

Native beat the interpreter on all 36 full-call pairs. C won 35 of 36
and Rust won 36 of 36 against native. Seven quick rounds showed the same
direction in each group, motivating confirmation. This is one shared
host, with outliers. The large prepared and full medians overlap enough
that subtracting them would even give negative overhead.

Seven separate diagnostic rounds timed the same host helpers in isolation.
Frame preparation and validation cost 129, 108 and 50 ns per input from
small to large. Checking more zero padding costs more on shorter inputs.
Copying preverified results into the capture buffer, validating, copying
and consuming them cost 40, 45 and 37 ns. These are independent costs,
not additive estimates of a paired difference.

The large gap is already visible on prepared calls. The qualified
8,846-byte Runelle text contains 2,025 static instructions in GNU
objdump 2.44, including 61 call sites, 255 movdqa instructions referencing
RSP and 97 comparisons involving R10D (the visit counter). These static
counts describe the emitted code only. They cannot distinguish the
dynamic costs of visits, callback dispatch and immutable value copies.
A useful next measurement would isolate those costs with a separate
instrumented build before changing lowering. More frame tuning alone
would leave most of the large-input difference.

## Match and scope

The runtime corpus uses lengths 0, 1, 15, 16 in the small group, 17, 35,
63, 64 in the middle and 127, 128, 255, 256 in the large group.
Each length has repeating text, pseudorandom binary and pseudorandom
ASCII digits, including three empty controls. The fixed seed is 7341.
All implementations see the same order within a group. Native buffers
are supplied to the test driver over stdin after compilation. The
program receives only its checked by-value frame. Source and corpus
digests, tool versions, timings and object hash are in each JSON file.

All controls process 16-byte blocks and the final 0–15 byte tail,
including an empty tail on a block boundary. They read into a bounded
sample buffer, filter ASCII digits, map to values, accumulate checked
counts and sums, and produce the exact printable UTF-8 result in fixed
storage. The private copy budget is charged for each push and retained
filter/map entry. Previous collection versions are dead in this source,
so the controls can use local arrays. The compiler still implements
general persistent values. C uses snprintf and Rust uses write! with
a bounded slice. Runelle uses the original interpolated string.

For a valid input the maximum storage charge is 16 times (136 + 32),
or 2,688 of 4,096 slots. Position and count stay within 256 and sum
within 2,304. Divisors are fixed at 16 and every read is within length.
Consequently the only reachable execution fault is Limit. The controls
group visits over total operations using the exact source schedule.

* Charge 22 visits through the initial Stats seed.
* Charge 16 per full-block setup and 14 for the tail setup.
* Charge 13 per readNext. Filtering costs 12 below ASCII 48 and 14
  otherwise because inRange selects its second comparison.
* Charge four per mapped digit, ten per combine setup, and three per
  folded digit. Charge ten more for report and the formatting arguments.
* For an exhausted visit charge, report Limit with spent equal to fuel.
  Charge the complete formatted byte length atomically. If that fails,
  report the pre-format spent count. Failure returns 64 zero bytes.

This equivalence is specific to validated inputs for the pinned source.
The controls do not implement arbitrary Runelle faults, persistent aliases
or a general interpreter. Invalid frames are rejected at the host boundary.
The C and Rust assertions cover violations of internal proven bounds.
Actual interpreter faults are compared by code. Its public result omits
spent visits, so the checked IR supplies the spent count for native checks.
At reduced budgets the interpreter runs an exact visit-padding prefix.
The public full-budget interpreter runs the untouched source.

Before timing each campaign, 36 inputs times 16 budgets yielded 576
interpreter/model comparisons including 468 Limit outcomes. All 1,728
native records matched in each campaign, including the complete 80-byte
encoding, fault padding and spent visits. The driver checks the generated
object against independent source assembly and the entire ELF layout,
checks linked symbol bytes and rejects a mutated linked image. All three
native paths use the same ABI probe with saved-register checks, stack
sentinels and an input copy checked on return. The 135 regression tests
passed without skips, including 84,532 previous native records. All 35
separate direct scalar executions matched.

## Timing boundaries and reproduction

The prepared native call includes by-value dispatch, the integrity probe,
the entire program, return capture and a small checksum. C and Rust write
the same fixed test capture directly. Runelle returns four registers
captured by the probe. Full mode adds bounded snapshot preparation,
frame validation, owned output copy, printable ASCII and padding checks,
and consumption of all output bytes. No disk, process startup, input
transport or printing is inside the timed loop.

The Node baseline uses the original evaluate on a parsed root. Prepared
mode uses an existing snapshot and observes result length and first
character. Full mode adds the interpreter's snapshotInput, bounded UTF-8
encoding, validation and checksum. Its native JavaScript string interface
has no private frame header or ABI probe. This is a comparison of warm
program execution through each implementation's interface.

Runelle lowering and verified object emission took 78 and 65 ms in the
confirmation invocation. The C object took 113 ms, Rust static library
787 ms, common host object 127 ms, combined link 298 ms, empty binary
spawn 5.3 ms and interpreter parse 1.2 ms. These are single observations
of different build products. They exclude separate reference assembly
and verification steps and cannot establish comparative compiler speed.

Run on an idle Linux x64 host with Node, GNU binutils, GCC, Rust and Python
3. This run used logical CPU 2 of a virtual AMD EPYC 9V74, Node v24.22.3,
GCC 14.2.0, rustc 1.85.1 and binutils 2.44. The host and C use -O3.
Rust uses opt-level=3, overflow-checks=yes and panic=abort. No LTO.
From compiler/experimental/stats-bench, choose an allowed CPU. Set RUSTC
if rustc is outside PATH. The timing commands write CSV and JSON in
the current directory. Use a scratch directory to retain this evidence.

    driver=$PWD
    cd "$(mktemp -d)"
    taskset -c 2 node "$driver/run.js" --check
    taskset -c 2 node "$driver/run.js"
    taskset -c 2 node "$driver/run.js" --confirm
    python3 "$driver/summarize.py" quick.csv confirm.csv

Group and mode order and the four implementations are shuffled per round.
Native processes warm up on 12 group passes before CLOCK_MONOTONIC_RAW
timing. Node warms up each group and mode before using hrtime.bigint.
Pass counts differ by implementation to bound runtime. Each timed pass
uses the same twelve inputs, with actual call counts in the CSV.
Boundary diagnostics run separately after confirmation. All results
apply to this fixed corpus and test host.
