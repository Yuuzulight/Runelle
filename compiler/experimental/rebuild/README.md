# Reusing the previous private scalar build

See [the module and configuration gate](MODULES.md) for current strict argument requirements. The timing data below belongs to the original #242 implementation.

Experimental library only, stacked on [the four-source build study](../cross/README.md)
at 8df9f84915069e3b2e774d1c85822f2536eed627. No CLI, backend, application or
typed IR changes. No generated code was linked or executed here.

## When to use it

A trusted tool rebuilding the same small set of independent pairi32
sources can create one function with `createSession('linux-x64')` from
[session.js](session.js) and call that function with a complete ordered
array of 1..16 strings on each revision. Drop the function to release
its state. Use standalone compilation for one-off builds. First builds
and full replacements had measurable overhead.

* Exactly one target and encoder, with no flags, imports or external
  inputs. Keys compare the entire JS string including whitespace.
  A hit reuses only an object from a successful invocation of the same
  compiler in this process. A miss calls compilePairInline. No speculative
  IR sharing, source normalization or disk persistence. Adding modules,
  dynamic compiler settings or new IR invalidates these assumptions.
* Validate batch shape and string sizes first, then compile in order.
  The outer 65536-byte source guard and parser's stricter 8192-code-unit
  bound remain. No partially compiled results escape an error. Only a
  successful batch replaces the previous generation. Reentry refuses.
* At most 16 distinct entries per generation with a 128 KiB payload
  budget, charged at two bytes per code unit plus full object length.
  The previous and staged generation can coexist. This cap excludes JS
  metadata, active inputs, transient work and returned buffers. Misses
  that do not fit still compile normally. Retained keys are detached
  from potentially larger parent strings. Returned objects have independent
  backing storage. Sessions share no mutable compiler results.
* The existing #241 batch API is unchanged. This experiment tests work
  avoided within an already running process. It does not speed up
  emitted programs, parsing a changed file, or compilation of novel units.

## Evidence

Linux 6.18.64 x86-64 Xeon Platinum 8573C VM CPU 2, Node 24.22.3.
[Corpus](corpus.js) includes the four pinned #241 workloads in their
original order and 12 fixed synthetic compiler stress fixtures, including
decision trees, call chains, checked arithmetic, lazy division and repeat.
Source sizes span 65..6983 bytes. The 16 edits change the generated
object in every case. Modified pinned fixtures are synthetic tests only.

[Stage samples](stages.csv) independently time lowering, verified text
encoding, and full source-to-object compilation, checking text equality.
Across six warm passes after two warmups, median totals for 16 units
were 12.193, 14.790 and 24.677 ms respectively. These separate intervals
are noisy and cannot be added or subtracted to infer precise phase shares.
Repeated identical input pays for both front and back ends on #241.

[Six-pair pilot](pilot.csv) and [12-pair confirmation](confirm.csv).
Each arm uses one fresh Node worker for its entire revision sequence.
Both load the same modules and corpus. Baseline uses the original
compileBatch in consecutive chunks of up to four within that worker.
Session uses one array per revision. Both are serial. Pair order is
seeded and reversed every second pair. All sources are preloaded.

The 1/4/16 sets are prefixes of the corpus. Build A, rebuild unchanged A,
edit one unit, then change every unit relative to the last revision
(skip the redundant final step at size one). Pilot edits rotate from
index zero. The 16-unit confirmation cycles through 12 preselected
indices including both largest units, as recorded in study.js. These
are deliberately incremental sequences, not a measured user edit mix.
All 2988 timed objects across both studies matched standalone type
and SHA-256 outside the compile timer. Compiler time includes validation
and output copying. No result checks are removed on changed inputs.

Confirmation median ms ± MAD and median within-pair baseline/session ratio.
A win means lower time in the session.

| Units | Revision | #241 | Session | Ratio | Wins / 12 |
|---:|---|---:|---:|---:|---:|
| 1 | Initial | 9.761 ± .407 | 10.310 ± .768 | .950 | 3 |
| 1 | Unchanged | 4.943 ± .396 | .013 ± .000 | 353.813 | 12 |
| 1 | Edited | 7.055 ± 1.569 | 5.088 ± .411 | 1.302 | 10 |
| 4 | Initial | 16.452 ± .551 | 17.953 ± .690 | .914 | 4 |
| 4 | Unchanged | 5.879 ± 1.639 | .114 ± .075 | 55.924 | 12 |
| 4 | One edit | 8.222 ± 1.892 | 1.885 ± .745 | 3.860 | 12 |
| 4 | All changed | 6.326 ± 1.070 | 5.941 ± .643 | 1.044 | 7 |
| 16 | Initial | 60.406 ± 1.395 | 63.919 ± 2.527 | .942 | 2 |
| 16 | Unchanged | 30.938 ± 3.252 | .058 ± .004 | 504.391 | 12 |
| 16 | One edit | 36.872 ± 2.984 | .709 ± .262 | 45.277 | 12 |
| 16 | All changed | 31.914 ± 2.719 | 33.803 ± 1.373 | .909 | 2 |

A one-unit edit has no hit. Any apparent difference on that revision is
sensitive to prior JIT and allocation history. The two largest edits took
9.799 and 4.303 ms in the 16-unit session. The median does not represent
these expensive changes. For 16 units the first build and all-changed
medians increased 5.8% and 5.9%. Unchanged and one-edit gains depend on
the prior successful working set fitting the cap.

Whole worker wall includes launch, all builds, hashing, serialization and
exit. Peak RSS uses Linux process.resourceUsage().maxRSS sampled inside
the worker after all hashes. Both measurements repeat across rows of a
worker in the CSV and count once. RSS reflects allocation and GC history
across a sequence and cannot estimate incremental cache footprint.

| Units | Wall ms #241 / session | Peak MiB #241 / session |
|---:|---:|---:|
| 1 | 71.938 / 64.749 | 37.018 / 35.268 |
| 4 | 84.281 / 75.435 | 42.283 / 37.582 |
| 16 | 218.318 / 150.522 | 63.053 / 52.061 |

## Reproduction

From compiler/experimental/rebuild in a trusted Linux x64 checkout.

    node test.js
    node isolation.js
    taskset -c 2 node stages.js > /tmp/stages.csv
    taskset -c 2 node study.js pilot > /tmp/pilot.csv
    taskset -c 2 node study.js confirm > /tmp/confirm.csv
    python3 stats.py /tmp/stages.csv /tmp/pilot.csv /tmp/confirm.csv

The parity gate checks 1034 output rows byte-for-byte, 96 malformed
placements against standalone errors, refused targets and sizes, order,
mutated buffers, duplicates, independent sessions and reentry.
The separate call-count gate tests rollback, immediate eviction, exact
source keys and capacity pressure (14 of 16 recompiled on the next pass).
Both use only fixed compiler inputs. CLI check also passed on each of
the four original sources. Any future compiler version or common IR
integration must requalify exact standalone parity and invalidate state
on changes to compiler identity, target, options or dependencies.
