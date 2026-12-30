# Four private Linux x64 kernels and one bounded build experiment

Based on 46c426f328a7da85fdc64215e48994f6dc09bb1c (#234). All changes
live in this directory. No production CLI, IR, compiler defaults or app edits.

## Workloads and checks

* [Argos calendar](../calendar/README.md) uses the same date/key pairs,
  including month crossings, ignored keys and year boundaries. Only valid
  Gregorian dates in years 1..9999 enter the controls. The output carries
  both the new date and handled flag. 4776 rows, 10..160 visits.
* [Mana frame budget](../frame-budget/README.md) uses the same binary64
  bit pairs, numeric oracle and thresholds. Both C and Rust have tree and
  formula controls. 1595 rows, 8..36 visits.
* [Aether product](../product/README.md) uses its original caller-shaped
  synthetic dimensions and boundary grid. Controls multiply widened unsigned
  dimensions directly. 1129 rows, 8..26 visits. No GPU or model execution.
* Held-out [Argos Media::command](https://github.com/Yuuzulight/Argos/blob/1a8a4fdcfd736e316175eda1edcb5b0214e44971/src/drawers/Drawers.h#L185-L194)
  is called by [Popup.h](https://github.com/Yuuzulight/Argos/blob/1a8a4fdcfd736e316175eda1edcb5b0214e44971/src/drawers/Popup.h#L367).
  Header digest as in the calendar study. Lines 185–194 SHA-256
  d76218a5e92ba4ca9619fe5011a5b0428956fe6561e1fcf302fc455b42bb7eff.
  Copyright (c) 2026 Mashiron Labs. See [license](../calendar/Argos.LICENSE)
  and [notice](../calendar/Argos.NOTICE). Separate numeric adaptations here.
  Keys 37/39 yield 0/2. Keys 13/32 return the focus if in 0..2, otherwise
  1. Everything else returns -1. All signed inputs are defined. A 15×7
  boundary grid includes signed extremes. The timed synthetic sequence
  samples 8 keys and 5 focus values, with repeats. 361 rows, 8..28 visits.
  No OS input, media action or UI execution.

Every workload is total on its tested domain. The interpreter and profiler
check the independent expected value and visit budget. Each Runelle object
has pinned source and object hashes and independent GNU assembly, ELF,
mutation, linked-byte and dirty-register ABI checks. All four kernels
passed 7861 rows per language, with 1595 more per Mana formula control.
The batch gate separately runs 17 held-out rows for the 10000/10001
boundary, lazy arms, overflow, zero divisors, repeat and competing faults.
Neither C nor Rust is charged artificial fuel on paths proven within
budget. Their controls do not implement the separate fault fixtures.

## Same-host diagnostic

Linux 6.18.64 x86-64, Xeon Platinum 8573C VM, CPU 2, Node 24.22.3,
GNU binutils 2.44, GCC 14.2 -O3, rustc 1.85.0 -O overflow checks on
and panic abort. [Raw pilot](pilot.csv) has six randomized rounds with
reversed pairs. Build is a fresh compiler process from source to object
(Rust staticlib), including Runelle's fixed-source harness loading and
source digest. Link uses the same prebuilt C driver and ABI probe with
the system linker. Startup is a separate fresh ready-and-exit process.
Caches may be warm. Calendar build/link/startup values repeat across
shapes in the CSV and count once per round. These are different compiler
packaging pipelines. In particular Rust's archive can pull in runtime
code during linking.

Median build / link / startup in ms, ordered by implementation.

| Kernel | Runelle | GCC | Rust |
|---|---:|---:|---:|
| Calendar | 52.922 / 17.188 / 1.862 | 34.133 / 17.652 / 1.865 | 41.657 / 84.338 / 1.951 |
| Mana tree | 48.637 / 18.312 / 1.635 | 25.045 / 17.201 / 1.655 | 34.897 / 21.790 / 1.718 |
| Mana formula | — | 21.764 / 18.230 / 1.666 | 33.668 / 25.053 / 1.838 |
| Aether | 45.225 / 17.797 / 1.666 | 18.526 / 18.376 / 1.755 | 33.430 / 19.383 / 1.693 |
| Media | 45.288 / 18.094 / 1.814 | 19.590 / 17.856 / 1.648 | 34.971 / 18.929 / 1.755 |

Median ± MAD ns/call. The common driver reads 256 runtime pairs before
the monotonic interval, makes 2048 passes and checks every output plus
the checksum. One unrecorded batch per variant and shape precedes round
zero. The 138 recorded samples include driver overhead and repeated
sequences, with no process launch, compiler or input transfer in the loop.

| Kernel | Runelle | GCC | Rust |
|---|---:|---:|---:|
| Calendar mixed | 11.155 ± .503 | 3.210 ± .145 | 2.922 ± .081 |
| Crossing | 12.685 ± .286 | 3.705 ± .324 | 3.620 ± .198 |
| Mostly ignored | 3.419 ± .113 | 1.826 ± .040 | 1.593 ± .109 |
| Exterior | 14.169 ± .728 | 4.020 ± .053 | 3.965 ± .163 |
| Mana tree | 4.670 ± .130 | 2.859 ± .202 | 2.989 ± .076 |
| Mana formula | — | 2.985 ± .160 | 7.308 ± .623 |
| Aether | 1.453 ± .183 | 1.453 ± .226 | 1.195 ± .055 |
| Media | 2.707 ± .102 | 1.870 ± .035 | 2.334 ± .271 |

Static linked symbol bytes / conditional jumps from objdump.

| Kernel | Runelle | GCC | Rust |
|---|---:|---:|---:|
| Calendar | 4561 / 144 | 407 / 15 | 589 / 25 |
| Mana tree | 496 / 25 | 368 / 16 | 274 / 14 |
| Aether | 21 / 0 | 21 / 0 | 21 / 0 |
| Media | 136 / 8 | 54 / 4 | 52 / 1 |

The calendar leaf still has 380 stack-relative instructions and 15 IDIV
sites. Neither occurs in the other three Runelle paths. The separate
decision emitter duplicates terminal paths (26 returns for Mana and 9
for Media versus 3 each for Rust). There is no shared control-flow graph
with block sharing and live ranges across these emitters. Such a layer
would need explicit checked fault exits, lazy edges and visit proofs.
The product emits seven instructions in all three versions. No single
runtime rewrite is justified by these static counts. No CPU counters,
app-level or universal speed conclusion.

## Build experiment

[compileBatch](batch.js) is a small private API for 1..4 independent
source strings of at most 65536 UTF-8 bytes each. It validates the batch,
calls the existing compiler in order and returns independent objects only
after every unit succeeds. No result cache, daemon, extra capability,
parallelism or generated-code change. The harness tests invalid targets,
sizes, malformed entry witnesses in every position, subsequent recovery,
ordering, and duplicate-buffer independence.

A separate [pilot](build-pilot.csv) and [confirmation](build-confirm.csv)
compare four fresh Node processes with one fresh Node process, using the
same fixed worker, disk sources, source checks and four output files.
Order of units is randomized within each pair and identical for its two
arms. Execution order reverses every second pair. Readback, exact object
checks and cleanup occur outside the timer. Link and runtime are excluded.
The pilot preceded a defensive array-length snapshot in the batch validator.
Confirmation used the final validator. All 144 objects across both studies
matched their pinned standalone counterparts.

| Four-source wall time | Four processes | One process | Median paired ratio | Wins |
|---|---:|---:|---:|---:|
| Six pilot pairs | 204.787 ± 5.038 ms | 61.105 ± .854 ms | 3.338× | 6 |
| Twelve confirmation pairs | 201.346 ± 1.789 ms | 63.969 ± 3.439 ms | 3.179× | 12 |

This isolates the benefit of sharing process and module initialization
for small independent builds. An existing in-process caller can already
loop over compilePairInline. No advantage over such a loop is established.
No claim about parallel builds, other toolchains' batch modes, a single
source, or faster generated code.

## Reproduction

From compiler/experimental/cross in a trusted checkout on Linux x64.
The worker and build helper are internal to the drivers. No arbitrary
path, application source or external executable input is accepted.

    taskset -c 2 node qualify.js 2>/tmp/cross-check.log
    taskset -c 2 node qualify.js pilot >/tmp/cross.csv 2>/tmp/cross-pilot.log
    python3 stats.py /tmp/cross.csv /tmp/cross-pilot.log
    taskset -c 2 node build-study.js pilot >/tmp/build-pilot.csv
    taskset -c 2 node build-study.js confirm >/tmp/build-confirm.csv
    python3 builds.py /tmp/build-pilot.csv /tmp/build-confirm.csv
