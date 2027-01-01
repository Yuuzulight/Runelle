# Installed taskloop pilot — incomplete paired gate

This is a benchmark-only addition to #433 f202449619752f04938f724a7bdb8deec9827b70.
The [original benchmark](README.md) and all eight files from
9d695e3dbe13eedb07a62da17360b1894911b643 remain unchanged. This run
pairs installed Runelle OS threads with installed Runelle taskloop.
It uses no timings from the earlier Rust control and measures no Go or
Tokio code. No scheduling model is timed.

## Gate outcome

The initial strict run completed five rounds, then exited on the thread
client's status 2 at record 219 (round six, 32 clients, 10 ms). The
original run.measure writes only on complete success. No measurements
from that attempt are included. A separate diagnostic replay ran each
planned record once, retaining failures. The diagnostic itself returned
nonzero as required. [Raw records](task-results.json) and
[matched observations](task-results.md) use that replay only.

* Scheduler 126/126, 2286 clients, 6858 verified responses.
* Thread client 121/126. Five exit-2 failures at 32 or 64 clients.
  Missing observations are listed and excluded on both sides per pair.
  No replacement trials. Selection bias is possible. All rates below
  are diagnostics, not a passing qualification.
* Both passed the separate cancellation case with exactly one terminal
  cancelled client, EOF, no payload and no leaked vheap handles.
* At 64 clients and zero delay all six pairs succeeded. Median batch
  rates were 1970 (loop) and 6686 (threads) requests/s. At release the
  loop had three OS threads and median RSS 944 KiB vs 65 and 2462 KiB.
  These are barrier observations. Resolver threads can exist earlier.
  Median launch-to-release was 95.7 vs 24.9 ms. After barrier release
  the server measured 56855 vs 34086 requests/s through last send only.
  Client p95 went the other way, 3.87 vs 1.64 ms. At 32 clients with
  zero delay the pooled p95s over five matched batches were 12.73 vs
  0.96 ms. Phase throughput cannot substitute for complete batch time.
  At one client the loop uses three threads, one more than the control.

Same Linux x64 machine and executable hashes for runelle2, rc6_3,
runtime-stage6-vheap.o and runelle-thread as the original baseline. The
server, task IDs, three exchanges per connection, 64 checksum iterations
per byte, delays, warmup, six balanced rounds, raw success record format
and six-second guard are unchanged. Latency begins before preparing
each send, including time waiting for writability and resumption, and
ends after the checked checksum. The task program uses the same output
format. Batch includes creating and joining the two-helper pool. No
unbounded task admission or address parameter. The server and client
run on loopback only.

## What the experiment tests

A pinned owner admits one explicit frame per client. A blocking TCP
connect occupies a helper. The helper reads immutable port and mailbox
fields. It atomically publishes the generational socket token even on
late completion. The scheduler waits for helper publication before
cleanup. Only the owner polls, sends, receives and closes that socket,
keeping it live through readiness. Each callback balances the synchronous
network budget before returning, bounded by the remaining monotonic time.
Readiness precedes each one-byte transfer. It does not guarantee that
a synchronous transfer cannot stall the owner. A separate timer frame
in cancellation mode waits for the handshake, waits 15 ms, then
cancels the group while the client is waiting for read readiness.
No second frame is used for ordinary batches. Check task status, exactly
one cleanup per client and zero final vheap handles.

Observable successful work matches. Internal scheduling and failure
semantics differ. The scope enforces a shared three-second deadline
from construction and cancels siblings on failure. Threads start
individual budgets at worker entry. Task cancellation occurs at a
scheduler checkpoint, thread cancellation inside a synchronous receive.
The two-helper scope can serialize dial work. This run cannot isolate
reactor polling from resolver or connection overhead.

R11 net_timed_query caps pending resolutions at eight even for a numeric
address. A burst could therefore return a null socket, which the thread
client rejects. Exit 2 alone does not identify the failing check. A
separate future diagnostic should distinguish resolver admission,
connect, protocol and deadline errors before attributing the failures.
Preserve this fixture. For a second, explicitly distinct fixture,
bound concurrent dials equally for both implementations and separately
time the same post-handshake requests. Never substitute such records
for missing observations in this run.

## Next readiness and ownership review

For the runtime and ownership reviewers, propose a separate versioned
wait-set contract. Keep one current owner per socket and at most one
active registration per frame. Bind every wake to the socket generation,
frame slot, frame generation and per-wait epoch. Reserve before publication,
rollback on failure, recheck readiness after registration, and reject stale
wakes even on handle reuse. Bound the wait by the earliest absolute
monotonic deadline and an explicit cancellation wake. Check cancellation,
then expiry, before dispatch. Disarm and drain a registration before
closing or reusing a socket or context. Include helper completion in the
wake set. Test duplicate wakes, close/reuse, simultaneous deadline and
readiness, cancellation during dial, and callback cleanup once. Preserve
the current trusted-callback restriction until compiler ownership checks
cover suspended state. No versioned interface or ownership proof is
implemented by this benchmark.

## Local reproduction

Use the original README bootstrap instructions at this checkout, with
the #433 module included. The observed install used byte-identical R11
bootstrap artifacts with the #433 install script and library tree.
The published installed taskloop check/run/build and five native replays
passed before the benchmark. Python 3.11+ is required. Use a fresh output
path and choose a single run mode. A diagnostic failure deliberately
returns nonzero after saving all outcomes.

```sh
p=tools/bench/local-concurrency
python3 tests/stage6-installed-taskloop.py "$d/kit"
python3 -B "$p/test_run.py"
python3 -B "$p/taskreport.py" "$p/task-results.json" | cmp - "$p/task-results.md"
# Strict benchmark, or add --quick for the two-round smoke check only
python3 -B "$p/taskpair.py" "$d/kit" "$d/strict.json"
# Alternative diagnostic mode for retaining failed cells
python3 -B "$p/diagnostic.py" "$d/kit" "$d/diagnostic.json"
python3 -B "$p/taskreport.py" "$d/diagnostic.json"
```

taskreport checks attempts against the frozen order and reproduces
matched-pair statistics. Its successful exit verifies reporting only.
It does not convert an incomplete benchmark into a passing one.
