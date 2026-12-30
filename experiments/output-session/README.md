# One-shot headless output session

Native builds require [SDL2 2.32.4 headers](../SDL2.md).

The trusted experimental host coordinates two separate native SDL2
dummy helpers. Nothing in the public runtime imports this directory.
From the repository root, run the offline tests and the opt-in Linux
x64 qualification separately.

```sh
node --test runtime/app/app.test.js experiments/sdl-dummy/profile.test.js experiments/sdl-dummy/tiles.test.js experiments/sdl-audio/profile.test.js experiments/sdl-audio/commands.test.js experiments/output-session/session.test.js
node experiments/output-session/qualify.js --allow-dummy-video --allow-dummy-audio
```

Supply either flag alone to test one output. Missing, repeated and unknown
flags fail before building anything. The CLI accepts no external input.
It uses the system C compiler and installed SDL2 library. It compiles only
the selected bundled helpers in one private temporary directory per
session and removes it on close. Each child owns and shuts down its own
SDL subsystem. The native run checks three-frame and eight-frame batches
against live RGB pixels and exact queued byte counts.

## Internal host contract

- `openOutput(grant,adapter)` snapshots the two independent own boolean
  grants `allowDummyVideo` and `allowDummyAudio`. A successful open
  transfers ownership of adapter cleanup. The adapter provides synchronous
  `close()` and a method for each granted output, `video(packet)` or
  `audio(packet)`. Only an audio grant exposes the PCM producer handle
  `session.writer`. This API assumes trusted local traces and host code.
- `session.submit(videoTrace,audioTrace)` takes exactly the selected
  traces, with undefined for a disabled output. The two traces are paired
  by zero-based frame index. Each frame has one sequential draw event and
  one block event when both are enabled. The video replay checks command
  hashes, bounds and event order. The audio session checks live samples
  against replay. A separate comparison with the fixed synthetic pattern
  ensures unsupported PCM fails before video starts.
- Each session permits 1–8 frames, up to 32 opaque rectangles per 64 by
  48 frame and one 128-sample mono S16LE block at 8000 Hz per audio frame.
  The [video](../sdl-dummy/README.md) and [audio](../sdl-audio/README.md)
  packet caps are 1805 and 2061 bytes. No files or user media enter replay.
- After full preflight the host sends the entire video batch, then the
  entire audio batch. Each method borrows its buffer synchronously and
  must return true. A video failure suppresses audio. An audio failure
  cannot undo completed video. Neither method is retried. The host clears
  packet buffers and invokes cleanup once, retaining the first fault even
  if cleanup fails. Early close cancels recording. Once submission starts,
  reentrant close has no effect and resubmission fails.
- Offline tests inject refusals and throws into each adapter phase.
  The native harness uses the existing dummy drivers with no visible
  display or audio capture. This does not verify simultaneous rendering,
  clock alignment, physical playback or real devices. The two independent
  traces have no shared public session identity. A production integration
  would need a reviewed audio command schema, shared timeline, explicit
  host permissions and a policy for partial delivery.

## Additional video profile

Video-enabled runs also exercise [RGBA upload](../sdl-dummy/README.md#rgba-tile-upload)
in separate three-frame and eight-frame sessions. The RDV2 packet cap is
10029 bytes. Audio-only runs do not create a video adapter or texture.
The original RDV1 and audio profiles and their limits remain unchanged.

## Manual target qualification still required

The current helper always selects dummy drivers. A visible backend requires
a separate reviewed implementation. Do not change driver environment values
to try to qualify a physical device with this harness.

1. Obtain approval for a dedicated test host and the exact output being
   tested. Record the full Git commit, OS, CPU, compiler, SDL runtime and
   driver versions, renderer, display scale, and output configuration.
   Start with audio disabled. Keep input capture and networking disabled.
2. On each target, first run the offline tests and both original dummy
   harnesses. Then run the combined harness with each grant alone and
   together. Require full pixel equality and one cleanup per session.
   Verify [official SDL headers](../SDL2.md) and the target ABI. Recheck byte order, pitch and renderer output dimensions.
3. For an explicitly approved display test, use the same generated fixtures
   at 64 by 48 logical pixels, unscaled or integer nearest-neighbor scaled.
   Compare every pre-present readback byte to the independent CPU oracle
   and separately inspect visible channel order, transparent holes, last
   row and column, frame clearing and order. Verify close during rendering,
   renderer loss, repeated startup and shutdown, and no residual resources.
4. Audio requires independent approval and a separately reviewed,
   level-limited test signal and output path. Never route the full-scale
   dummy stress pattern to speakers. Verify negotiated format, bounded
   queue and drain, interruption, failure and shutdown without recording
   or microphone access. Any timing or synchronization claim also requires
   a defined clock, tolerance and measured results on that target.
5. Keep a per-target pass/fail record including refusals and cleanup.
   Missing approval, missing drivers or untested delivery remain pending.
