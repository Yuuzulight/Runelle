# Portability of the two-job dummy demo

Audit base [#315 at 5ae3535](https://github.com/Yuuzulight/Runelle/commit/5ae35350e83e22fbe4a8459b72cdec1f83ed5daf).
The [manifest](../sdl-demo/manifest.json), sources and launchers remain unchanged.

| Target | C11 header checks | Actual helpers linked | Dummy jobs | Physical devices |
|---|---|---|---|---|
| Linux x64 | Native GCC | Both | Both receipts matched | Untested |
| Windows x64 | Freestanding Clang, GNU target | Unverified | Unverified | Untested |
| macOS x64 and arm64 | Freestanding Clang, Darwin targets | Unverified | Unverified | Untested |

Only the Linux host was available. No target SDK, matching Windows import
library/DLL, macOS dylib or authorized native target runner was present.
No hosted workflow was started. Hardware is **not** the next blocker.
The launchers and cancellation transport need platform work first.

## Reproduce on the audited Linux host

Use the [pinned header staging procedure](../SDL2.md) and installed,
verified packages only. The checks require Debian amd64 GCC 14 headers,
binutils, Python 3 and libclang1-19 with libllvm19 (both 1:19.1.7-3+b1).
The shared objects matched the Debian package manifests. The actual SDL
runtime was libsdl2-2.0-0 2.32.4+dfsg-1 with the [verified library
digest](../sdl-shared/README.md). The staged include tree matched the
archive. From the checkout root run the following without device grants.

```sh
python3 experiments/sdl-portability/cross.py
sh experiments/sdl-portability/linux.sh
node --test experiments/sdl-demo/demo.test.js experiments/sdl-frame/frame.test.js experiments/sdl-pcm/pcm.test.js
```

[abi.c](abi.c) adds SDL_GetRenderer, SDL_GetVersion and SDL_SetMainReady
to the 38 existing signature checks, plus offsets, alignment, pixel order
and format constants. The link check builds both actual Linux helpers
in a temporary directory and compares their dynamic imports with these
declarations. All 33 distinct SDL imports were covered. Neither binary
is executed by that check. Separately, the [opt-in replay](../sdl-demo/README.md)
passed with Node 24.22.3, including the expected RGB and PCM receipts.

The cross check uses Debian libclang's front end with Clang target data
models and GCC's freestanding standard headers. It uses SDL_config_minimal.h,
skips unrelated thread and CPU intrinsic headers and selects SDL's macOS
branch without Apple SDK discovery. Darwin 11 is a probe target, not a
deployment promise. Each target must reject an incorrect AudioSpec offset
and an incorrect SDL_GetVersion return type. This produces no target
objects, tests no platform SDK declarations and proves no binary compatibility.

## Target build gates

Use a clean LF checkout so source pins match. Record OS, architecture,
Node, compiler, SDK and SDL provenance. Verify official SDL **2.32.4**
headers and the actual matching library from an approved local package.
Confirm SDL_INCLUDE contains SDL2/SDL.h. Do not allow the fallback tree
to mask missing target headers. For both targets require a 64-bit
little-endian build, C11, matching process/library architecture, dummy
video and audio drivers and software texture rendering. The upstream
platform config headers define both dummy drivers. Test the loaded
library separately, including SDL_GetVersion in **both** helpers.
The frozen frame helper currently checks only the header version.

### macOS

Use Apple Clang with the macOS SDK. For an installed dylib, verify
SDL_LIB points to its absolute path and inspect its slices, install name,
dependencies, signatures and loader resolution. A framework installation
needs its own reviewed include layout and link flags. Run on each native
architecture using the corresponding installed Node binary.

```sh
set -eu
test -f "$SDL_INCLUDE/SDL2/SDL.h"
test -f "$SDL_LIB"
arch=$(uname -m)
case "$arch" in
  arm64) cpu=EXPECT_ARM64 ;;
  x86_64) cpu=EXPECT_X64 ;;
  *) exit 1 ;;
esac
xcrun --sdk macosx --show-sdk-path
xcrun lipo -archs "$SDL_LIB"
probe() {
  xcrun --sdk macosx clang -arch "$arch" -std=c11 -Wall -Wextra -Werror -isystem "$SDL_INCLUDE" "$@"
}
probe -DEXPECT_DARWIN "-D$cpu" -fsyntax-only experiments/sdl-portability/abi.c
probe -DRUNELLE_FRAME -fsyntax-only experiments/sdl-dummy/dummy.c
probe -fsyntax-only experiments/sdl-pcm/dummy.c
```

For link-only builds replace -fsyntax-only with the verified dylib path
after the source and -o in a private build directory. Inspect each result
with otool -L. Resolve any @rpath dependency through the approved install.
Keep video initialization and rendering on the main thread. Verify the
bidirectional fd 3 transport and EOF behavior on the actual Node host.

### Windows x64

Use a trusted x64 Developer PowerShell with Clang, Windows SDK, UCRT,
MSVC tools and an architecture-matched SDL2.lib import library and SDL2.dll.
The following is a native header gate only.

```powershell
if (!(Test-Path "$env:SDL_INCLUDE/SDL2/SDL.h")) { throw "Missing SDL headers" }
clang.exe --target=x86_64-pc-windows-msvc -std=c11 -Wall -Wextra -Werror -isystem "$env:SDL_INCLUDE" -DEXPECT_WINDOWS -DEXPECT_X64 -fsyntax-only experiments/sdl-portability/abi.c
if ($LASTEXITCODE) { throw "ABI check failed" }
```

The current [checkpoint](../sdl-cooperative/control.h) uses poll.h,
unistd.h and POSIX descriptor 3. A Windows port needs bounded duplex
IPC with verified inherited handles, cancellation and EOF handling.
Do not assume a Node pipe is a CRT descriptor. Set stdin/stdout to
binary with _setmode and _O_BINARY before packet I/O. Then compile each
helper separately with the same target and include flags, defining
RUNELLE_FRAME only for sdl-dummy/dummy.c. Link console executables with
the matching SDL2.lib and CRT. Verify machine type and dependencies with
dumpbin /headers and /dependents. Restrict DLL resolution to trusted
locations and record the loaded path and hash.

## Runtime acceptance before any hardware work

- Retain SDL_MAIN_HANDLED and call SDL_SetMainReady before initialization
  for the explicit main path. Avoid a second SDL2main entry point.
- Replace Linux-only guards, /usr/bin/cc, ELF soname, PATH and /tmp in
  the [frame](../sdl-frame/run.js), [PCM](../sdl-pcm/run.js) and
  [parent](../sdl-demo/run.js) launchers with reviewed target equivalents.
  Preserve independent grants, private builds, process limits, binary pipes,
  deterministic shutdown and no physical driver fallback. Test Windows
  cancellation explicitly instead of relying on POSIX signals.
- Run the original replay matrix on a verified target. Require exact
  checksums, refusal before launch, cleanup on mismatch and cancellation,
  no stale receipt, fresh success and no residual children or build files.
  Forced termination never establishes graceful cleanup.

## Later physical smoke checklist

1. Obtain explicit per-device, per-run consent on the chosen machine.
   Use a separate reviewed physical adapter. These dummy flags never
   authorize physical devices.
2. With video permission only, display one known tile once. Check location,
   colors, close behavior and cleanup. Record visible observations separately
   from software readback.
3. With separate output permission, use a separately approved low-level
   test fixture and bounded duration. Never route the full-scale PCM edge
   probes to speakers. No capture. Check cancellation and device release.
4. Stop on unexpected access, fallback or failed cleanup. Record the exact
   build, device, observed result and limitations. Queue drain alone does
   not verify audible output.
