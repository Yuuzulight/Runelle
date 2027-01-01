# Resumable task ownership review

Proposal against R11 #431, `5d2c9959d38e5fa7310c5a4c6f02fb6e4b705408`.
This is a compiler/runtime handshake for review. Operation names denote abstract
events only. This patch defines no keywords, symbols, calling convention or
serialized layout. The first target is cooperative execution on one worker.

## Why the synchronous implementation cannot just yield

* [nursery.runelle](../stdlib/stage6/nursery.runelle) starts OS threads with
  a function word and an i64 argument. Its shared first-error CAS, cancellation
  flag and join-all give useful observable semantics. Reusing that packet for
  a continuation loses type, lifetime and resume identity. Leave it unchanged.
* [The compiler](../bootstrap/linux/x64/stage6/runellec6-selfhost.runelle)
  uses local cells +5/+6/+7 for cleanup depth, access mode and binding kind.
  `consume_owner` requires an exclusive current owner at the top cleanup.
  `push_cleanup` records source positions, and `emit_cleanup` emits calls and
  service pops backwards from a lexical watermark. These compiler arrays and
  vregs do not survive a runtime return to the executor.
* [The native runtime](../bootstrap/linux/x64/stage6/runtime-stage6-vheap.c)
  resolves generational vheap handles. A valid generation proves liveness at
  lookup, never uniqueness. Its region marks, service bindings and undo stack
  and network budget are worker-local. Switching between tasks on one thread
  can leak all three. Worker affinity alone cannot solve this.

## Compiler proof before lowering

1. Compute transitive effects over checked direct calls before escape analysis.
   Track suspension, task spawn, worker-local effects, blocking, pointer escape
   and cleanup safety. Unknown, indirect and unversioned imported effects fail
   closed. Start with local, statically named tasks and audited synchronous
   leaves. No user-supplied resume address. No hidden suspension inside an
   ordinary synchronous caller. Insert cancellation polls at entry, loop
   backedges and either side of each wait. Reject cycles without a safe poll,
   unbounded synchronous recursion and unreviewed blocking calls.
2. At each cut (including implicit nursery drain), compute live-out values
   **plus** all armed cleanup operands, pending exit result and wait tokens.
   Joins require identical owner identities, loan states and cleanup sequences
   on incoming paths. Refuse partial moves and mismatched loop backedges.
   Keep `opt_escape_to_region` off for these bodies initially. Never spill a
   region address, stack reference, borrowed view, tether, lock, worker ID,
   service context, raw Handle, unverified closure or pointer disguised as
   an integer. Require scalar provenance through expressions and calls.
3. Allow copied primitive values and exclusive scoped fresh buffers with
   verified generation, drop and source provenance. Use the [existing
   transfer rules](STAGE6_SCOPES.md) for lexical loans and direct moves.
   Read-only views end before a cut, even when apparently unused. Child
   captures never borrow. Exact nominal records need a verified descriptor
   for **every** lane and transfer/drop order as one unit before admission.
   Keep records, captured functions and inter-module transfer disabled initially.
4. Recompute a static per-state map of initialized slots and ordered cleanup
   actions with debug origins. Check every offset, alignment, count and total
   with overflow-safe arithmetic and a bounded frame budget. Keep the existing
   768 cleanup ceiling. Only nonblocking, non-suspending, infallible approved
   cleanup actions may span a cut. Consume each registration before calling
   its action. Pop in reverse order exactly once on success, ordinary error
   or cancellation. Yield leaves registrations armed. Preserve process-fatal
   trap policy without promising unwind. Never yield inside cleanup.

## Minimal private interface under review

| Event | Compiler provides | Executor guarantees |
| --- | --- | --- |
| Reserve | Static descriptor identity, effective deadline, enclosing nursery | Reserve frame, child slot and ready/wake capacity before transfer. Reject closed scope, resource exhaustion or expired/cancelled parent without consuming the source. |
| Commit | Fully initialized captures and cleanup map | One publication transfers the drop from parent to child before any poll. No subsequent enqueue failure. Cancellation after publication drains even an unstarted child. |
| Poll | Checked state ID, continuation and matching live slots | Exclusive running lease, one of ready, parked, draining or terminal on exit. Only the lease holder writes the frame. |
| Park | New epoch and wait registration | Arm and recheck readiness and cancellation under the same synchronization. A wake during registration cannot be lost. |
| Wake | Opaque slot, generation and epoch | Claim one ready transition. Ignore stale and duplicate tickets. Cancellation stays latched even after readiness wins. |
| Close | Saved exit reason and scalar result | Seal nursery, drain all children, then run remaining parent cleanups and publish one terminal result. |
| Reclaim | Terminal frame with no armed actions | Reuse only after waiter, timer, queue, join and poll references drain. Retire identifiers before generation or epoch wrap. |

Reserve and commit form one non-suspending critical section. Check cancellation
again at commit. Make failure exit through the parent's ordinary cleanup path
so the success continuation always sees the source consumed. Partial admission
releases only reserved bookkeeping. A failed scalar result never exports an
owner. A queue slot must remain available for cancellation of a parked frame.
Start with serialized transitions. Parallel publication later requires release
on park/commit/finish and acquire on claim/join, plus retained registration
references through event deregistration. A ticket alone cannot protect freed
memory. Cancellation requests only set state and request wake, never free or
run another task's cleanup.

## Worker and foreign boundaries

Dispatch from a clean scheduler root. Verify balanced `tls_reg_marks_len`,
slab cursor and offset, `tls_svc_len` and restored `tls_svc_cur`, and inactive
`net_budget` at every switch. No inherited ambient bindings, active regions,
locks, pending service pops or unmatched `r6_net_begin`. Check before dispatch
as well as after it. Restore with matching exits and pops, never by resetting
counters or copying TLS pointers. Worker identity remains with the thread.
A mismatch stops dispatch as an invariant failure. Any later support for
suspending with dynamic services needs a separately owned task context and
proof of exact install/restore on every path.

Initially reject arbitrary foreign calls. A later audited synchronous leaf
must pin the worker against migration **and** pin each buffer independently
with balanced `r6_tether_enter` / `r6_tether_exit`. Validate length and mode,
unpin the acquired prefix in reverse on failure, and forbid retention,
re-entry, yielding, free or resize while pinned. Cancellation is deferred
until the call returns and all pins are gone. A pin prevents relocation, not
aliasing. Unbounded blocking work requires a separate owned completion
protocol with cancellation acknowledgement before release.

## Structured exit and time

* Use absolute monotonic nanoseconds. Check clock failure, duration conversion
  and addition before taking the minimum of parent and requested deadlines.
  An omitted deadline inherits its parent. Expiry includes equality. Observe
  the full ancestor cancellation chain. A child-local request does not cancel
  a sibling. Explicitly latch an ancestor request for every parked descendant.
* At a safe poll prefer an already recorded outcome, then explicit cancellation,
  then expiry, then ordinary readiness. Never replace an already committed
  terminal result. Cancellation is cooperative and cannot preempt foreign code.
* Permit only lexical child ownership and downward joins. Reject detach,
  self/ancestor waits, escaped join tokens and spawn after sealing. Normal
  fallthrough waits. Early return, loop exit, propagated error, timeout and
  cancellation request child cancellation before draining. A genuine child
  error seals the group and requests sibling cancellation immediately.
  Preserve the first observed non-cancellation error or external stop reason
  in serialized publication order, as distinct from spawn order. An early
  successful return yields to a real child error. Induced sibling cancellation
  never replaces the cause. Store per-child results by spawn index.
* Treat the drain as a cleanup barrier at nursery scope. Child terminal
  publication follows descendant drain and child drops. Parent storage lives
  through every join, including timeout. Park the parent while waiting. Never
  block the only worker. A deadline requests cancellation and cannot promise
  physical completion by that instant.

## Replay and handoff

Run `node --test tests/stage6-task-ownership-model.js` for the proposed
serialized examples. The cut fixtures consume precomputed provenance. They
do not prove that compiler analysis derives it. The cancellation traces
exercise specified interleavings only. Run the existing baseline separately
with `node --test --test-concurrency=1 tests/stage6-pubsub-nursery.test.js tests/stage6-concurrency-suite.test.js`
and `node tests/stage6-transfer.js <rc6> <rt6.o>` plus
`node tests/stage6-owned-pairs.js <rc6> <rt6.o>`.

Before freezing an ABI, the runtime owner should agree on reservation failure,
ticket retirement, drain progress, clock errors and TLS balance checks. The
release coordinator should assign descriptor versioning, unsupported-target
diagnostics and fixed-point/size gates. Keep RMI and the current thread APIs
unchanged. Then qualify in order:

1. Compiler-only cut verifier with refused loans, disguised pointers, bad
   cleanup joins and imported calls. Check rejection before object emission.
2. One-worker scalar tasks, then exclusive owner transfer. Force failures at
   every reservation step, cancel before first poll and at each wait, replay
   every trace with a virtual clock and check live handles return to baseline.
3. Interleave tasks with different scoped services and region allocations
   **between** cuts. Reject a cut inside either. Force old timer delivery after
   slot reuse, queue saturation and same-tick readiness/cancellation.
4. Only after independent race, memory-order and lifetime review, test real
   worker migration, thread sanitizer stress and audited pinning on each host.
   Keep unsupported targets and cross-module effects closed until qualified.
