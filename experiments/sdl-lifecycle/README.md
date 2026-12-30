# Delayed closes across dummy window replacement

Follow [the SDL2 build contract](../SDL2.md) for Linux x64. Run from the
repository root. The first command only checks the CLI grant boundary.

```sh
node --test experiments/sdl-lifecycle/qualify.test.js
node experiments/sdl-lifecycle/qualify.js --allow-dummy-video --allow-synthetic-events
```

The launcher builds two fixed helpers in a temporary directory with
/usr/bin/cc. It accepts no paths, media or event data. Each build has
15 seconds and 16 KiB per output stream. Each run has five seconds and
1 KiB per stream. Both helpers check the runtime version against the
2.32.4 headers, force dummy video and check the selected driver.

The normal helper opens hidden windows A and B, closes A and creates C.
It requires distinct SDL IDs, even for the retired window. At most two
32 by 24 windows are live. Six synthetic SDL_WINDOWEVENT records pass
through SDL_PushEvent and SDL_PeepEvents in batches of one, three and
two. The helper never pumps OS input. It injects delayed events after
destruction so queue purging cannot silently remove the test case.

The expected trace is `A-.C-B`. Letters mark successful closes verified
against SDL_GetWindowFromID before and after destruction. Each dash
marks a discarded close for a retired ID (A then C). The dot marks
ignored focus loss on B. B must survive until its own final close.
The helper verifies an empty window queue and emits the six bytes only
after shutdown. The launcher repeats the trace in a fresh process.

The TEST_FOREIGN build replaces the first delayed ID with an unknown
one. Exit 7 requires rejection with both B and C still live and two
window events pending. Cleanup destroys remaining windows, checks
their IDs, flushes and checks the window queue, quits SDL and checks
subsystem and video driver shutdown. Cleanup failure takes precedence
(exit 5). Other codes cover grants (2), version (3), initialization or
trace failure (4) and output failure (6). The launcher requires empty
output on all tested refusals.

## Linux qualification environment

Debian amd64 libsdl2-2.0-0 2.32.4+dfsg-1 matched the installed package
manifest for the shared object. A loader trace resolved the SDL soname
to libSDL2-2.0.so.0.3200.4 with SHA-256
`ee3ccdd9b5fead3ea6b55622df02b962ef7f0afd6dc193139e5b9c088f56a43f`.
GCC 14.2.0 included the pinned Debian source headers from the fallback
directory after archive verification. Node 24.22.3 ran the launcher.
These are observations for this host. The launcher checks versions,
not package hashes.

This standalone probe covers a synthetic lifecycle only. It does not
exercise real display or audio devices, OS close delivery, ID wraparound,
rendering, Runelle program execution, Windows or macOS.
