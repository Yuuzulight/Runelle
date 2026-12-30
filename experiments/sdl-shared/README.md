# One process with separate SDL window and audio lifetimes

The offline test checks ten invalid argument sets without starting SDL.

```sh
node --test experiments/sdl-shared/qualify.test.js
```

Follow the [SDL2 prerequisites](../SDL2.md) on Linux x64. From the root,
supply all three grants in order to run the native check.

```sh
node experiments/sdl-shared/qualify.js --allow-dummy-video --allow-dummy-audio --allow-synthetic-events
```

Each successful helper run uses one SDL process. The launcher repeats it
in a fresh process and checks two intentionally broken builds in between.
It accepts no paths, drivers, event data or media. Each compiler invocation
has a 15 second timeout and 16 KiB per output stream. Each helper has
five seconds and 1 KiB per stream. The launcher removes the private build
directory in a finally block.

## Ownership and evidence

This additive experiment uses the window registry and dispatch functions
from #280 (fae6784) and the paused writer and drain functions from #285
(b49d5b1). Their standalone entrypoints each own global SDL shutdown.
Here each subsystem closes its own resources and uses SDL_QuitSubSystem.
Only the outer owner calls SDL_Quit, after checking both drivers stopped.
Failure paths use the same cleanup. The existing two-process output
session is unchanged.

1. Force and verify both dummy drivers. Open hidden windows A and B
   and one paused playback device. Queue two 256-byte blocks of silence
   at 8000 Hz, mono S16LE. The writer refuses a third at its 512-byte cap.
2. Resize B from 32 by 24 to 48 by 36 and verify its dimensions. Flush
   size notifications before any synthetic close. Reject a foreign close,
   close A, create C and discard a delayed close for A. Check that the
   same device remains paused with exactly 512 bytes.
3. Drain, pause and retry the refused block. Queue a synthetic close for
   C. Simulate producer cancellation by stopping audio with the retry
   still queued. Clear and verify zero bytes before closing. Check that
   B and C retain their identities and sizes and a window event remains.
4. Restart audio empty and queue a fresh block. Dispatch the pending
   close to C, then close B. Check the window queue is empty and shut
   down video. Confirm the restarted device still holds 256 bytes and
   drain them before final cleanup.

At most two windows and one device are live. Five synthetic window events
are submitted one at a time. Each drain allows 500 polls with a 1 ms
delay. The only success output from the helper is `1024 1 768 256`
followed by a newline, reporting bytes accepted, writes refused, bytes
drained and bytes discarded. No timing or IDs enter the comparison.

The launcher checks eight native grant failures (exit 2).
TEST_LOST_AUDIO clears the queue during window replacement (exit 7).
TEST_LOST_CLOSE flushes the pending close during audio restart (exit 8).
Both must produce empty output. Cleanup failure overrides these codes
with exit 5. Other failures include version mismatch (3), unexpected SDL
or fixture state (4) and output failure (6).

## Verified Linux environment

Node 24.22.3 and GCC 14.2.0 used the official SDL 2.32.4 headers.
The staged include tree matched the pinned Debian source archive in
the build contract. The loaded libSDL2-2.0.so.0 matched Debian amd64
libsdl2-2.0-0 2.32.4+dfsg-1 and its installed package manifest. Its
SHA-256 was `ee3ccdd9b5fead3ea6b55622df02b962ef7f0afd6dc193139e5b9c088f56a43f`.
The helper checks runtime and header versions. The package and hash
checks were performed separately on the qualification host.

This exercises synthetic notifications and dummy playback only. It does
not establish OS input delivery, hardware failures, display or audio
fidelity, macOS or Windows execution, or production app integration.
