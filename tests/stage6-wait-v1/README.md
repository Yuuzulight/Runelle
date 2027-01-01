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

## Independent numeric TCP candidate

The optional `connect.c` object includes the private wait set and two more
review-only symbols. No DNS admission is attempted for numeric inputs.
`r6_tcp_start_numeric_v1(host: Handle, port: i64) -> Handle` accepts only
a numeric IPv4 or IPv6 literal and a nonzero port. It configures a
non-inheritable nonblocking socket before connect. Return zero on refusal.
Publish every nonzero token to owner cleanup **before** requesting writable
readiness. Even an immediate connection must use the completion transition.

`r6_tcp_finish_v1(token: Handle) -> i64` claims a pending token exclusively.
A zero result requires another writable arm. A 1 promotes the token to a
stream after readiness, SO_ERROR and peer checks. A -1 means stop using the
token and close it. Never repeat completion after promotion or failure.
Only the owner can finish or close. The pending token cannot send or receive
as a stream. The task loop checks cancellation and deadline around steps.
Keep network budgets balanced. Neither dial operation accepts an active
thread-local network scope. Closing on cancellation is required even if
the OS has already completed the handshake.

The Linux saturation fixture uses a linker wrapper to hold eight real
resolver jobs before any name-service traffic. The ninth scoped #433 numeric
connect returns zero while the scope ends without timeout. The new numeric
path connects and transfers bytes on the same local listener before release
of the eight workers. It also checks refusal on a bound non-listening port,
pending close, stale finish and slot accounting. The installed client adds
16 completed dials and four cancelled before promotion, checking per-socket
cleanup. Only IPv4 loopback executed. This does not implement asynchronous
hostname resolution or change existing eight-slot admission.

Baseline 35c34ddc uses scoped numeric #433 connects in both clients.
The synthetic saturation result is a possible explanation for an exit 2,
not a diagnosis of the historical failures. Preserve all diagnostic samples.
Trace the exact failed operation and resolver occupancy before any strict
rerun. Coordinate equivalent numeric-address handling for the synchronous
control, keep cancellation, protocol, checksum and timing work intact, and
report any control changes separately. No benchmark is executed here.
