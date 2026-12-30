# Two checked jobs and an optional independent recovery

The [application source](../sdl-completion/notify.runelle) uses the two
existing host operations. The job body makes the authorization boundary visible.

```runelle
  await window.cue(Completion)?
  let summary = await receipt.read(max = 32B)?
  return Ok(move summary)
```

The [checker](../../runelle/check.js) consumes one job and requires the
end of input after its closing brace. A second declaration fails with
Syntax. Two cues inside one job would share authorization and violate the
[one-use host](../sdl-completion/host.js) contract. The reference host
therefore starts a fresh CLI process for each checked invocation of this
one source file. It accepts no other program, device, media or import.

## Try the example

The stock checker accepts the source. Ordinary run must report Denied.
The tests exercise the plan, receipt validation and runner accounting
without SDL.

```sh
node cli.js check experiments/sdl-completion/notify.runelle
node cli.js run experiments/sdl-completion/notify.runelle
node --test experiments/sdl-sequence/sequence.test.js
```

Follow the [SDL2 prerequisites](../SDL2.md) on Linux x64. This first
command explicitly authorizes one dummy completion. The second invocation
within the pair uses stock run with its ordinary read-only authorization.

```sh
node experiments/sdl-sequence/run.js \
  --first --allow-dummy-video --allow-dummy-audio --allow-synthetic-events \
  --second --deny
```

Here the second job is separately authorized and cancelled at the native
checkpoint. The final group explicitly requests one fresh success.

```sh
node experiments/sdl-sequence/run.js \
  --first --allow-dummy-video --allow-dummy-audio --allow-synthetic-events \
  --second --cancel --allow-dummy-video --allow-dummy-audio --allow-synthetic-events \
  --recover --allow-dummy-video --allow-dummy-audio --allow-synthetic-events
```

Expected output follows.

```jsonl
{"job":"first","calls":2,"receipt":"1024 1 768 256"}
{"job":"second","calls":1,"fault":"Cancelled CooperativeCancel"}
{"job":"recovery","calls":2,"receipt":"1024 1 768 256"}
```

Replace only --cancel with --timeout or --failure to exercise cooperative
timeout or the injected lost-close fault. Omit the entire --recover group
to stop after two jobs. No flags carry over. The host validates all slots
before launch and rejects a fourth. An expected fault is part of a
successful demonstration. Any unexpected exit, signal, receipt on error,
cleanup failure or forced stop fails the command and vetoes later work.

## Bounds and isolation

The checked job reserves eight seconds, 32 live text bytes, two host
calls and zero comparison tokens. Host jobs have no separate instruction
fuel field. Authorization denial dispatches zero calls. A failed cue
uses one and never reads. Success uses both. The maximum tested path
uses five calls across three independent jobs. No unused budget carries
over. The JSON call counts reflect the verified outcomes. Stock Denied
has no metrics in its CLI output, so the zero-call rule is also tested
with the interpreter ledger. Offline tests check zero charged bytes
after drain and reject stale output and excess calls.

Each authorized job runs the unchanged [cooperative CLI](../sdl-cooperative/README.md).
It owns its private build directory, native child, shutdown protocol,
receipt and runner. The sequence waits for exit before advancing and
matches stdout and stderr byte for byte. Identical successful receipts
come from fixed synthetic data. A prior receipt cannot supply the next
job's read. The parent sets a 25-second SIGINT watchdog and a 4 KiB
per-stream limit on each CLI. SIGINT requests shutdown and does not
guarantee a hard wall-clock bound. Forced termination is never accepted
as proof of cleanup.

Verified on Linux x64 with Debian libsdl2-2.0-0 2.32.4+dfsg-1 matching
the installed manifest and [recorded digest](../sdl-shared/README.md).
The include tree matched the pinned archive. Only synthetic events and
dummy drivers were exercised. No physical devices or OS input were tested.
