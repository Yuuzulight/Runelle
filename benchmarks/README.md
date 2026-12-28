# Issue 2 · exploratory protocol v1

Run `python benchmarks/suite.py test` offline with Git, CPython 3.14.5 and Node 22.23.4.
The local object database must contain PR 3 commit
53c852c35d191d53c6b93f9b541a7c2a0b50a2d8 (fetch the PR ref if missing).
The driver extracts committed blobs in a temporary directory here.
Focused reliability only. No timing or comparative qualification.
See [mainstream workflows](workflows/) for the standalone script track
and [private engineering](blood/) for separate Linux native smoke evidence.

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
  Also replay four cancellations each during compare and cue, alternating
  late success and rejection. Check listener removal, exact callback sequence,
  zero charge and successful reuse. Check Engine and Protocol failures.
  This checks specific schedules only. Setup failures remain outside coverage.
* Reserve unseen seeds and cancellation during setup for independent review.
  Compute stays unsupported until arithmetic and iteration exist. First target
  is a seeded integer sum over 256 bytes, then a separate upstream kernel port.

## Linux correctness safeguards

See [intersect/v1](workflows/) for the serial three-arm workflow.
On WSL first call the Windows suite guard from the repository root with
`python -c "import runpy; runpy.run_path('benchmarks/suite.py')['guard']()"`.
Stop on nonzero status. The Linux driver locks the scratch directory
against cooperating peers. Before each arm it checks aggregate guest CPU
over one second (<25%, iowait counted busy), at least 2 GiB available
including cgroup v2 ancestor headroom, and rejects finite CPU quotas.
Each child gets at most four CPU seconds, five seconds wall time, 128
descriptors, 1 MiB regular-file size and no core dump. These are ceilings,
not an RSS limit or pipe cap. Only trusted, bounded fixtures are supported.
Synthetic tests check threshold decisions, lock contention and release,
and child limit readback without stressing the machine. This does not
establish host exclusivity across scratch directories or ongoing host
headroom. Fresh host clearance per timed arm and Linux peak RSS collection
remain required before measurement. Private native coverage remains greet only.

## Measurement gate

Timing is disabled until separate clearance and a reviewed change. On an otherwise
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
The fixture follows the nbody manifest and Stdio convention. Never substitute upstream timings.
