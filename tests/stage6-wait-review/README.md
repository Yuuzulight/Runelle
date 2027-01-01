# Wait v1 ownership and installation review

Pinned prototype `da853523eb0327b02d0103f1cad60fe0873aafdd` on #433.
This review uses the [prototype](../stage6-wait-v1/README.md) unmodified.
It excludes the separate numeric and connect experiments. No evidence file
or benchmark changes. No compiler, installer, library or runtime source edits.

## Reproduce on Linux x64

Use a trusted #433 Linux x64 checkout install and its matching runtime object.
Run from the repository root.

```sh
python3 -B tests/stage6-wait-review/review.py "$PREFIX"
python3 -B tests/stage6-wait-review/review.py "$PREFIX" --require-enforcement
```

The first run characterizes gaps. The second is the proposed admission gate
and **currently exits 1**. Use the original replay.py separately for the
poll interleavings, symbol and RMI comparison and cross-emitted objects.

The review copies the installed tools and stdlib under a private temporary
directory, replaces only that copy's application runtime object and taskloop
source, then builds fresh pool, reactor and taskloop interfaces and objects.
It checks the undefined wait reference, exact additional runtime symbol and
linked executable symbol. Installed runelle2 check, run and build plus native
replay use the temporary prefix without --runtime or runtime environment
overrides. The kit is deleted on exit. This proves the installation pairing
on this host. The distributed installer does not offer this variant.

The existing client exercises worker progress and stale socket rejection.
The new fixed loopback fixture transfers a freshly bound socket as context.
The caller closes only on refusal. The registered cleanup closes on terminal
paths, including before the first step. Each close must succeed. Compare the
following pairs of cleanup status (99 denotes caller release) and group status.
Every trial checks the initial live vheap count after teardown.

| Case | Release | Group |
| --- | ---: | ---: |
| Writable socket | 0 | 0 |
| Already cancelled at admission | 99 | 0 |
| Cancelled after admission | -1 | -1 |
| Zero child deadline | -2 | -2 |
| Invalid interest 4, trusted runtime refusal control | -3 | -3 |

## Compiler acceptance boundary

No preprocessor is used. Each probe goes directly to installed runelle2
check against freshly generated interfaces. No negative probe is linked
or executed. On #433 the valid control succeeds, missing callback and missing
budget each exit 2, and **all eleven** of the following proposed refusals
currently succeed. A successful diagnostic run is not a safety qualification.

| Currently accepted | Required enforcement in an opt-in checked profile |
| --- | --- |
| Wrong step arity, wrong step parameter, wrong cleanup arity, wrong helper signature | Resolve exact function identity before conversion to a word. Require step and cleanup fn(Handle) -> i64 and helper fn(i64,Handle,i64) -> i64 with role-specific effects. Refuse indirect and unresolved callees. RMI1 alone cannot supply that proof. |
| Frame converted to an integer result, frame freed, frame sent to helper | Treat the frame as a generative, invocation-local loan. Permit only approved accessors and tail transitions. Track provenance through aliases, aggregates, calls and casts. Helpers receive copied scalars or separately proved owned data, never frame loans. |
| Bare 1, two transitions, cleanup yields | Check every reachable exit and callee. Step returns terminal success/application error or one tail transition. Validate masks, budgets and resume states. Cleanup is nonblocking, infallible and cannot re-enter the loop. No outstanding TLS region, service undo, network budget, tether or lock may span a callback return. |
| Caller frees context after accepted transfer and cleanup also frees it | Require explicit context ownership and matching drop identity. Negative admission preserves the caller release. All nonnegative indices including zero consume it. Reject ambiguous control-flow joins, duplicate moves, retained aliases and unaudited helpers. |

Keep #433's trusted callbacks separate. For example its original clients
sometimes share a context and count completions rather than transfer a
unique context. An i64 or function name cannot certify either convention.
A checked profile needs dedicated typed declarations or compiler-known
operations and versioned effect metadata bound to the actual linked module.
Until agreed, reject unknown imports in that profile. Do not infer safety
from a library basename, an unchanged RMI or a source filter.

## Runtime and release handoff

* The synchronous call boundary is sufficient disarm for this version.
  The owner alone owns 1536 bytes of scratch. Poll holds each checked socket
  through result publication, then releases the acquired prefix. Slot 13 of
  each 112-byte frame is cleared on each arm. Registration and result copying
  traverse the same frame order with no intervening callback. The owner
  rechecks cancellation, expiry and positive readiness using the original
  token after intervening callbacks. Pins do **not** cover the whole park.
  Require one logical socket owner through terminal cleanup, with no concurrent
  close, reuse or competing read. Helpers must publish before frame reclamation.
* A wait failure is batch-wide. The rotating visit order can attribute it
  to another parked task. Preserve that distinction from a per-task error.
  Never consume output on failure. Bad vheap provenance can trap. Keep rows
  private and reject an active network budget. A bounded poll slice does not
  provide immediate cancellation wake or a hard scheduling deadline.
* If a registration ever outlives return, require a retained group/frame
  generation and arm epoch, consuming disarm acknowledgement, wrap retirement
  and cancellation wake before that variant ships. Do not reuse v1 for it.
* Runtime and release owners should agree on one explicit kit variant with
  the paired runtime and library source, target-bound inventory and fresh
  object cache key. The old and patched module have **identical RMI bytes**.
  A stale object can silently retain the fallback. Verify the undefined
  reference, runtime export and final linked symbol in installation tests.
  Keep ordinary #433 available. Require real host execution elsewhere.
* Before any shared edits, agree on trusted versus checked import identity,
  ownership transfer mode, error attribution and scheduler cancellation
  semantics. The strict test is a minimum denial corpus. Future gates also
  need accepted typed transfer examples, interprocedural alias and TLS tests,
  branch-sensitive cleanup, linked identity substitution controls, and real
  compiler diagnostics for each refusal.
