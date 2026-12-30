# Hidden SDL2 resize and RGBA readback

This opt-in experiment requires Linux x64, Node, /usr/bin/cc and the
installed SDL2 runtime. The C declarations target the Linux x64 SDL2 ABI.
From the checkout root run the offline checks and native qualification.

```sh
node --test experiments/sdl-resize/profile.test.js
node experiments/sdl-resize/qualify.js --allow-dummy-video --allow-synthetic-events
```

The CLI accepts only these two flags in this order. It builds fixed helpers
in a private temporary directory, uses bounded subprocess output, limits
builds to 15 seconds and runs to five seconds, then removes the directory.
It accepts no input path, device selector, external scene or plugin.
The helper forces and verifies SDL's dummy driver before creating one
hidden 64x48 window with a software renderer. No audio is initialized.
Readback covers only this renderer before presentation.

## Ordering and bounds

RDR1 is an internal synthetic fixture. Four magic bytes and a one-byte
count precede two to eight four-byte records. Each record holds sequence,
action, width and height. Sequence starts at zero. One to seven resize
actions (1) precede exactly one close (2) with zero dimensions. Both JS
and C check the entire packet before rendering. Reject extra bytes, unknown
actions, gaps, dimensions outside 1–128, area over 8,192 per frame or over
24,576 total pixels. The packet cap is 37 bytes. The helper reads one
extra byte to detect excess input.

The native queue carries sequence, action and dimensions in a private
registered SDL event code. Only that type is retrieved. The helper checks
the window ID, absence of pointer payloads, FIFO equality and final queue
emptiness. It never polls or pumps general input. These are synthetic
commands, not OS resize or close notifications. Each resize invokes
SDL_SetWindowSize, checks the actual window and renderer dimensions,
resets the viewport, clears, draws and reads opaque RGBA with pitch 4w.
Close produces no image. The helper owns a fixed 98,304-byte readback
buffer. JS holds at most that much frame data plus its concatenated
copy per reference build. SDL internal allocation overhead is outside
this pixel budget.

The JS app records one event per frame and replays the serialized trace.
The verifier binds initial state, queue policy, limits and every input
event to the fixture. State and command hashes must replay. A separate
JS rasterizer paints the replayed commands. The offline test also checks
each pixel by coordinate. Two fresh native runs must agree byte for byte
with that reference and each other. The CLI prints SHA-256 digests.

| Resize sequence before close | RGBA bytes | SHA-256 |
| --- | ---: | --- |
| 1x1 | 4 | e7b0d37d1936b433d2b10729dc1ea3162351fb1b639c033fdc4bbabd73642c46 |
| 75x48, 1x1, 63x47 twice, 1x128, 128x1, 64x48 | 51404 | 122dfdfdb5f38ff99244bf58c3670579aa764c1edc326419e81e9d356458044f |
| 128x64, 64x128, 128x64 | 98304 | 1ebea72c334cb7b37fc50de51d943c00ed04eb57ac95cc61420b5a31e3f9dc02 |

No pixels leave the helper before cleanup. The failure build exits after
one rendered frame with seven events outstanding. It must flush the
private queue, destroy renderer and window, verify the window ID is gone,
quit SDL and verify the driver and subsystems are inactive. Cleanup errors
override the expected failure status 8. The CLI requires empty stdout on
all failures.

This checks the dummy software path only. Physical visibility, OS input,
DPI scaling, GPU rendering, timing, leak instrumentation and other
platforms remain unverified. No default app commands or permissions change.
