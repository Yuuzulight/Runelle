# Headless SDL2 playback qualification

Run from the checkout root on Linux x64 with Node, /usr/bin/cc and the
installed SDL2 runtime. Tested with SDL 2.32.4 and GCC 14.2.0. The bundled
C helper declares the small Linux x64 SDL2 ABI subset it uses because the
host has no SDL development headers.

```sh
node --test runtime/app/app.test.js experiments/sdl-dummy/profile.test.js experiments/sdl-audio/profile.test.js experiments/sdl-audio/commands.test.js
node experiments/sdl-audio/qualify.js --allow-dummy-audio
```

Only the second command builds a helper and starts SDL. The harness uses
a temporary directory, a minimal environment and bounded subprocess time
and output. Missing dependencies fail the check. No trace, media path,
driver selection or other arguments are accepted. Video permission does
not grant audio permission.

## Profile

The app runtime has no audio command. This experiment uses one synthetic
event per frame, a fixed reducer and an empty view. Each event replaces
state with 128 signed integer samples. The normal app export and replay
checks state hashes, command hashes and counts. The offline encoder also
requires sequential block events starting at zero and rejects samples
outside [-32768,32767]. It accepts trusted in-process traces only.

The private pipe carries RDA1, a one-byte block count from 1 to 8, then
one byte of frame index and 256 bytes of mono S16LE PCM per block.
The maximum packet is 2061 bytes. Before SDL initialization the C helper
requires its own dummy-only argument and independently validates every
sample against the test pattern of signed extrema, zero and a ramp. It
rejects even valid PCM from outside this fixture set.

The helper forces and verifies SDL's dummy audio driver before opening
a playback-only queue at 8000 Hz. No capture device is opened. Format
changes are refused. While paused, each block must increase queue size
by exactly 256 bytes up to 2048 bytes. Playback then drains the queue
within 1000 polls, with a separate five-second process timeout. The
helper pauses, clears, checks, closes and quits before reporting success.
The harness checks four sessions of 1, 8, 3 and 8 blocks plus 13 refusals.

This verifies deterministic submitted bytes and dummy queue behavior.
Queue drain does not establish physical playback, sample timing or output
fidelity. No production app integration, device selection, audio command,
mixer, external media support or synchronization with video is included.

## Internal audio commands

The opt-in harness now records live output through a private command
buffer. No syntax, app command or app trace schema changes. The trusted
host calls `openDummyAudio({allowDummyAudio:true}, consume)` only after
checking the CLI flag. The grant is an explicit host decision, with no
authority inferred from trace data. This is an in-process test interface
for trusted code. Only the host holds submit and close. The producer
receives the frozen writer handle.

- `writer.pcm(frameIndex,samples)` snapshots one plain array of 128 signed
  16-bit mono samples at 8000 Hz. Each command spans 16 ms of sample data.
  Frames run consecutively from zero through at most seven. The fixed
  internal shape is `{op:'pcm',frameIndex,samples}`. The batch represents
  at most 1024 samples, or 2048 PCM bytes once encoded.
- The first write fault discards the batch. Checks run in capacity, frame
  index, block size and sample order. A failed session preserves that
  fault. No partial packet or retry is available.
- `submit(trace)` seals the nonempty batch, independently replays the
  serialized fixture with the existing app runtime and compares the
  complete RDA1 packets. The fixture has one live command per frame.
  Replay checks the event state and reproduces expected samples without
  writing audio. This covers the fixed fixture mapping only.
- After a match the host consumes the session before calling the adapter.
  The adapter borrows a packet synchronously, copies it into the existing
  helper pipe and must return true. The buffer is cleared on return or
  exception. A sink failure cannot be retried. Calling `close()` during
  recording aborts without output. Repeated close is harmless.

The native helper still checks its synthetic allowlist independently.
Ordinary offline tests use in-memory sinks and never start a subprocess.
