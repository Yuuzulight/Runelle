# Owned socket admission review, Linux x64

Frozen input 7a778394361a2deec08c1ae6f89c66ff5cc65a86. Keep checked-task-v1
scalar-only. No binding, compiler, SDK, or runtime changes in this review.

## Why the compiler alone cannot admit this

In tools/stage6/async-v1/async.runelle, loop_add copies an i64 context and
initializes frame words 14 and 15 to zero before publishing. task_poll puts a
borrow in word 7. Only task_dial_v1 establishes a frame owner during a step.
Cancellation before the first step can therefore skip any step-based handoff.
Neither a scalar token nor a wrapper around loop_add gives tl_finish an owner
to close. Returning task_socket_v1 would also let the loan escape.

wait.inc pins a generation through publication and releases every acquired pin
before returning. In bootstrap/linux/x64/stage6/runtime-stage6-vheap.c,
net_pin permits multiple holders. After disarm the old token still authorizes
close. Exclusive ownership cannot be inferred from a successful poll.
r6_net_close returns -1 both before consumption (pinned/stale) and after
consumption (OS error). Retrying is incorrect. Today's tl_finish uses a fatal
geis before cleanup on any close failure. A stronger guarantee needs provider
coordination, including the treatment of OS failure.

## Proposed minimal provider delta for review only

Use a distinct, receipt-bound checked-task-socket-v2 profile. Retain the v1
scalar context and role declarations. Here H means Handle and I means i64.
Step and Cleanup are separate declared roles, each fn(Handle) -> i64.
Verify the defining module, declaration offsets, roles, effects and exact
runtime/object/interface hashes as in R12. RMI1 alone erases these distinctions.

| Proposed symbol | Signature | Authority |
|---|---|---|
| open_udp_local_v2 | () -> H | Sole fresh owner issuer for the initial test. Fixed loopback, ephemeral port, zero on failure, no address parameter. |
| loop_add_socket_v2 | (H, Step, Cleanup, I, H, I) -> I | Scope, roles, scalar context, explicit consuming socket argument, milliseconds. |
| task_wait_owned_v2 | (H, I, I) -> I | Step tail only. Frame, next PC, mask 1..3. Copy private word 14 to wait word 7, never return a socket. |
| r6_net_rekey_exclusive_v2 | (H) -> H | Runtime internal only. Rotate generation at commit without OS duplication. |
| r6_net_drop_owned_v2 | (H) -> I | Runtime internal only. Consume once. 0 success, negative OS error after consumption, invariant trap for invalid or pinned token. |

1. Restrict the first compiler pass to one fresh, immutable issuer binding in
   main, with checked zero exit and immediate direct transfer. Require the
   explicit consuming argument in the verified call, a fresh result binding
   and the exact negative guard. Reject copies, casts, shadowing, duplicated
   moves, early exits with a live token, helper access, callbacks obtaining
   raw tokens, manual close, and all subsequent uses on either path. Generate
   caller drop on the negative edge before draining siblings. No task cleanup
   for the refused frame. There is no live owner in caller code at the join.
2. On the sole loop thread reserve a private frame, validate capacity, clock,
   cancellation and deadline, and finish all fallible preparation before
   rekey. Under net_lock require matching live UDP token, active == 0 and
   (token >> 40) < 0x7fffff. Increment the generation without wrapping or
   changing descriptor or slot. A zero return leaves the slot unchanged.
   On ordinary refusal discard unpublished frame resources and return -1.
   A stale, forged or concurrently borrowed issuer violates the closed
   provenance invariant and must never trigger a close of another generation.
3. Successful rekey commits. Store the replacement token in word 14 and keep
   word 15 clear. Publish slot then count without callbacks or failure edges.
   Every nonnegative result including zero transfers the obligation. A racing
   cancellation after the last check belongs to the admitted frame, even
   before dispatch. No independent helper, dial or raw poll on this profile.
4. Use synchronous v1 wait only. After release, recheck cancellation, deadline,
   registration identity and generation before delivery. Clear pending wait
   state before rearm or terminal handling. On success, refusal by the step,
   sibling cancellation, deadline or wait error, guard against second finish,
   take and clear word 14 and drop once before status-only cleanup. Preserve
   an earlier failure, otherwise report close failure as a provider error
   (reserve a status with the runtime owner). Never retry an OS close.
   Fatal invariant traps do not unwind.

Future acceptance requires a real provider with observed close and cleanup
counts for admitted index 0 and 63, rejected 65th admission, expired or
cancelled admission, cancellation between commit and dispatch, cancellation
during a wait, deadline, step fault, sibling failure and close error. Check
stale generation immediately after transfer and again after slot reuse.
Check-only refusals must include forged issuer, alias through ctx, borrowed
poll, wrong roles, escaping loan, caller close after success, repeated transfer
and treating zero as refusal. Do not enable the selector before these pass.

## Reproduce current preconditions

Use the trusted Linux R12 checked compiler and provider directory from
[R12.md](R12.md). Only the seven pinned provider files are used.

    python3 -I tests/checked-task/socket-boundary.py "$NEW/profiles/checked-task-v1/rc6-task" "$NEW/profiles/checked-task-v1"

The native scalar control and eight check-only mutations use the private
compiler pass. The independent C fixture wraps poll in the pinned runtime,
binds only 127.0.0.1:0 and sends no packets. It checks readiness, cancellation
after poll, expired deadline and duplicate registration, including pin refusal,
cleared output, successful caller close after return, duplicate close refusal
and three same-slot generation changes. It does not demonstrate transfer,
scheduler cleanup of an admitted socket or an installed v2 selector.
