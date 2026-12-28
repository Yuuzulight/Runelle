# Issue 2 · exploratory protocol v1

Run `python benchmarks/suite.py test` offline with Git, CPython 3.14.5 and Node 22.23.4.
The local object database must contain PR 3 commit
0097205abe5c9b3ebaf341f8273405d248c937cf (fetch the PR ref if missing).
The driver extracts committed blobs in a temporary directory here.
This preliminary pin has outstanding cancellation and setup review.
Only smoke tests are enabled. No qualification or speed verdict.

## Frozen cases

* greet/v1 reads the fixed 15-byte UTF-8 note once and emits those bytes plus LF.
  Require exit 0 and empty stderr. Fresh check instead emits OK plus LF.
  Interpreter CLI includes startup, check, host binding, execution and output.
  Blood source models the success path only. Constant folding is possible.
  It lacks Runelle's policy and accounting, so even identical output cannot
  qualify a performance comparison.
* replay/v1 supplies ASCII x repeated seed modulo 62 times plus a euro sign.
  Repeat seeds 0, 17 and 61 twice. Abort twice during a pending read, reject
  overlapping reuse, finish late, drain, then retry one byte short and exactly
  at capacity. Require three reads and zero outstanding logical charges.
  This checks specific schedules only. Setup failures remain outside coverage.
* Reserve unseen seeds and cancellation during setup for independent review.
  Compute stays unsupported until arithmetic and iteration exist. First target
  is a seeded integer sum over 256 bytes, then a separate upstream kernel port.

## Measurement gate

After review, update REF in a new commit and rerun smoke tests. On an otherwise
idle Windows host with exclusive benchmark scheduling, run
`python benchmarks/suite.py measure` and retain full JSON with suite commit.
Use one process at a time, stock Node, warm filesystem, one untimed CLI pass
per case then ten ABBA cycles. Reject the entire run on errors, five-second
child timeout or >=25% aggregate CPU over the second before any timed launch.
External contention still invalidates a run. No tuning on held-out cases.

Rows contain wall ns from spawn through pipe drain, child peak working set
bytes via Windows PSAPI and preceding CPU fraction. Report each case separately,
nearest-rank p95, median, active throughput and exploratory percentile interval
for the median (2000 resamples, seed 209, independent sample assumption).
Twenty observations give weak tail precision. Check and interpreter are
distinct operations. No ratio. Cold builds, incremental edits, native and
Wasm require separate adapters and same-mode ABBA pairs with paired uncertainty
and A/A noise controls before comparison.

## Blood follow-up

Use [Blood v0.0.19 guide](https://github.com/anomalyco/blood/tree/v0.0.19/docs/guide)
and [benchmark methodology](https://github.com/anomalyco/blood-benchmarks/blob/0e90979cd3e180ba52350dc0aea21c9154237f90/METHODOLOGY.md).
The upstream suite pins 0.0.19 while displayed older receipts are 0.0.17.
The candidate follows the nbody manifest and Stdio convention. With an
already available pinned compiler in a disposable copy of blood/, verify
`blood --version`, `blood check`, `blood build greet.main --release -o ./greet`
and compare executable output to greet/v1. Record compiler and linker hashes.
No compiler was available here. Never substitute upstream timings.
