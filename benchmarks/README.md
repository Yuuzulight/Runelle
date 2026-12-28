# Issue 2 · exploratory protocol v1

Run `python benchmarks/suite.py test` offline with Git, CPython 3.14.5 and Node 22.23.4.
The local object database must contain PR 3 commit
53c852c35d191d53c6b93f9b541a7c2a0b50a2d8 (fetch the PR ref if missing).
The driver extracts committed blobs in a fresh temporary directory.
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
  This checks specific schedules only. A throwing second clock read must leave no listener, calls or charges and permit immediate retry.
* Reserve unseen seeds and cancellation during setup for independent review.
  Compute stays unsupported until arithmetic and iteration exist. First target
  is a seeded integer sum over 256 bytes, then a separate upstream kernel port.

## Linux correctness safeguards

### Standalone three-arm parity

With fresh clearance and the same verified Linux staging described below,
run `python3 linux_guard.py parity` once. This mode runs only intersect/v1,
in order Runelle, Node.js and Python. Each child must exit zero with empty
stderr and match the same pinned UTF-8 stdout byte for byte, including
all 15 cases forward and reversed, error codes, callback traces and final LF.
The three exact matches establish equality through the common oracle.
Every slot keeps the normal guest and Windows checks, including CPU below
25%, and additionally requires 8 GiB available host RAM at both samples.
Any rejection stops the run. Only the final success line after teardown
counts as a complete pass. Never resume or combine partial runs.

This mode does not measure speed, qualify the paired protocol or add to
its control or comparison counts. The two JavaScript paths share host
filtering. Script policy checks model only the supplied cases. Cancellation,
runtime accounting and physical resource equivalence remain outside parity.

On sample rejection the Windows helper writes one bounded stderr line
with the one-based slot, exit status, reason, counter validity, raw
GetSystemTimes deltas (100 ns units), span and age in ns. Invalid counters
report cpu_pct=na. The displayed percentage is rounded. Admission uses
the exact integer comparison and rejects equality at 25%. No process
names, paths or workload data are included. A rejected slot stops the run.

See [intersect/v1](workflows/) for the serial three-arm workflow.
In fresh Linux scratch place the contents of benchmarks/ from the reviewed
commit and overlay only cli.js, example.runelle and runelle/ from
`git -c core.autocrlf=false archive 53c852c35d191d53c6b93f9b541a7c2a0b50a2d8 cli.js example.runelle runelle`.
Use the Linux tool hashes in admit.py, with Node on PATH. Run in order

    python3 manifest.py
    python3 paired.py
    python3 linux_guard.py
    python3 linux_guard.py correctness

Every arm uses a temporary tree verified against manifest.py. Foundation
digests cover raw Git blobs. Fixture digests normalize checkout CRLF to LF.
The harness itself must come from a trusted reviewed commit. No arbitrary
working directory files are loaded as runtime dependencies. The private
mode also requires an exact local executable hash. Stop on any gate failure.

A Windows global named mutex covers the entire run, including the WSL
helper lifetime, across cooperating guest namespaces and Windows runners.
Before each WSL clearance the helper also creates an empty directory at
%PUBLIC%\RunelleBenchV1.active (fixed C:\Users\Public path). It removes
the directory only after the guest acknowledges a verified wait4 reap.
If the helper dies, another updated runner must refuse the surviving
marker even after acquiring the mutex. The guest monitors helper pipe
closure alongside the child pidfd. On failure it requests termination
and allows one second for nonblocking reap. Helper shutdown allows four
seconds plus one after a kill request. No automatic stale-marker expiry.
The single-threaded supervisor masks catchable interrupts before fork.
The child restores the incoming mask before setup. The parent checks for
new pending interrupts at most 50 ms apart during its readiness wait,
keeps them blocked through termination and confirmed reap, then restores
the incoming mask. Unconfirmed cleanup never sends a reap acknowledgement.
If cleanup is uncertain, stop. An operator must independently establish
that the helper and workload have exited and been reaped before clearing
an orphan marker. This protocol assumes cooperating updated runners,
trusted local users and single-process workloads without descendants.
A guest abstract Unix socket also excludes local peers. Neither mechanism
excludes unrelated software or separate hosts. Windows samples the process
list at both ends of its CPU interval. Guest checks the process names in
/proc. Known compiler and build tool names block admission even if idle.
This conservative list cannot identify every competing workload.

Each Linux arm checks one second of guest CPU then one second of Windows
CPU via /mnt/c/Python314/python.exe. Both must be below 25%. Windows also
requires at least 2 GiB and 10% available physical memory and reported
load below 90% at both endpoints. These are provisional safety thresholds.
Reject missing or stale data, loss of the helper, or a combined guest and
host check exceeding three seconds. Discard interrupted runs. No retries.
Guest available memory and all finite cgroup v2 ancestor
headrooms must reach 2 GiB. Reject CPU quotas. Check root controls too.
The true hierarchy root can omit both files when the mount starts at /
and root controllers and absence of cgroup.type agree. Missing partial
controls or unknown mounts fail closed. Use only a trusted WSL distro.

Child ceilings are four CPU seconds, five wall seconds, 128 descriptors,
1 MiB per regular file and no core dumps. Linux wait4 reports per-child
peak RSS in KiB including the launcher before exec. This is diagnostic,
not a hard memory bound or a comparable runtime-only measurement.

## Measurement and publication gates

No timing path is enabled. Run python benchmarks/host_tests.py on a
cleared Windows host for synthetic admission cases and a separate-process
mutex conflict with injected failure and reacquisition. Only run guest
tests after fresh clearance. Stop at the first failure. The Linux
control-node and control-python modes are prepared for separately cleared
correctness replay only. Each maps 40 A/A slots to the same staged
intersection command and 40 ABBA slots to the actual runtime and baseline
commands. Every slot passes through both guards and the output oracle.
No resident execution adapter or timing series is available. paired.py exercises synthetic fresh and resident
plans independently for each script baseline. Ten four-slot blocks per
control use identical executables for A/A then ABBA for comparison.
The statistic is median outer-pair sum divided by inner-pair sum, with
2000 whole-block resamples (seed 209). Reject reordered, missing, failed
or invalid samples and A/A intervals excluding unity or extending outside
0.95 to 1.05. This control rule is provisional. No real performance data.
Exclude checker-only, host-specific, setup, cancellation, native, Wasm,
cold-build and incremental cases from cross-arm claims.

manifest.py validates a six-source inventory in memory only. No directories,
links, docs, private code, receipts, repository metadata or external references
are eligible. No files are exported. Approval is still required.

## Blood follow-up

Use [Blood v0.0.19 guide](https://github.com/anomalyco/blood/tree/v0.0.19/docs/guide)
and [benchmark methodology](https://github.com/anomalyco/blood-benchmarks/blob/0e90979cd3e180ba52350dc0aea21c9154237f90/METHODOLOGY.md).
The upstream suite pins 0.0.19 while displayed older receipts are 0.0.17.
The fixture follows the nbody manifest and Stdio convention. Never substitute upstream timings.
