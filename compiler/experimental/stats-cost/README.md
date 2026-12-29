# Statistics constructor experiment

Base #184, e10473141166cf4264a28dd449893e241ebf9e92. The source,
compiler inputs and runtime corpus are unchanged. The paired driver checks
the original ELF hash from #184 before benchmarking. See
[the original protocol](../stats-bench/README.md) for the input groups,
source-dependent fuel proof, host helpers and C and Rust controls.

## Where instructions execute

Valgrind 3.24.0 Lackey traced a separate statically linked, validated
Linux x64 executable on three inputs. The diagnostic uses unmodified
generated machine code. The script correlates executed instruction
addresses in execute with matching GNU object disassembly and function
labels from the independent reference. It checks each output both
directly and under tracing. It also checks the number of visit guards
against model spent minus encoded text length and the number of payload
loads against input length. Counts describe instructions, not CPU cycles.
Trace overhead never enters the timing trials.

| Input | Instructions | Routine entries | Jumps | Visit checks | Stack vector transfers | Byte reads | Format instructions |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Empty | 635 | 8 | 81 | 56 | 122 | 0 | 150 |
| Bytes 0 through 255 | 82,549 | 1,100 | 12,373 | 7,358 | 19,358 | 256 | 202 |
| 256 ASCII nines | 106,566 | 1,592 | 15,839 | 9,176 | 21,962 | 256 | 241 |

The 256-byte cases enter block 16 times, readNext and digit 256 times
each, and isDigit and inRange another 256 times each. Map and fold each
invoke their callback 10 times on binary and 256 times on nines.
Formatting is significant on empty input. For both long inputs readNext
alone executes 42,240 instructions, including 3,328 visit checks, 2,176
push lane comparisons and 12,544 aligned vector stack transfers.
The transfer count includes parameter loads and spills in addition to
constructor copies. These categories overlap. No individual cycle cost
can be inferred from this breakdown.

## One candidate

The checked constructor already receives an owned last child in registers.
Forwarding that child into an aligned result removes a zero-filled temporary
and a second copy. The direct path only accepts the verified ModuleText1
layout. It uses field types and widths without consulting program names.
The baseline compileText path remains available.

* For one scalar field the low word has exactly the field value. A MOVD
  round trip clears all padding. There is no live temporary.
* For the scalar and collection pair, visit the head first, canonicalize
  it, then spill one aligned block. Visit the collection with the head
  protected against calls. Move the five returned blocks one register
  higher from high to low and reload the head. The collection value,
  including zero padding, survives intact. No child or argument is
  written through. The previous state is still passed by value.
* Two scalar fields share one block. They keep the previous lowering.
  Every original node visit and conditional edge is retained. A fault
  before the last child returns takes the existing failure exit and
  clears the output. No intermediate record escapes.

The scalar constructor peak equals its child peak. For a collection
carrier the peak is max(head peak, 16 + tail peak). An independent AST
walk checks the declared fields and computes live blocks. Stack changes
during emission must agree. The readNext peak falls from 208 to 112 bytes
and the root from 656 to 624 below its frame. Text shrinks from 8,846
to 8,635 bytes. On both long traces 5,648 instructions disappear,
including 4,607 stack vector transfers. The counts for calls, jumps, fuel
checks, payload loads and push comparisons are identical. The empty case
saves 16 instructions and 15 stack transfers.

## Reproduce

Run from compiler/experimental/stats-cost with the #184 prerequisites,
static libc development files and Valgrind Lackey. VALGRIND and RUSTC
can select local installations. The trace command writes CSV to its
working directory. Choose an allowed CPU for the timed commands.

    here=$PWD
    cd "$(mktemp -d)"
    node "$here/trace.js"
    node "$here/trace.js" --direct
    taskset -c 2 node "$here/../stats-bench/run.js" --direct --check
    taskset -c 2 node "$here/../stats-bench/run.js" --direct
    taskset -c 2 node "$here/../stats-bench/run.js" --direct --confirm
    python3 "$here/report.py" direct-quick.csv direct-confirm.csv

The two native images are independently assembled, validated and linked
with the same probe, C and Rust objects and host. The paired mode puts
the candidate in the fourth slot previously used for the interpreter.
Before timing it checks the entire second image's output against the
baseline campaign, including the checked controls. Each campaign covers
576 interpreter/model comparisons, 1,728 baseline and control records
and 576 candidate records. Inputs, 16 fuel cuts per input, order and
output handling match across arms. Both Runelle images use the same
number of calls. Each C and Rust arm repeats the same group more times
to keep intervals measurable. Confirmation triples the repetitions per
arm because the seven quick rounds had substantial outliers. No samples
were removed. CSV and JSON files under stats-bench with the direct-
prefix hold the measurements, tool versions and hashes. The two traces
in this directory give per-routine counts.

## Paired timing evidence

Both campaigns ran on CPU 2 of one AMD EPYC 9V74 Linux x64 VM with Node
24.22.3, GCC 14.2.0, Rust 1.85.1 and GNU binutils 2.44. The original
source digest, object hash and runtime corpus hash match #184. Prepared
calls include the common ABI probe, integrity checks, formatting and
return capture. Full calls also prepare and validate the frame, then
copy, validate and consume the output. Startup and build time are
excluded. No timings from earlier drafts enter this comparison.

Quick middle-group pairs favored forwarding in 7/7 prepared and 6/7 full
rounds. Large pairs were mixed at 4/7 and 5/7. The middle result justified
confirmation. The table shows median nanoseconds per input from twelve
confirmation rounds. The reduction is the median of the within-round
percentage decreases, not a percentage calculated from column medians.

| Group | Mode | #184 | Forwarded | C | Rust | Paired reduction | Faster rounds |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Small | Prepared | 555 | 518 | 146 | 176 | 0.5% | 6/12 |
| Small | Full | 737 | 663 | 336 | 321 | 11.1% | 9/12 |
| Middle | Prepared | 2,552 | 2,156 | 259 | 258 | 15.8% | 11/12 |
| Middle | Full | 2,640 | 2,230 | 384 | 414 | 13.7% | 10/12 |
| Large | Prepared | 10,681 | 8,156 | 887 | 750 | 21.1% | 12/12 |
| Large | Full | 10,502 | 8,745 | 828 | 813 | 21.0% | 11/12 |

Retain this as an opt-in experimental candidate for the middle and large
cases. The small prepared result is inconclusive. Large full calls still
take about ten times as long as the hand-written controls, which can
group visits under the source-specific proof in #184. This single-host
comparison has substantial outliers. It does not establish the cost of
any one instruction, overall language performance or production readiness.

## Regression evidence

The full #183 test commands passed 136 tests without skips and all
35 separate direct scalar cases. All 84,532 earlier native matches
remain, plus 3,448 direct-path records for 87,980 total. The added
cases include the original statistics corpus, all final byte charge
thresholds, nominal Boolean forms, a collection-returning call with a
live head, old-state reuse, malformed plans and competing faults.
The ordinary compiler and original experimental entry are unchanged.
