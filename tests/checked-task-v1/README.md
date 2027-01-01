# Linux x64 runtime handoff for checked-task-v1

**Blocked for checked use.** The opt-in trusted SDK from
`85e76c7c8e90ff084c2fcd30844c3a408af514c8` installed with `--with-async-v1`
has `runelle.async-v1.provider.1` admission `trusted-callbacks-only` and
`runelle.async-v1.checked.1` status `declaration-only`. Leave both immutable.
The proposed selector `--task-profile checked-task-v1` must select
`scalar-snapshot-v1` consistently in check, build and run. Today check and
build reject it after the source path. **Run forwards both tokens as application
arguments** before any explicit separator. The trusted argv sentinel returns
35 without and 37 with them. Reserve the option before argument forwarding,
preserve explicit `--` passthrough and require checked provider authorization
before executing any checked program.

## Agreed runtime boundary

`linux-bindings.json` records the installed source byte offsets of export
declarations, signatures, RMI1 rows and excluded symbols for both modules.
`s6_async_v1.loop_add` at offset 2231 takes a scope, two distinct local
`fn(Handle) -> i64` definitions, copied resource-free i64 and budget in ms.
The two u64 slots in RMI1 erase identity. Bind the direct site and each
declared role by source digest and definition offset before erasure. Require
type and effect proof even for unused definitions. Refuse indirect calls,
role swaps, frame escape, aliasing, foreign effects and unproved callees.
`direct.runelle` is a trusted execution control. Compiler role syntax remains
with the compiler owner.

* Step has an invocation-exclusive frame loan. Read only task_pc and
  task_context. Return 0, an error >=2 or one direct tail task_yield or
  task_sleep with bounded forward state. Cleanup reads only task_status and
  task_context and returns 0. No task_value, helper, socket, region, lock,
  undo, network budget or live-resource transfer.
* Owners use loop_new, loop_add, loop_run and s6_reactor cancel_new, cancel,
  cancel_free. Up to 64 tasks, budgets 0 through 60000 ms. Track both edges
  per admission. Negative retains caller obligations. Every nonnegative
  result including **zero** commits one scope cleanup even before first step.
  Drain the scope before freeing the borrowed cancellation token.
* synchronous-disarm-v1 retains no registration. Pin through publication,
  revalidate generation and disarm synchronously. Preserve priority of
  latched error, cancellation, clock failure, deadline and readiness.
  Frame/scope/scratch sizes 136/576/1536 bytes are private. Trusted helper
  wake copies precede publication and pool shutdown precedes wake close.
  Linux eventfd and numeric sockets remain separate trusted paths.

## Replay

Use the exact reference SDK as SDK and optionally the older installed
341def5b1313451fdfe8ff73545d248a80f4fbda kit as OLD. The latter supplies
only data for the stale-object refusal. Run from the repository root.

```sh
python3 -B tests/checked-task-v1/bindings.py "$SDK" | cmp - tests/checked-task-v1/linux-bindings.json
python3 -B tests/checked-task-v1/runtime.py "$SDK" "$OLD"
python3 -B tests/async-v1/installed.py "$SDK"
python3 -B tests/stage6-installed-taskloop.py "$SDK"
python3 -B tests/async-v1/ownership.py "$SDK"
```

The runtime replay expects the historical gaps, including the check-only
role swap. The last independent strict command must still exit 1 here.
All eleven unsafe cases check successfully and both malformed controls
are rejected. Never build or run those probes.

The pinned SHA256SUMS file anchors the 14 provider inputs plus bin/runelle2.
The replay verifies those inputs in private read-only staging, checks symbol
presence and replays trusted clients. It does not authenticate distribution
or authorize links. The coordinator kit with provider digest
`1be78f3c4599d9be8592e9045f326629a050baaad151db70f35625a00b7899d8`
differs at bin/rc6 and bin/rc6_3 only. Keep its receipts separate.

Promotion requires independent checked SDK authorization covering target,
CLI, compilers, contract, provider, caller proof and exact emitted and linked
bytes. Partition caches by these identities, revalidate before linking and
reject raw metadata, link or runtime overrides. Require installed checked
positives, precise refusals, admission and cleanup controls, bootstrap,
strict size and four native host ABI checks. No checked execution is claimed.
