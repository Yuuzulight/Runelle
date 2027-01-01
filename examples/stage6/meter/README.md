# Replay meter • installed Stage-6 consumer

Copy this folder anywhere. One Runelle application draws a four-bar volume
meter and synthesizes short PCM blocks. Click changes the level, Space toggles
mute, resize changes the canvas, and close ends the loop. Two recorded input
sequences exercise different state transitions, including the leftmost and
rightmost columns. Each run starts with a 96×64 canvas at level 1.

## Run from the installation

Use Python 3.10+, a native linker and a trusted Stage-6 prefix produced by
`tools/stage6/install-native.py`. Use new output directories. For example,
from this folder on Linux x64 with an authenticated unpacked #417 kit, set
`KIT` and `PREFIX` to absolute paths. Skip the first command if already installed.

```sh
python3 "$KIT/tools/stage6/install-native.py" "$PREFIX"
python3 build.py software "$PREFIX" offline
./offline/meter --replay A
python3 check.py offline/meter
```

This build uses the installed rc6, canvas2d source and vheap object plus the
host linker. Its executable needs only the system loader and libc on Linux x64.
The application and this build helper are external consumer sources. Neither
needs the checkout, Node or the kit after installation for this backend.

## Exercise SDL window and audio

Linux x64 only. Use the matching unpacked kit for the session module and C
adapter, which are outside the installed prefix. Supply trusted SDL 2.32.4
headers (`$INCLUDE/SDL2/SDL.h`) and system library
`libSDL2-2.0.so.0`. Authenticate both inputs first. The build checks the
consumed files against local SHA256SUMS for drift and matches the compiler and
canvas between kit and installation. These inventories do not authenticate
themselves.

```sh
python3 build.py dummy "$PREFIX" sdl --kit "$KIT" --include "$INCLUDE"
cmp offline/backend.rmi sdl/backend.rmi
cmp offline/meter.o sdl/meter.o
python3 check.py sdl/meter
python3 build.py dummy "$PREFIX" fault --kit "$KIT" --include "$INCLUDE" --reject-second --sanitize
python3 check.py fault/meter --reject-second
```

Both backends export the same `meter_io` interface. Keep `meter.runelle`
unchanged to swap implementations. The SDL session forces dummy video and
audio, selects output index 0 by name, and starts paused. Resize uses the
window API. The other cues enter the SDL event queue via SDL_PushEvent.
Runelle checks every polled event before updating the state. It queues six
128-sample mono S16LE blocks at 8 kHz (1536 bytes total), then starts and
drains with a 500 ms bound before posting close. The test taps in `replay.c`
observe the window ID and the bytes accepted at the SDL queue boundary.
Only the kit C translation units redirect their respective calls. No session
source is modified. This checks surface readback and queue delivery. It
does not establish physical input, visible presentation, GPU acceleration,
audible output, or real-time synchronization.

## Evidence and limits

`check.py` relocates the binary, empties PATH, supplies invalid ambient SDL
drivers and runs five bad argument cases plus A, B, B, A in new processes.
Its independent Python model classifies every pixel by column and constructs
signed PCM cycles. Each digest covers six successive row-major RGB frames,
each immediately followed by its PCM bytes, using wrapping FNV-1a-64.
The software backend reads canvas and PCM handles directly. SDL reads RGB
back from the window surface and uses the accepted PCM copy.

| Replay | Resize | Expected unsigned digest |
| --- | --- | --- |
| A | 128×80 | 11251367061841384949 |
| B | 64×48 | 17842470703561853109 |

Zero is reserved for failure. Success prints one decimal line after teardown
and the live-handle check. Argument, open, replay and close failures return
2, 3, 4 and 5 respectively, with no digest. The fault build rejects block
two while the first is queued and requires status 4 after cleanup.
`--sanitize` instruments the C adapter and taps with ASan/UBSan. The installed
runtime object and Runelle code remain unchanged.

Linux x64 was linked and run with both backends. Windows x64, Linux ARM64
and macOS ARM64 have software object-format checks only. Their native build
paths still require matching installations and host validation (including
a Visual Studio developer prompt for Windows). No physical runner was used.
