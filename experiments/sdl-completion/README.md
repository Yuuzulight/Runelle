# A Runelle completion cue backed by one dummy SDL session

[notify.runelle](notify.runelle) uses the existing checked host-job grammar.
It awaits one completion notification, reads the resulting private text
and moves that value into its result. The embedded interpreter dispatches
both calls. No parser, standard CLI or runtime changes are needed.

## Reproduce

From the repository root, the standard checker accepts this job. The
ordinary runner grants only read, so the second command must fail with
Denied. The offline tests use callback doubles and no SDL.

```sh
node cli.js check experiments/sdl-completion/notify.runelle
node cli.js run experiments/sdl-completion/notify.runelle
node --test experiments/sdl-completion/host.test.js
```

On Linux x64 follow the [SDL prerequisites](../SDL2.md). These commands
give the trusted experiment host separate permission for dummy video,
dummy playback and synthetic events, in that order.

```sh
node experiments/sdl-completion/run.js --allow-dummy-video --allow-dummy-audio --allow-synthetic-events
node experiments/sdl-completion/run.js --allow-dummy-video --allow-dummy-audio --allow-synthetic-events --verify-failures
```

Each successful job returns `1024 1 768 256`. The numbers are accepted
audio bytes, refused writes, drained bytes and discarded bytes. The host
publishes that receipt only on clean exit, empty stderr and an exact byte
match. It comes from the checked read after the cue. The CLI accepts no
alternate source, executable, imports, device, payload or file path.

## Ownership and limits

The checked shape must be one cue followed by one 32-byte read whose
value is returned. The host uses createRunner with explicit cue and read
authorization. Each job gets private receipt storage, two calls, zero
tokens, 32 live text bytes and eight seconds. Revocation can suppress
the result even after dispatch. It cannot undo an already delivered cue.

The launcher compiles the [unchanged #287 helper](../sdl-shared/README.md)
before running the job. Each compiler process gets 15 seconds and 16 KiB
per stream outside the job budget. Only the cue callback starts the helper,
with five seconds and 1 KiB per stream. The helper owns both subsystems,
all window IDs and audio buffers, including resize, delayed close, queue
pressure, audio restart and shutdown. No pointer or device handle crosses
the process boundary. The host waits for runner drain before removing
the temporary directory.

The optional verification runs two additional checked jobs with the
helper's lost-audio and lost-close builds. Native exits 7 and 8 must
produce no output and become Unavailable before the read. A third job
cancels just after launch, then a fresh normal job must succeed.
Cancellation and timeout use SIGKILL for process containment. They do
not prove graceful SDL shutdown. Normal and injected error exits use
the helper's own cleanup checks.

## Scope

The [existing host operations](../../runelle/index.d.ts) expose a fixed
Completion argument and boolean acknowledgement. The source can trigger
this host-defined session and obtain a receipt. It cannot schedule a
resize, select audio samples or close an individual window. Direct
control would require a separately reviewed typed operation and ownership
contract. This experiment does not encode commands in private text.

Verified on Linux x64 with Node 24.22.3, GCC 14.2.0 and Debian amd64
libsdl2-2.0-0 2.32.4+dfsg-1. The library matched the package manifest
and the SHA-256 recorded in #287. The headers matched the pinned source
archive. No hardware, OS input delivery, macOS, Windows, AOT or Wasm
execution was tested.
