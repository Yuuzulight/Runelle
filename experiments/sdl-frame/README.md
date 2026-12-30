# One Runelle tile through the SDL software renderer

[tile.runelle](tile.runelle) produces a Frame with a collection of 12
RGBA Pixel records. The [notification job](render.runelle) awaits one
completion and returns a checked 64-byte SHA-256 receipt. The host
binds the exact tile to that job. No file, media, driver, source path
or device handle can be supplied through the CLI.

## Reproduce

Run from the checkout root. The ordinary checker accepts the notification
job and ordinary run denies the cue. The offline tests include a separate
image specified by three literal RGB rows at fixed byte offsets.

```sh
node cli.js check experiments/sdl-frame/render.runelle
node cli.js run experiments/sdl-frame/render.runelle
node --test experiments/sdl-frame/frame.test.js
```

Follow the [Linux x64 SDL2 prerequisites](../SDL2.md). Authorize dummy
video and the SHA-256 of the exact 48 source bytes, including hidden
colors under alpha zero.

```sh
node experiments/sdl-frame/run.js --allow-dummy-video \
  --allow-frame f7eff23014083332aee835f6d73a61d64e464841433cdb466608270d0af98892
```

Expected stdout is the SHA-256 of the full 64 by 48 RGB24 readback,
followed by a newline.

```text
4c4546b5121fb787c643b385fedc4d29c4e9b8d342460b5dd7cb46525ec20306
```

Append --mismatch to flip one red-channel bit before texture upload.
The job must fail with Protocol and no receipt. Append --cancel instead
to abort at the native checkpoint after readback with the texture live.
The host requires native exit 9 and empty output for verified cancellation.
Both test invocations require fresh grants and exit one.

## Data, ownership and limits

The stock pure CLI requires a scalar root. The host evaluates the fixed
tile once via [runResult](../../RESULTS.md), checks the detached schema,
4 by 3 dimensions, exact count, integer channels 0–255 and binary alpha
(0 or 255) before conversion. The existing Completion cue cannot carry
a Frame argument. The trusted host keeps one private snapshot and spends
its dispatch permission before starting the job. The runner checks cue
and read permissions separately throughout execution.

Only the RUNELLE_FRAME build of the existing dummy helper accepts this
restricted 65-byte RDV2 profile. It checks the header and exact length
before SDL initialization. The hidden software renderer draws a background
of RGB (13,23,37) and places the tile at (30,22). The host computes a
separate image from the typed records without parsing the wire packet.
Every one of the 9,216 returned bytes must match before the read can
return a digest. This includes transparent pixels and the whole background.

The helper destroys the texture, renderer and window before releasing
readback. It checks renderer detachment, retirement of the window ID
and SDL shutdown. A mismatch is detected after cleanup. The cooperative
checkpoint waits up to 2.5 seconds. The helper watchdog is four seconds,
the compile watchdog is three seconds and the job budget is eight seconds,
two calls, 64 live text bytes and zero comparison tokens. The launcher
waits for child close and runner drain and removes the temporary build
before printing. A forced stop supplies no evidence of graceful cleanup.

Verified on Linux x64 using Debian libsdl2-2.0-0 2.32.4+dfsg-1 matching
the installed manifest and [recorded digest](../sdl-shared/README.md).
The headers matched the pinned Debian archive. The ordinary C build
preprocessed identically to #302. Only dummy video was exercised. No
physical display, GPU, OS input or audio device was tested.
