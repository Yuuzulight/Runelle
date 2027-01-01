# Wait v1 independent benchmark review

Pinned prototype da853523eb0327b02d0103f1cad60fe0873aafdd, installed Linux
x64 SDK from #433 f202449619752f04938f724a7bdb8deec9827b70 and frozen
driver 35c34ddc4ed7896758b8959108d274a97df5cb3e.
[Published capture](../../../tests/stage6-wait-v1/strict.json),
[local replay](replay.json), [replay report](replay.md),
[all 21 cells per capture](audit.md). Separate runs, never averaged.

## What passed

The wait, numeric saturation and fallback checks passed through the
documented entry points, including stale socket rejection, interrupted
poll, cancellation, occupied helper, cleanup, 16 completed dials and
four cancellations in the independent dial probe. The new scheduler
module was emitted in four object formats. Native execution was Linux x64
only. The compiler, runtime object, thread and loop executable hashes,
modules and benchmark scripts match across captures. The installed CLI
executable hashes differ. compare.py builds in a temporary copy with a
private runtime. This does not qualify an installed shared ABI.

Both strict captures contain 252 batches with matched order, three first
positions per peer per cell, six rounds, 2286 tasks and 6858 responses
per peer, and both cancellation outcomes. Both Markdown reports regenerate
byte-for-byte. The original server validates the same three one-byte
round trips per connection, checksum recurrence, task IDs and EOF. Run
records retain times and counts, not payloads. Live checks were repeated
in the independent run. Both peers have the same numeric fix. The loop
still uses two helpers to dial. The separate nonblocking dial was excluded.
The thread client uses per-worker budgets. The loop has a shared deadline
and cancels siblings on failure. Successful wire work matches. This does
not isolate the effect of replacing single-socket polling.

## Findings

* At 64 clients the loop won 6/6, 5/6 and 4/6 batch pairs in the published
  0/10/50 ms cases and 5/6 each on replay. The zero-delay median rate
  advantage was about 49% in both. At 50 ms it was under 2% in both.
  Absolute rates varied considerably. At 64 clients with no delay both
  captures show 65 → 3 threads and 2276 → 896 KiB median RSS. These
  are client barrier snapshots, not whole-process peaks.
* At one client the loop won only 1/6 zero-delay pairs in the original
  and 0/6 on replay. The median per-batch time outside the server's
  release-to-last-send window grew from 0.521 to 1.484 ms on replay.
  This residual includes setup, final receive and teardown. At zero
  delay the loop had lower replay request p99 (61 vs 94 µs), so the
  batch loss is concentrated outside individual request processing.
  The loop starts and joins two pool threads for one dial. Before a
  socket exists, tl_collect sleeps 1 ms on an idle pass while the helper
  publishes. A separate untimed one-client trace with the same verified
  executables saw one 1 ms sleep request on the loop, zero on threads.
  Tracing changes scheduling. It demonstrates the path, not a causal
  decomposition. Consider waking the owner directly on helper publication.
* At 64 clients and 50 ms, pooled p99 was 72.462 ms loop vs 66.272
  threads originally and 54.560 vs 53.863 on replay. In both runs all
  12 slowest loop samples came from a single round's first request wave
  (rounds 2 and 3 respectively). Omitting one paired round at a time
  changes the sign of the difference in each capture. At 10 ms the
  original 0.585 ms deficit reverses to a 0.911 ms lead. The serial
  owner scans all frames, builds triples, rechecks ready tokens and
  dispatches one transition per frame per pass. Simultaneous replies
  can queue behind this work. The Python server and host can also delay
  an entire wave. No per-ready timestamps distinguish these mechanisms.
  A 5 ms maximum poll interval is not a fixed delay on every ready socket.
  Before optimizing, record server send, poll return and callback dispatch
  timestamps in a separate instrumented cohort. Keep these raw trials.
* The observed results do not support a universal throughput or latency
  claim. One client has only 18 samples per cell, so p99 is its maximum.
  The one-client loop uses three threads versus two for the control.

## Versioned interface review

The ephemeral fixed 64-row buffer, generation pins, release on each exit,
single owner and token recheck after intervening callbacks fit this bounded
experiment. Retain the second readiness check. The ABI is a batch-level
result. One invalid row can fail the whole set, and the first frame visited
may report the group error before the offending frame. Specify that
attribution explicitly and test a mixed stale/live set in both visit orders
before promising per-task error equivalence. Preserve short absolute waits,
deadline/cancel checks, no active network budget at suspension and fallback.
A deferred wake queue would also need generation plus wait epoch, disarm
acknowledgement and late wake rejection. No new runtime symbols or changes
are introduced by this audit.

No verified Go compiler, Cargo or Tokio was available on this machine.
The command named go is a board game. No existing authorized hosted Go/Tokio
benchmark lane was available. No installs, hosted dispatch or substitute
language comparison.

## Replay

Linux x64, trusted #433 prefix, Python 3.11+, cc and git, with both
pinned commits available in the local repository. Use a fresh output path.

```sh
p=tests/stage6-wait-v1
a=tools/bench/wait-v1-audit
python3 -B "$a/audit.py" | cmp - "$a/audit.md"
python3 -B "$p/replay.py" "$PREFIX"
python3 -B tests/stage6-installed-taskloop.py "$PREFIX"
out=$(mktemp -d)
python3 -B "$p/compare.py" "$PREFIX" "$out/replay.json"
python3 -B "$a/audit.py" "$out/replay.json"
# Optional untimed child-only trace with /usr/bin/strace
python3 -B "$a/probe.py" "$PREFIX"
```

Binary equality checks intentionally reject toolchain drift. The probe
discards the instrumented run's rates, timing and memory counts.
