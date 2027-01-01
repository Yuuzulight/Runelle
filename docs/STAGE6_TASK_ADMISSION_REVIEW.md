# Task loop admission review

Pinned to #433 `f202449619752f04938f724a7bdb8deec9827b70`. The
[ownership proposal](https://github.com/Yuuzulight/Runelle/blob/92959b8ba55b1279ab1fb0e4b85a6e8cbcc233e7/docs/STAGE6_TASK_OWNERSHIP.md)
describes future compiler obligations. This review deliberately keeps the
[existing loop](STAGE6_TASKLOOP.md) and its public and private interfaces frozen.

## What the current code establishes

* In `loop_add` the owner initializes a 104-byte frame and checks group
  expiry and cancellation again before appending. A negative result leaves
  the context with the caller. A nonnegative index transfers cleanup to the
  group, including child budget zero and cancellation before first poll.
  The last observation is not atomic with an external cancel. Treat a
  concurrent cancel after that observation as pending on an accepted task.
  Allocation and process traps still have no unwind guarantee.
* Frame words 0–2 contain two erased functions and an i64 context. A normal
  Handle parameter exposes the entire frame to a trusted callback. RMI1
  cannot prove signature, linear context transfer, no alias, no reentry,
  matched TLS scopes or that a returned 1 actually performed a transition.
  `tl_visit` checks cancellation and deadline after step. `tl_finish` sets
  terminal status before cleanup and ignores its return. Mutating the frame
  from cleanup could invalidate the state on which loop_run relies.
* For state 4, `tl_job` writes word 9 before publishing via the atomic in
  word 10. The owner waits even on cancellation, then joins the pool before
  freeing frames. This only covers the internal job reference. A job can
  retain its argument or borrowed token outside this protocol. Socket state 2
  similarly relies on application lifetime discipline. The current one-shot
  frame has no registration identity for delayed readiness.
* The loop uses a flat shared cancellation token, including failure of one
  child's deadline. There is no independent child cancellation or structured
  parent unwind. The three target library sources are pinned by digest in
  this review. Changed modules require another review before testing.

## Executable restricted pass

Run `python3 -B tests/stage6-task-admission.py "$PREFIX"` against the trusted
Linux x64 installation described in STAGE6_TASKLOOP.md. The script builds
the pinned library modules and fresh RMI files in a private temporary
directory. It runs fixed positive examples only. Negative inputs stop in
the standalone [source pass](../tests/stage6_task_admission.py).

The pass consumes one entire ASCII step function, bounded to 8192 characters.
It parses only the existing signature and ordered PC checks starting at zero.
Every edge advances exactly one state by a tail yield or sleep of 0–60000 ms.
The terminal path can test the copied payload against one nonnegative signed
integer literal and must return zero or an application error of at least two.
There are no general expressions, comments, declarations, calls, casts, aliases,
loops, worker jobs, socket waits, service or region operations. Accepted tokens
are re-emitted from checked values. Raw input never enters the generated unit.

The closed driver creates an independent eight-byte allocation per admission.
Only a generated read accessor and cleanup decode the context. The step never
receives a payload Handle. The caller frees on refusal only. A committed
context has one cleanup on all ordinary terminal paths. Each trial consumes
its group before freeing the token and checks the vheap live count against
entry. The driver prints six outcomes in order for ordinary admission,
pre-cancelled rejection, zero child deadline, post-admission cancellation,
64 accepted plus a rejected 65th, and payload 5. A failure on payload 5 in
the group exercises sibling cancellation. The empty rejected group returns
zero. The harness compares exact output from installed run and the built image.

This is a review-time compiler front end for whole generated test units.
Raw rc6 and runelle2 accept ordinary trusted programs outside this check.
Do not concatenate arbitrary caller source or link unrelated objects. The
trusted installer, compiler, linker and runtime remain prerequisites. A
live-count comparison alone cannot prove general alias freedom.

## Coordination request before changing any shared interfaces

1. **Runtime owner** — agree on a versioned internal wait-set registration
   carrying retained socket generation, owner/group identity, frame slot and
   per-arm epoch. No raw descriptor or callback address in events. Reserve
   bounded event and cancellation capacity before committing a park. Arm,
   recheck readiness and cancellation, and guarantee owner wake on cancellation.
   Use absolute monotonic deadlines and preserve cancel, clock failure, expiry,
   then readiness priority at checkpoints.
2. **Both owners** — define a consuming disarm acknowledgement. Hold the
   socket and frame until outstanding event references drain, even on timeout
   or helper failure. Reject unknown versions, stale generations and duplicate
   epochs before touching frame storage. Retire on wrap. Force close/reuse,
   cancellation during arm, duplicate delivery, saturated queues, deadline ties
   and late delivery after teardown in deterministic tests before enabling
   socket admission. Preserve the existing poll fallback separately.
3. **Compiler and release owners** — require checked callback identities before
   RMI erasure, a direct-call effect summary, balanced thread-local region,
   service and network state, and exact ownership joins on the two admission
   edges. Bind checked object and module identity across linking. Until that
   exists keep this pass isolated and retain trusted-only status for #433.
   No ABI or default switch is requested by this branch.
