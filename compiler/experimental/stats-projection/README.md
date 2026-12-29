# Parameter field loads in the statistics program

**Decision: retain #185.** The trial reduced instruction counts, but the
middle and large full-call measurements did not show a consistent gain.
This draft contains diagnostics and evidence only. The tested candidate
was removed from the active compiler and benchmark driver. No further
tuning or confirmation campaign followed.

## Measurements that motivated the trial

The pinned base is 4305c92c58974ae504245b48b45c0915206ded61.
We retraced the #185 opt-in constructor path with Valgrind 3.24.0
Lackey, counting argument loads independently of other stack transfers.
Only instructions executed inside the validated execute symbol count.
An independently assembled source traversal provides function boundaries.
The empty program path took 619 instructions. On both long inputs
readNext alone executed 36,864 instructions. Each of its 256 calls
read the same 96-byte argument three times for two positions and one
collection. The trace contained 4,608 aligned vector loads from the
argument area, 2,560 vector register copies and 512 shuffles in that
routine. Those loads transfer 73,728 bytes at instruction level.
This measures architectural operands, not DRAM traffic or cycles.

The sole trial changed a field access whose child was a parameter.
It preserved the field visit, charged the parameter visit at its
original point and loaded the checked field directly from the immutable
argument above the frame pointer. The static signature, owner, field
type, relative offset and width had to agree with the verified slot.
A 32-bit MOVD zeroed the unused scalar lanes. Five aligned loads
copied a collection into fresh return registers. All other expressions
kept the old evaluation path. There was no change to source syntax,
visit accounting, first fault, bounds, storage charges or callback order.

| Per-execution metric | Binary #185 | Binary trial | Digits #185 | Digits trial |
| --- | ---: | ---: | ---: | ---: |
| Total instructions | 76,901 | 70,363 | 100,918 | 93,642 |
| readNext argument bytes | 73,728 | 22,528 | 73,728 | 22,528 |
| Routine entries | 1,100 | 1,100 | 1,592 | 1,592 |
| Jumps | 12,373 | 12,373 | 15,839 | 15,839 |
| Visit checks | 7,358 | 7,358 | 9,176 | 9,176 |
| Stack vector stores | 6,625 | 6,625 | 8,395 | 8,395 |
| Payload reads | 256 | 256 | 256 | 256 |
| Push lane tests | 2,176 | 2,176 | 2,176 | 2,176 |

Binary uses bytes 0 through 255. Digits uses 256 ASCII nines.
Both traces retained the exact output including spent visits. The
original and trial text sizes were 8,635 and 8,423 bytes respectively.
The dynamic instruction reduction alone did not establish a speedup.

## Same-host trial

The [#184 protocol](../stats-bench/README.md) supplied the unchanged
statistics program, mixed text, binary and digit fixtures, checked C
and Rust controls, and original interpreter oracle. Hashes in
project-quick.json pin the actual baseline object to #185 and the
corpus and source to earlier qualification. The only use of prior
benchmark files is identity verification. No previous timings enter
these results. All arms ran on CPU 2 of the same AMD EPYC 9V74 VM,
Node 24.22.3, GCC 14.2.0, Rust 1.85.1 and binutils 2.44.

Seven shuffled rounds covered both boundaries with equal repetitions
for the two Runelle arms. Prepared calls include the common by-value ABI
probe, input integrity checks, program and return capture. Full calls
add frame preparation, validation, output copy and consumption. Compilation,
linking and process startup are outside the timer. The table reports
median ns per input. A positive paired reduction favors the candidate.
The last two columns use within-round percentage changes across all pairs.

| Group | Mode | #185 | Trial | C | Rust | Median paired reduction | Faster pairs |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Small | Prepared | 465 | 437 | 160 | 156 | 5.8% | 6/7 |
| Small | Full | 797 | 679 | 351 | 332 | 8.7% | 4/7 |
| Middle | Prepared | 2,592 | 2,401 | 278 | 304 | 4.7% | 5/7 |
| Middle | Full | 2,057 | 2,478 | 476 | 410 | −0.6% | 3/7 |
| Large | Prepared | 9,265 | 8,445 | 741 | 776 | 17.0% | 4/7 |
| Large | Full | 9,547 | 7,967 | 835 | 887 | −4.9% | 3/7 |

The large full-call medians look favorable in isolation, but the trial
lost four of seven same-round pairs. Paired changes ranged from a 26%
regression to a 38% improvement. Small prepared calls were the strongest
signal by win count. Across all full calls the trial won only 10/21.
The large-input objective did not justify a longer confirmation run.
These results do not establish a reliable regression either.

## Architectural limit

Even after the trial, the digit path executed 1,592 routine entries.
The digit, isDigit and inRange chain alone accounts for 768 entries.
readNext and collect together still executed 48,738 instructions.
Every iteration materializes the previous state as a by-value call
argument. Builders keep distinct immutable receivers, and pushes walk
a chain of lane comparisons. Each visited node emits a guard and counter
increment. Formatting accounted for only 241 instructions on nines.
These categories overlap. The trace cannot assign exact cycles to them.

The larger missing capability is a verified representation of live
values across static callback boundaries. It would need to track which
parts of an old aggregate remain observable and where the next value
can be built, with explicit call clobbers, visit and fault order.
The existing slot model repeatedly reconstructs complete call arguments.
A narrower field load leaves that machinery intact. The hand-written
controls can rely on source-specific liveness and totality proofs.
No change to these semantics or a second candidate was attempted.

## Verification and reproduction

Independent AST assembly, whole ELF and linked symbol checks preceded
the trial's native calls. The paired harness matched all 1,728 prior
records and 576 additional trial records over 36 fixtures and 16 budgets.
The interpreter supplied the reference for 576 model comparisons.
The full trial suite passed 137 tests with zero skips, including all 136
prior tests. There were 87,980 earlier native matches and 4,365 added
matches, totaling 92,345, plus 35 separate scalar cases. Extra controls
covered distinct nominal forms, adjacent mixed-width arguments, malformed
slots, overflow, competing Bounds and Division faults, old-state reuse
and an expression fallback. The unchanged statistics source returned
`bytes=35 digits=23 digitSum=93` at 1,244 visits.

After removing the trial, the #185 benchmark check passed again.
The default trace reproduced the original #185 CSV byte for byte.
To audit the archived results and reproduce the extended baseline trace,
start in compiler/experimental/stats-projection with the #185 tools
and Valgrind Lackey. VALGRIND and RUSTC may point to local executables.

    python3 audit.py
    here=$PWD
    cd "$(mktemp -d)"
    node "$here/../stats-cost/trace.js" --direct --loads
    cmp direct-loads-trace.csv "$here/direct-loads-trace.csv"
    taskset -c 2 node "$here/../stats-bench/run.js" --direct --check

The removed trial's CSV and object digest are archived here. Its code
is available separately as projection-trial.patch against exact #185,
SHA-256 9d0b5247b017f0aaa9a5e4e408db4a0bbc3bce495cb2dbc8fe47fe8da93e40a3.
Only in a disposable #185 checkout with that patch applied, the test
commands were node stats-cost/trace.js --project and
taskset -c 2 node stats-bench/run.js --project from compiler/experimental.
