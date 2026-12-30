# Dummy audio queue pressure and restart

From the repository root, run the offline checks for CLI grants and
result validation without starting SDL.

```sh
node --test experiments/sdl-audio-restart/qualify.test.js
```

For native execution, follow the [SDL2 prerequisites](../SDL2.md) on
Linux x64. Only this explicit grant runs the dummy playback experiment.

```sh
node experiments/sdl-audio-restart/qualify.js --allow-dummy-audio
```

The launcher accepts no paths, device names or media. It builds only
the bundled helper in a temporary directory with /usr/bin/cc, checks
three native grant refusals and runs the same sequence twice. The build
has 15 seconds and 16 KiB per stream. Each helper has five seconds and
1 KiB per stream. The launcher removes the directory on exit via finally.

## One process, three audio sessions

Each session starts with SDL shut down. The helper forces and verifies
the dummy audio driver before opening one paused playback device. It
requires an empty queue and exact 8000 Hz mono S16LE with 128 samples
per block. The payload is fixed silence. No capture or video is enabled.

The single writer caps queued data at 512 bytes. Two 256-byte blocks
fit. A third write must return FULL without entering SDL_QueueAudio or
changing the byte count. This limit belongs to the probe. SDL itself
does not impose this two-block limit.

The helper resumes playback, checks for nonincreasing sample-aligned
queue counts while playing, pauses at zero and retries the refused block.
Each drain allows up to 500 polls with a 1 ms delay. The first and last
sessions resume again and drain the retry. The middle session injects
a producer abort while paused with that retry still queued. This is a
controlled application failure, not a simulated hardware disconnect.

All paths after initialization attempt pause and clear for an open
device, verify paused status and zero bytes, close, quit SDL and check
that the driver and subsystems have shut down. Cleanup failure overrides
the expected abort. Only after the third shutdown does the helper report
accepted bytes, refused writes, drained bytes and bytes removed at cleanup.

```text
768 1 768 0
768 1 512 256
768 1 768 0
```

The launcher checks every byte. Native exit codes cover grants (2),
SDL version (3), device or queue state (4), cleanup (5), output (6)
and unexpected abort (7). The scheduled middle abort is handled inside
the process. Any unexpected device failure stops the sequence.

## Local qualification

GCC 14.2.0 used official SDL 2.32.4 headers staged from the verified
Debian archive pinned in the build contract. The loader trace identified
/lib/x86_64-linux-gnu/libSDL2-2.0.so.0 from Debian amd64 libsdl2-2.0-0
2.32.4+dfsg-1, matching the package manifest. The library SHA-256 was
`ee3ccdd9b5fead3ea6b55622df02b962ef7f0afd6dc193139e5b9c088f56a43f`.
The helper checks the loaded version against the headers. Package
verification is a host prerequisite. Node 24.22.3 ran the CLI.

This standalone Linux test makes no claims about audible output, timing,
physical devices, OS hotplug, macOS, Windows or production integration.
