# Stage 6 opt-in native task loop

This is a library experiment for trusted Stage-6 applications. The existing
compiler, C runtime, pool, reactor and nursery retain their interfaces.
There is no compiler suspension transform or change to ordinary blocking calls.

## Reproduce on Linux x64

Install a trusted, target-linked kit containing this module into a fresh
prefix. From this checkout run `python3 tests/stage6-installed-taskloop.py "$PREFIX"`.
It uses the installed `runelle2` and installed library sources from a temporary
working directory. Build pool and reactor separately with `--lib --emit-rmi`,
then taskloop with both `--import-rmi` arguments. Pass all three interfaces
to check and all three interfaces and objects to run or build. The script and
[client](../tests/stage6-taskloop-client.runelle) give the exact invocations
and a loopback-only example. The original frozen R11 kit lacks taskloop.

## Contract for this experiment

* One owner calls `loop_new(token, ms, helpers)`, then `loop_add(scope, step,
  cleanup, context, ms)` and finally `loop_run(scope)` exactly once, including
  for empty or cancelled scopes. Use a dedicated reactor `cancel_new()` token
  and keep it alive until run returns, then call `cancel_free`. An external
  owner can signal the token. Check for a zero scope handle on clock failure. Never reset it. Failure cancels this entire group.
* Scope construction starts 1–4 pool workers. Admission accepts 64 frames,
  indexed from zero. An already cancelled or expired group refuses admission. A rejection returns -1 and leaves ownership with the
  caller. Run on an empty group returns zero. A task inherits the earlier of its own and the group's absolute
  monotonic deadlines, measured from admission and construction respectively.
  Budgets are 0–60000 ms. Zero expires before dispatch.
* Step and cleanup each have type `fn(Handle) -> i64`. Read the borrowed
  frame with task_context, task_pc (initially zero) and task_value. Return
  exactly one transition directly from step. task_yield saves the next pc,
  task_sleep waits for a relative timer, task_poll waits on a borrowed socket
  (mask 1 read, 2 write, 3 both), and task_block submits a bounded helper.
  The last socket event bits (including 4 hangup and 8 error) or helper
  result remain in task_value. Check readiness and give each socket one
  owner. Retain socket lifetime through the wait. Readiness alone cannot
  guarantee an arbitrary subsequent blocking operation will finish.
* Return 0 for success, 1 is reserved for transitions, and application
  failures should use codes above 1. The first observed failure wins.
  Cancellation (-1), deadline (-2) and clock/polling/transition failure (-3)
  use the same terminal path. At checkpoints cancellation takes precedence
  over expiry, then callback result. Siblings still active observe cancellation.
  Cleanup runs once per accepted frame before run returns, receives task_status,
  and its return is ignored. Preserve context until cleanup. No reentrant
  run, frame retention, locks, thread-local regions or undo scopes across
  transitions. Every callback (including helpers) must balance service
  bindings, region marks and network budgets before returning. Enter the
  loop with no active network budget. Returned errors are covered. Fatal process traps are outside
  this contract.
* A helper has type `fn(i64, Handle, i64) -> i64` taking its argument,
  borrowed cancellation token and absolute deadline in ns. Use only bounded
  operations, check cancellation and respect the deadline. Transfer scalar
  values or explicitly synchronized state. Never call the loop from helpers.
  Completion is published atomically before reuse. The owner waits for
  publication even after cancellation, joins the pool and frees all frames.
  A noncooperative callback can delay cancellation and teardown indefinitely.
  RMI1 currently erases callback parameters to u64. Only pass matching
  trusted functions. This API cannot enforce callback types across modules.

## Review gates

1. This foundation combines the pool, reactor cancellation tokens and nursery
   first-error semantics. One pinned owner visits each frame at most once per
   rotating pass. No OS thread per parked frame. Helper submissions are limited
   to pool width. An idle pass waits on one socket for up to 1 ms and probes
   others with zero timeout, or sleeps for 1 ms. This is O(n) polling with
   scheduling jitter. It provides neither preemption nor a multiplexed backend.
2. Before changing shared interfaces, agree with runtime and language owners
   on a bounded wait-set contract over generation-checked socket tokens,
   wake-on-cancel, absolute deadlines and unregister semantics. Require
   descriptor reuse, concurrent close, lost-wakeup and late completion tests.
   Qualify Linux x64/arm64, macOS arm64 and Windows x64 natively.
3. Require typed continuation checks, task-local authority, fuel, region and
   service ownership plus cancellation-safe lowering before language integration.
   Keep migration disabled until thread-local state is accounted for.
4. Measure bounded local delayed I/O separately from compute, including thread
   counts, idle CPU, tail latency, memory and teardown under repeated cancellation.
   No throughput or release-readiness claim follows from these functional tests.

## Ownership review boundary

Compared with the ownership proposal at
`92959b8ba55b1279ab1fb0e4b85a6e8cbcc233e7`, this library uses a flat,
one-shot group with a shared cancellation token. A child timeout fails
the group. Independent child cancellation, nested scopes and typed ownership
transfer remain open. No frame slot is reused, timers and readiness are
queried inline, and each frame has at most one outstanding helper publication.
There is no deferred readiness ticket. Before adding one, require descriptor
version checks and a retained (slot, generation, epoch) registration with
retirement before wrap. Require checked reserve/commit rollback under
resource exhaustion, verified callbacks with balanced thread-local state and
separate foreign pinning review before generalizing this interface. Existing
runtime allocation or thread creation traps remain process-fatal.
