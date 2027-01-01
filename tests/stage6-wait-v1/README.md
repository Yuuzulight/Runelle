# Wait set v1 review

Base #433 at `f202449619752f04938f724a7bdb8deec9827b70`. Nothing here is
installed or enabled by default. Run from this checkout against a trusted
Linux x64 #433 installation with Git, Python 3, GNU ld and C11 cc available.

```sh
python3 -B tests/stage6-wait-v1/replay.py "$PREFIX"
python3 -B tests/stage6-installed-taskloop.py "$PREFIX"
```

The first command pins the runtime and installed source bytes, applies the
candidate scheduler patch in a temporary directory, and supplies the private
runtime object through installed runelle2's explicit --runtime option.
It checks global symbol delta and exact RMI bytes, generates four scheduler
object formats, and executes only Linux x64. The second exercises the
unchanged fallback. No package inventory, compiler or shared runtime edits.

## Private proposal for runtime, admission and release owners

`r6_net_wait_v1(rows: Handle, count: i64, limit_ns: i64, cancel: Handle) -> i64`
is the sole wait-set addition. The owner exclusively retains a 1536-byte
vheap buffer. Each of the first 1–64 native i64 triples holds a generational
socket token, interest (1 read, 2 write, 3 both), and returned event bits
(1 read, 2 write, 4 hangup, 8 error). Ignore all outputs on failure and
unused rows. Return the count of ready rows, 0 for no event, -1 cancelled,
-3 invalid registration or wait failure. Bad vheap provenance still traps.
Reject duplicate sockets, stale tokens, invalid masks and active network
budgets. No raw descriptors, callbacks or addresses cross this interface.

A pass samples all parked sockets together via POSIX poll or WSAPoll. Zero
limit probes. An idle owner supplies the earliest absolute monotonic timer or
deadline. A wait is capped at 5 ms, reduced to 1 ms with helper work pending.
No sockets retains the 1 ms idle sleep. Interrupted waits return for another
pass. Cancellation is checked before and after registration and after poll.
A deadline suppresses late readiness. Recheck cancellation and task expiry
at dispatch and validate positive events again with the original token after
intervening callbacks. This costs one extra zero-time poll per ready socket.
The owner may observe scheduling jitter. There is no immediate cancel wakeup.

## Ownership boundary

Aligned for review with the constraints in 92959b8 and e542d11. One serialized
pass owns the frame list. All pins are acquired before poll and held until
outputs are published. Close refuses pins. Every exit releases the entire
acquired prefix. Return acknowledges disarm. No queued ticket or retained OS
registration survives the call. Scratch bits are cleared before every arm.
Only the owner may close a socket. No real concurrent callbacks, migration,
foreign pointer captures or shared reader are authorized. The stale-socket
negative deliberately replaces a resource between callbacks to exercise refusal.

The explicit scope remains flat, cooperative and trusted. The admission pass
still excludes sockets. Require checked identities, balanced thread-local
state, resource transfer and agreed cancellation wake before general admission.
Persistent or cross-owner delivery would require retained owner, slot,
generation and epoch identities, retirement before wrap and a drain barrier.
Those semantics are unavailable here. Keep the frozen fallback separate.

## Evidence and limits

The Linux fixture wraps poll only in the C test executable to force a second
thread to request cancellation and close while pins are live. It checks real
64-wide polling, multiple ready rows, partial failure cleanup, interrupted
and failed poll, stale cancellation, and actual reuse of a descriptor and
socket slot under a new generation. Runelle covers cancellation after wake,
generation replacement, inherited timeout and producer progress with the sole
helper occupied. Both clients require exact cleanup counts and return to the
entry live handle count. These are functional tests, with no throughput claim.
