# Stage-6 oscilloscope

Two native Linux x64 programs use one separately compiled Runelle signal
module. Each sweep contains 256 mono samples at 8 kHz. The two switch
positions select 125 Hz and 250 Hz. Each sample maps to one column of the
256 × 128 RGBA trace. These short calibration signals are synthetic.

## Export with libc only

From an unpacked verified Linux x64 kit the script uses bin/rc6 and the
packaged C runtime. The exporter builds offline without Node. The optional
dummy monitor requires matching SDL 2.32.4 headers and library supplied
separately. Neither program ships prebuilt.

From the repository root, use a trusted Stage-6 `rc6_3` on PATH or set
`RC6` to its absolute path. The script requires Bash, a C11 compiler and
the system linker. Give it a new output directory.

```sh
bash examples/stage6/scope/build.sh build-scope
build-scope/scope --png 125 > sweep.png
build-scope/scope --wav 125 > sweep.wav
build-scope/scope --png 250 > faster.png
```

Only the requested binary payload goes to stdout. Invalid arguments exit 2
with empty stdout. The shell handles file redirection. The exporter can run
away from the checkout with just the system loader and libc. It uses
`canvas2d` and `audio_dsp` through their compiled RMI interfaces.

## Optional SDL2 dummy monitor

Follow the [pinned SDL2 header instructions](../../../experiments/SDL2.md)
and verify your installed Linux x64 SDL 2.32.4 shared library. No downloads
or device setup occur in this build.

```sh
bash examples/stage6/scope/build.sh build-monitor --dummy
build-monitor/monitor --dummy
```

The monitor links the system SDL2 library at build time. It uses four
example-local extern functions with the existing Stage-6 vheap. No dynamic
FFI loader, Stage-4 runtime, compiler changes or ecosystem services are
required. The monitor accepts only `--dummy`. Both SDL drivers are forced
to dummy before initialization and verified afterward.

Runelle draws the first sweep and submits its matching PCM. A synthetic
left click on the right switch triggers the second sweep, then a queued
quit ends the session. The C adapter checks the exact dimensions, lengths
and WAV header. While each handle is tethered it copies pixels into a hidden
window surface, reads them back and compares them, and queues PCM into a
paused device. SDL owns the queued copy. Runelle frees its handles before
reading each event. At most two frames and 1,024 PCM bytes are submitted.
Drain polling is bounded to 500 one-millisecond requests. No receipt is
printed until drain, device and window shutdown, and a zero-live-handle check.

The decimal FNV-1a checksum covers the two readback RGBA arrays interleaved
with their submitted PCM bytes, in sweep order. The expected result is
`16599367774752304053`. SDL queue drain measures consumption by the dummy
driver. This example provides no hardware playback, display presentation,
physical input, GPU acceleration or live desktop event loop.

## Replay

```sh
node --test tests/stage6-scope.test.js
RUNELLE_SCOPE_DUMMY=1 node --test tests/stage6-scope.test.js
```

The test bootstraps a fresh compiler, builds in temporary storage and runs
relocated binaries without Node on their PATH. It decodes PNG and WAV,
checks the signal and switches, and derives the monitor checksum from
exporter bytes. The optional test also interrupts a paused queue, checks
failure without output and runs a fresh process. The cross-target checks
inspect entry object formats only. Local Windows, macOS and Linux ARM64 linking
and execution require matching hosts.

## Hosted cross-target checks

The [scope workflow](../../../.github/workflows/stage6-scope.yml) bootstraps
the compiler on Linux x64 and uses the same PR head on each runner. It
emits each application entry and the three libraries twice per target,
compares bytes, validates entry objects and transfers checksummed objects
within the run. The native build uses CMake, the runner's platform SDK,
and the SDL 2.32.4 source pinned in [SDL2.md](../../../experiments/SDL2.md).
The job checks the source digest before extraction and builds SDL as a
private static dependency of the monitor and failure control. The exporter
sets the open stdout descriptor to binary mode before entering the runtime
on Windows so the CRT preserves LF bytes in PNG and PCM data.

Only a successful native replay establishes execution on that target.
The test archives just the binaries, extracts them outside the checkout,
checks byte equality and target formats, then runs from the extracted
directory. The archive stays temporary. No external runtime loader
extension, installation or release is involved. Windows text output can
use CRLF. All PNG, PCM and readback comparisons use binary bytes.
