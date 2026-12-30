# Bind one Runelle layout result to one dummy notification

[layout.runelle](layout.runelle) computes a WindowSize record from an
orientation and a short edge. The pure program has no host permission.
The reference host checks its detached result before accepting separate
consent for exactly those dimensions. It launches only the [fixed #300
experiment](../sdl-dimensions/README.md) with one checked notification.

## Run it

Follow the [Linux SDL2 prerequisites](../SDL2.md). From the root, approve
a portrait layout with a 24-pixel short edge and a 48-pixel long edge.

```sh
node experiments/sdl-payload/run.js portrait 24 \
  --allow-dummy-video --allow-dummy-audio --allow-synthetic-events --allow-size 24x48
```

Expected stdout is `24x48 1024 1 768 256` followed by a newline. Changing
only portrait to landscape fails Denied before launching a child. To
authorize that layout explicitly, run the following.

```sh
node experiments/sdl-payload/run.js landscape 24 \
  --allow-dummy-video --allow-dummy-audio --allow-synthetic-events --allow-size 48x24
```

Append one of --cancel, --timeout, --failure or --cleanup-failure to
exercise the existing checkpoint and failure cases. Each must exit
nonzero without a receipt. Run the offline checks separately.

```sh
node --test experiments/sdl-payload/binding.test.js
```

## Binding and limits

1. The host supplies two bytes to [runResult](../../RESULTS.md). Axis 0
   means portrait and 1 means landscape. The short edge must be 16–32.
   The program doubles it for the other edge. Invalid inputs yield a
   rejected zero size. The host checks the nominal type, exact fields,
   frozen detached representation, integer bounds and orientation.
   This uses the pure interpreter's 10,000 fuel limit.
2. A fresh frozen proposal owns the record and optional test mode.
   All three grants and the independently supplied canonical WxH must
   match before issuing one permit. A failed check leaves the proposal
   eligible for correction. A copied object or another proposal with
   equal dimensions cannot spend the permit.
3. Dispatch consumes the permit synchronously before spawning the fixed
   launcher. Failure never restores it. The trusted parent serializes
   only the two validated numbers, grants and fixed optional test mode.
   No arbitrary source, executable, device or callback is accepted.
   This is a local one-use rule inside a trusted host. A separate CLI
   invocation represents a new explicit authorization.
4. The child revalidates the dimensions and uses the existing one-cue,
   one-read job. Native size readback and counts are checked after SDL
   shutdown. The parent requires a clean process exit, empty stderr and
   an exact size and count line before printing. The job itself reads
   only the counts. The parent caps output at 4 KiB per stream and
   requests interruption after 25 seconds. SIGINT is a watchdog, not a
   hard deadline. Forced termination never proves graceful cleanup.

## Why this is a reference host

The stock pure CLI requires a scalar root and reports ScalarRoot on
layout.runelle. The experimental launcher uses the existing detached
record API instead. The stock checker accepts [notify.runelle](../sdl-completion/notify.runelle),
but stock run denies its cue. The [job checker](../../runelle/check.js)
accepts only Completion as that argument. The [callback schema](../../runelle/index.d.ts)
takes a literal and a cancellation/budget request. Authorization sees
only the operation name, and the runner rechecks it before and after
calls. Consuming consent inside that repeated check would break it.

A future direct binding would need a separately reviewed capability
schema with an immutable bounded argument, checker and runtime agreement
on its type, and authorization over the exact job, operation and value.
Separate repeatable permission checks from single-use dispatch. Preserve
revocation, drain and verified receipt rules. This prototype adds no
language syntax or capability. It keeps the two sources separate.

Verified with Node 24.22.3 on Linux x64. Debian libsdl2-2.0-0
2.32.4+dfsg-1 matched the installed manifest and [recorded digest](../sdl-shared/README.md).
The headers matched the pinned archive. Native dummy runs covered both
orientations, short edges 16 and 32, cancellation, timeout, lost close,
cleanup failure and fresh success. No real devices or OS input were used.
