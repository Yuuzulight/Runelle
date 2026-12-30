# Synthetic window actions through SDL2

Native builds require [SDL2 2.32.4 headers](../SDL2.md).

The experiment uses a private SDL2 user-event type in a hidden dummy window
on Linux x64. It never polls the OS queue, pumps input, captures keys,
reads the clipboard or starts audio. The three action names describe test
semantics. They are not SDL keyboard or window-close notifications.

From the checkout root, run the offline checks and opt-in qualification.

```sh
node --test runtime/app/app.test.js experiments/sdl-events/profile.test.js
node experiments/sdl-events/qualify.js --allow-dummy-video --allow-synthetic-events
```

Both flags are mandatory. Neither implies the other. Audio grants, extra
arguments and duplicates fail before compilation. The separate output
session cannot authorize this path. The host compiles only the bundled
helper in a temporary directory using /usr/bin/cc and the installed SDL2
runtime. No user paths or media are accepted.

## Queue and replay

The helper accepts a private RDE1 packet containing one count byte and
one to eight action bytes. Left is 1, right is 2 and close is 3. Close
must appear exactly once at the end. Invalid packets fail before SDL
starts. The helper forces and checks the dummy driver, registers a private
event type and pushes the complete batch using SDL_PushEvent. Each event
contains the dummy window ID and a packed sequence number and action.
SDL_PeepEvents removes only that registered type. Ordered sequence and
action pairs are returned after checking the queue is empty, destroying
the window, quitting SDL and checking shutdown. No timestamp, pointers or
window ID enter the trace. Failures return no event batch.

The host checks the returned bytes against the original vector. The
existing app runtime enqueues the batch with reject-on-overflow, drains
one event per frame and exports its ordinary trace. The test cursor begins
at 2 and moves within 0 through 4. A clamped action still takes one frame.
Close marks the state closed and emits no draw command. The profile checks
contiguous sequence numbers, original event identity, limits and initial
state before replay. Live and replayed frames must match exactly. Four
fixed vectors run twice, including both boundaries and close-only shutdown.

## Remaining qualification

This checks a native queue and deterministic app transitions. Physical
input, OS key mapping, focus, repeats, event timing and delivery of a real
close request remain pending. A future visible backend needs separate
approval on a dedicated target and a reviewed allowlist for window ID,
key transitions and close. Test focus loss, repeated keys, overflow,
loss of the native window and a close during rendering. Require one
shutdown, no post-close dispatch and replay agreement with the normalized
event record. Do not grant physical input through these synthetic flags.
