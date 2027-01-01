# A bounded Stage-6 SDL session

This opt-in Linux x64 example keeps the new API, app, and tests together.
The Linux x64 source kit includes this example outside the installed stdlib. No
changes to the shared runtime or compiler are required. Use the trusted
Stage-6 compiler from the same revision, C11, GNU ld, binutils, coreutils
and [SDL 2.32.4 headers and runtime](../../../experiments/SDL2.md).

## Replay without hardware

From the verified Linux x64 kit root, the scripts use bin/rc6 and the bundled
runtime source. From a checkout, put rc6_3 on PATH or set RC6 to its absolute
path. Use a new output directory. If SDL is outside the system search paths,
set RUNELLE_SDL_PREFIX to its trusted SDK root. The resulting binaries use
that SDK's lib directory at runtime. SDL is not redistributed.

```sh
examples/stage6/session/build.sh build-session
build-session/demo --dummy
examples/stage6/session/check.sh
SANITIZE=1 examples/stage6/session/check.sh
```

The demo prints 2 after two sessions in **one process**. It presents a
canvas, requests a real SDL window size change, reads the size event,
draws at the new size, fills a paused queue and checks backpressure.
One session cancels playback, the next drains. The prior session ID must
fail and all Runelle buffers must be released on each pass. The executable
has no desktop entry. The sanitizers cover the C adapter, fixture and
runtime. Prebuilt SDL and compiler-emitted machine code are uninstrumented.

The independent probe reads RGB pixels from SDL, injects synthetic
click, key, resize, foreign and close events, and checks invalid dimensions,
buffer sizes, empty/paused queues, timeout, cancellation, stale IDs and
close during playback. Only the probe interposes SDL_OpenAudioDevice
to fail after window creation. It checks one call, full SDL shutdown and
successful reopening. The replay runs both relocated binaries twice with
invalid ambient driver choices to test explicit selection. No downloads,
input files, microphone, physical display or GPU are needed.

## Reuse from Runelle

Compile session.runelle as a library with `--lib --emit-rmi session.rmi`,
pass `--import-rmi session.rmi` to your program with `import s6_session`
and link session.o, app.c, audio.c, the Stage-6 runtime and SDL2 as in
[build.sh](build.sh). See [demo.runelle](demo.runelle) for ownership and
error handling. Never skip close on a recoverable error.

| Operation | Contract |
| --- | --- |
| open_dummy(output, width, height) | Explicit dummy video and output 0 only. Each dimension must be 16–512. A positive Session.id denotes success. |
| resize, present | Resize refreshes the SDL window surface. Supply one matching canvas2d handle with a 16-byte width/height header and packed RGBA8. |
| poll_event | At most 32 events examined per call. AppEvent.kind is −1 for error, 0 for no match, 1 for current size, 2 for left click, 3 for nonrepeated key down, 4 for close. x,y are dimensions or coordinates. Key events put the SDL scancode in x. |
| enqueue_pcm, queued_bytes | Paused only. Mono signed PCM16 little endian at 8 kHz, even chunks of 2–1024 bytes, total at most 2048 bytes. Return 1 for pressure without enqueue. queued_bytes reports bytes. |
| start_audio, drain_audio | Start a nonempty queue. Poll with 0 ms or wait up to 500 ms during playback. Return 2 when still pending. After drain the queue is paused. Device consumption can precede audible output. |
| cancel_audio, close_session | Cancel pauses and clears, allowing reuse. Close releases even a playing queue and invalidates the ID. Close events still require explicit teardown. |

Operations otherwise return 0 on success and −1 for invalid state or errors.
There is one owner on the main thread, with exclusive lifetime of SDL and
its process-wide event queue and hints. Concurrent callers and other SDL
users are unsupported. Session IDs detect stale use, with no isolation
between mutually untrusted code in a process. Supply live Runelle handles
with no concurrent mutation. The adapter borrows synchronously. Invalid
vheap identities trap under the ordinary runtime contract. There is no
graceful shutdown guarantee for a trap or forced termination.

## Separate local physical acceptance kit

The following build only compiles the manual client. This kit has **no
physical qualification**. It is intended for a trusted Linux x64 X11 and
ALSA workstation with SDL support for both. Do not use it on an unattended
runner. The operator must approve both the local display and the named
output per run, verify the device routing and set a safe low volume.
No automatic discovery, fallback to another driver, or capture is requested.

```sh
examples/stage6/session/build.sh build-manual --local-kit
# Only after approval, with an exact local DISPLAY and the current SDL
# playback index and matching full SDL device name supplied by the operator.
build-manual/local --x11 "$DISPLAY" --alsa "$INDEX" "$OUTPUT_NAME"
```

The manual C client uses the same app and audio code. The display must
match the local colon-prefixed DISPLAY. The output name must match SDL's
current entry at that index. The application checks drivers and obtained
stream format. SDL and the OS can still perform format conversion or
routing. No hardware identity or raw device format is attested.

1. Record commit, binary digest, OS, SDL and toolchain versions, selected
   display and output, and the operator's observations separately.
2. Within 20 seconds resize the two-color window, then click inside it.
   Check that both halves redraw and change color.
3. Press Space once to request one 64 ms, 500 Hz tone below 1% full scale.
   Observe output separately from the queue status. Close the window.
   Exit 0 requires resize, click, drain, close and cleanup.
4. On a separately approved run, press Escape to cancel. Check that the
   window and output are released. Stop on any unexpected routing or
   access. Never infer audible playback from a drained queue.

Exit 2 means invalid arguments, 3 open failure, 4 processing failure,
5 cancellation or incomplete interaction, 6 timeout and 7 cleanup failure.
The timeout bounds the interaction loop, not blocking OS or driver calls.
