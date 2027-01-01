# Checked scalar task compiler review

Isolated Linux x64 review based on the [runtime handoff](../checked-task-v1/README.md)
at 15040fd759a1190b1eb8d16e4fded13496e7436e. The provider module bytes, trusted
entry points and RMI1 remain unchanged. This profile is independently rebuilt
and locally anchored for testing. It has no release signature.

## Replay

Start with the authenticated 122-file Linux installation from
[the R12 replay](R12.md), including --with-async-v1. This build deliberately refuses
other compiler receipts even if module bytes match. Use a private directory
outside the SDK and checkout, a trusted checkout, Python 3.11+, GNU tools
and the matching system C toolchain.

```sh
python3 -I tools/stage6/checked-task/install.py "$SDK" "$NEW"
python3 -B tests/checked-task/verify.py "$NEW"
python3 -B tests/async-v1/installed.py "$NEW"
python3 -B tests/stage6-installed-taskloop.py "$NEW"
"$NEW/bin/runelle2" check tests/checked-task/positive.runelle --task-profile checked-task-v1
"$NEW/bin/runelle2" run tests/checked-task/positive.runelle --task-profile checked-task-v1
"$NEW/bin/runelle2" build tests/checked-task/positive.runelle --task-profile checked-task-v1 --emit-exe ./example
```

Use a fresh output path. No selector delegates to the original CLI. For
ordinary run, application arguments behind an explicit -- stay arguments.
Checked build emits only a final executable. Checked run accepts no arguments.
No user compiler, target, runtime, linker options, RMI, object or cache input.

## Compiler and identity

* [install.py](../../tools/stage6/checked-task/install.py) reproduces the
  pinned handoff using the runtime owner's verifier. It checks the complete
  input SDK inventory, source offsets, signatures, RMI records and exports,
  including s6_async_v1.loop_add at byte 2231. It builds the separate native
  compiler, regenerates all three modules and the runtime, and compares their
  bytes to the reviewed pins. The original trusted-callbacks-only provider
  and declaration-only contract are **never** accepted as checked manifests.
* [compiler.py](../../tools/stage6/checked-task/compiler.py) composes the
  [native pass](../../tools/stage6/checked-task/pass.runelle) into the
  pinned rc6 compiler source at installation. Only compiler code is composed.
  The client input goes byte-for-byte to rc6. The pass uses rc6's own token
  stream and interned symbol IDs before ordinary declaration and body lowering.
  The role prefixes are consumed there only in this private mode. No extra
  arena slots. Fixed-offset arena reads share equivalent small helpers in the
  private build. Its compiler runtime is compiled for size. Require identical
  second and third objects and a linked compiler below 393216 bytes.
* The trusted [driver](../../tools/stage6/checked-task/driver.py) embeds
  the exact digest of profiles/checked-task-v1/contract.json outside that
  directory. It verifies the tool and component inventory, stages private
  read-only copies, runs the same native pass in all three modes and binds
  compiler-emitted role names, declaration offsets and direct admission sites
  to the checked signature/effects, source, compiler, target and object. The
  private record also binds the final executable. Link inputs are rechecked
  and never reused. Only the installed driver authorizes checked execution.
  The internal compiler alone has no authority over providers or linking.
  The trust root remains a locally authenticated tool installation, Python
  interpreter and OS toolchain. SHA256SUMS is a receipt, not a signature.

## Closed language slice

Use [positive.runelle](positive.runelle) as the grammar example. Required
order is program, s6_reactor and s6_async_v1 imports, one task_step fn,
one task_cleanup fn and main. User callback names and loan names may vary.
Every top-level definition is checked. Other definitions and wrappers are
rejected, including unreachable ones. No foreign calls, implicit services,
retained loans, helpers, sockets, locks, regions or task_value.

The step can take consecutive task_pc equality branches from zero, each
returning one tail task_yield or task_sleep to the next state. An optional
task_context equality can return a terminal code, then a final return is
required. Zero succeeds, 1 is reserved, larger nonnegative codes fail.
Cleanup optionally compares task_status or task_context and always returns
zero. Only a bare invocation-local Handle is accepted as the receiver.
The first slice accepts signed decimal snapshot literals of magnitude up
to 9223372036854775807, no suffix or arithmetic. It does not admit INT64_MIN.
Source is bounded to 32768 bytes, 1024 forward transitions, 60000 ms per
budget and one group. The helper capacity argument is fixed at one.

Main uses the example's fixed token, scope and status bindings. Check scope
creation, then one to 65 direct admissions with distinct result bindings.
The 65th exercises the existing capacity refusal. Each immediate negative
branch must drain the group, release its token and return. All nonnegative
indices including zero commit cleanup. Optional cancellation is allowed
before the first admission and after each admission. The final success path
must drain before releasing the token. Only scalar copies cross the cut.
Private frame size and synchronous wait disarm remain with the provider.

## What is measured

The frozen eleven unsafe and two malformed inputs are extracted unchanged
from the runtime owner's test and sent only to check. They lack the checked
imports and role declarations, so they fail at the profile boundary.
The old unmarked trusted control also lies outside this syntax. Separate
mutations of the checked positive exercise the inner signature, role, loan,
effect, range and control-flow rules. The legacy ownership.py characterization
continues to describe trusted mode. Do not advertise it as a checked gate.

Nine positive cases exercise installed check/run/build and native replay.
A second, test-only GNU wrapper link counts status reads in the fixed cleanup,
which performs exactly one read, and detects duplicate releases and steps
after cleanup. It verifies no step on pre-dispatch cancellation or zero
deadline, zero drops on pre-admission refusal, and 64 drops for 64 and 65
attempts. This link is never accepted via the driver.

No general async transform, mobile frames, owned Handle transfer, checked
networking or multi-host qualification. Trusted numeric dial and wake
benchmarks were not repeated. Their workload-dependent tradeoffs remain
as reported in the [original evidence](../async-v1/README.md).
