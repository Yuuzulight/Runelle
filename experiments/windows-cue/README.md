# Windows cancellation transport for one synthetic cue

**Design only.** No Windows runner was available. No implementation,
Windows execution or SDL qualification is claimed. This is a test of
one owned child, separate from the [frozen SDL demo](../sdl-demo/README.md).
It preserves the decision and exit meanings of the [Linux checkpoint](../sdl-cooperative/control.h).
It needs no SDL, physical device, network service or compiler.

## Permission and isolation

Use a verified Windows x64 Node installation and a reviewed, fixed JS
fixture shipped beside its host. The only proposed opt-in is one
synthetic cue and one enumerated test case. Accept no executable, script
path, PID, command, input file, environment override or arbitrary data.
A check of consent is repeatable. Dispatch is single-use.

1. Validate the exact case, fixed job identity and explicit consent before
   spawning. A pre-aborted request starts nothing. Bind a fresh immutable
   job object to its own closure. Reject a different object, even with
   identical values. Mark the permit spent synchronously before launch.
   Never reset it on launch failure, cancellation, timeout or success.
2. Spawn only the current trusted Node executable with the absolute path
   of the bundled fixture and a fixed case literal. Disable shell and
   detachment. Use fresh piped stdin, stdout and stderr only. No extra
   descriptor, IPC channel, inherited console, environment-based permission,
   NODE_OPTIONS or NODE_PATH. Use an explicit Windows environment allowlist
   limited to necessary OS values such as SystemRoot. The child never
   launches another process.
3. Own the returned child object only. No lookup by PID, process-tree
   operations, console-wide signals or inspection of unrelated handles.
   Verify isolation with an inert parent-only environment sentinel and
   a test-only parent-owned pipe. No grant or sentinel may appear in the
   fixture. Do not infer OS-wide handle isolation from a JS test.

## Wire contract

Use binary Node streams with no encoding, line processing or console logs.
The parent writes exactly one decision byte to stdin and ends it. The
child writes control bytes only to stdout. The parent buffers at most
three bytes, parses incrementally across arbitrary chunk boundaries and
rejects extra, missing, unknown or reordered bytes. Any stderr byte,
stream error or unexpected EOF invalidates success. No pipe carries a
permission, receipt or application payload.

The fixture owns a 32-byte Uint8Array filled with 0x5a, a logical queue
of 32 bytes and one pending timer. After allocation it emits R (ready).
The first parent stop request wins. Before readiness, latch the decision
and start the grace timer immediately. On R send the latched C (cancel)
or T (timeout), otherwise G (go) unless the case deliberately waits.
Read the command through EOF and require exactly one byte. Echo the
accepted byte to acknowledge it. Acknowledgment alone proves no cleanup.

On G, check the 32 bytes and consume the queue. On C or T, verify all 32
bytes remain queued. In a common cleanup path cancel the timer, empty the
queue, zero and check the buffer, release references and remove listeners.
Only after those checks write D (done), flush stdout, set the matching
exit code and let the event loop drain. A cleanup fault omits D and
returns 5. Malformed control or no decision within 2500 ms of readiness
returns 11 after cleanup, without D. Never print a receipt from the child.

| Required parent decision | Complete stdout | Exit | Host outcome | Receipt |
|---|---|---:|---|---|
| G, no stop or revocation | RGD | 0 | Completed | synthetic-ok |
| C | RCD | 9 | CooperativeCancel | none |
| T | RTD | 10 | CooperativeTimeout | none |
| Any, cleanup failed | no D | 5 | CleanupFailed | none |
| Stop after G, otherwise clean | RGD | 0 | LateStop | none |
| Malformed sequence or inconsistent exit | any | any | ProtocolFailure | none |

The receipt is a private test constant. It grants no capability. Publish
it only after normal child close, exact transcript, expected exit, closed
streams, cleared timers, released listeners and a final synchronous
consent, cancellation and deadline check. Keep that check and publication
in the same turn. Discard it if cancellation wins before publication.
An eventual Runelle adapter would expose it once via a separately
authorized read. A runner fault may settle before child close. Wait for
the adapter to drain before releasing its lease.

## Time limits and force

Use an absolute monotonic clock from immediately before spawn. Allow
4000 ms for normal closure. For the timeout test, move the deadline to
the earlier of that limit and 50 ms after R. Recheck time at every
transition, including close. A stop after G sends no second byte. Allow
1000 ms from first stop for closure. Protocol failure also starts a
bounded teardown and permanently disables the receipt.

If still live, request termination once through the owned child object.
A Windows kill request is never a cooperative message. Record Forced
only when an outstanding termination request is followed by observed
abnormal termination and close. A racing normal exit is inconclusive.
If termination fails, child death cannot be confirmed, or streams remain
open after a further 1000 ms, report UnverifiedStop, withhold the receipt,
quarantine the lease and block retries. Keep observing only that child
for closure. A watchdog bounds the decision, not OS resource reclamation.
No timeout or forced outcome counts as verified cleanup.

## Acceptance on a future authorized Windows host

Record Windows build, Node version, architecture and package provenance.
Use one explicit authorization per attempted job. Capture only case,
elapsed time, decision, hex transcript, exit/close events, cleanup state
and receipt presence. Require the following before considering a port.

- Refuse missing, wrong, copied, reused and simultaneous second grants.
  Check no launch on invalid input and zero permission inheritance.
- Match RGD, RCD and RTD and verify pre-ready cancellation. Split and
  coalesce the reply bytes. Stop after G and just before receipt release.
- Inject wrong echo, duplicate R, missing D, extra byte, stderr, early
  exit, mismatched status, cleanup failure and closed stdin. No receipt.
- Hold the fixture past grace. Distinguish observed force from unknown
  termination. Simulate failed termination with a test double only.
- After each confirmed closure, require zero owned timers, pipe listeners
  and pending callbacks. Confirm replay denial, then a separately granted
  fresh success. Never start recovery after an unverified stop.

**Remaining boundary.** This design reserves stdin and stdout for control.
The SDL helpers already use those streams for binary data. A later native
port needs separately reviewed framing or dedicated Windows pipe handles,
binary mode and real target validation. A synthetic Node pass alone would
not establish native handle transport or any display or audio behavior.
