# Headless SDL2 playback qualification

Run from the checkout root on Linux x64 with Node, /usr/bin/cc and the
installed SDL2 runtime. Tested with SDL 2.32.4 and GCC 14.2.0. The bundled
C helper declares the small Linux x64 SDL2 ABI subset it uses because the
host has no SDL development headers.

```sh
node --test runtime/app/app.test.js runtime/wav/wav.test.js runtime/wav/pcm16.test.js experiments/sdl-audio/profile.test.js experiments/sdl-audio/commands.test.js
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

## Explicit 44.1 and 48 kHz PCM16 qualification

This isolated candidate starts at #247 commit
`83d36e1d838fb23539e50c03c87f3c5a0be7b980` and includes the audio subset
of #232 at `f1ba06f07c8c2fd14bf117022e48af463dcb700e`. Its original
RDA1 JavaScript harness, replay profile, command buffer and tests are
unchanged. The C helper shares one negotiation, queue and cleanup path
between RDA1 and an additional synthetic-only PCM16 mode. Neither entry
accepts the other's packets. No video or event code is required.

```sh
node experiments/sdl-audio/qualify-pcm16.js --allow-dummy-audio
```

This separate command requires the same Linux x64 dependencies and
explicit grant. The helper receives only a fixed argument and a bounded
binary pipe from the harness. No public media input or driver argument is
accepted. It forces and checks the dummy driver before opening a single
playback queue. The host builds three temporary executables, limits each
compiler invocation to 15 seconds and each helper to five seconds, and
removes the temporary directory on success or failure.

- JS generates nonmusical signed edge probes and a deterministic integer
  ramp. Stereo uses the bitwise complement on the right. The offline
  encoder and decoder must reproduce every sample and every file byte.
- The PCM16 helper independently checks the canonical 44-byte header,
  format, exact length, channel order and all words before SDL starts.
  It accepts only 441 or 480 frames (10 ms at the specified rate) or
  8,192 frames, mono or stereo. The file cap is 32,812 bytes. The queue
  cap is 32,768 bytes. No header bytes enter the queue.
- Format changes are disabled. The obtained rate, S16LE format, channels,
  128-frame buffer and byte size must match. While paused, each write
  increases queued bytes by exactly the number of frames times 2 or 4.
  The short cases end with 57 or 96 frames. Drain checks require
  nonincreasing frame-aligned sizes, then zero within 1,000 polls.
- The harness checks 27 refusals before SDL initialization. Two additional
  builds inject failures after a real dummy open (altered obtained rate)
  and after one successful paused enqueue. Exit codes 8 and 9 require
  the normal cleanup path. A failed pause or clear check overrides them
  with 5, and residual SDL initialization or an active driver with 6.
  The mismatch is simulated. No real driver mismatch is claimed.
- Eight additional 8 kHz traces pass through the WAV codec, rebuild the
  original RDA1 packets and compare with app replay before submitting
  36 blocks to the legacy dummy entry. Run the original command above
  for the live command-buffer qualification.

The new formats exercise the native dummy queue only. They do not extend
the app command schema or the 8 kHz replay profile. The helper checks
submitted bytes and queue counts. There is no output capture, hardware
playback, timing, fidelity or other-platform qualification.
