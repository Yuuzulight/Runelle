# SDL2 dummy helper build contract

The native experiments use **official SDL 2.32.4 headers** for types,
records, constants, prototypes and calling conventions. The three
previous declarations using int now use SDL_AudioStatus (return value),
SDL_eventaction (event queue operation) and SDL_BlendMode (texture blend
mode). The helpers have no private SDL function declarations.
The compile-only C11 check covers 38 distinct functions, including those
three enum-bearing signatures. It checks compatible pointer types.

## Prerequisites

Use Linux x64 with Node, /usr/bin/cc, a compatible SDL 2.32.4 runtime
with dummy drivers and software rendering, and matching headers.
The checked CLIs still link libSDL2-2.0.so.0 and accept only their
documented opt-in flags. No automatic downloads or driver selection.
The build checks the header version, not the installed shared library
version. Verify the latter with your system package manager.

Installed SDL2/SDL.h takes precedence. A runtime-only Debian host can
stage the pinned upstream header tree from the Debian source package
instead. In a clean checkout set ARCHIVE to the local file
libsdl2_2.32.4+dfsg.orig.tar.gz from the Debian trixie libsdl2 source
package. Its digest comes from the signed Debian Sources index.
Use a fresh directory. No source package build or installation is needed.

```sh
set -e
echo "d364cded8bf41f3f503014d3fb6473f1a7077ff468da1638dae4a6bec6ef2277  $ARCHIVE" | sha256sum -c -
mkdir experiments/sdl2-2.32.4
tar -xzf "$ARCHIVE" -C experiments/sdl2-2.32.4 --strip-components=1 SDL2-2.32.4/include
```

The ignored fallback directory must contain only trusted headers. If
the system headers are present but a different version, the build fails.
The JS-only tests still need no SDL installation.

## Linux checks from the repository root

```sh
/usr/bin/cc -std=c11 -Wall -Wextra -Werror -fsyntax-only experiments/sdl2-check.c
node --test runtime/*/*.test.js experiments/*/*.test.js
node experiments/sdl-dummy/qualify.js --allow-dummy-video
node experiments/sdl-events/qualify.js --allow-dummy-video --allow-synthetic-events
node experiments/sdl-audio/qualify.js --allow-dummy-audio
node experiments/output-session/qualify.js --allow-dummy-video --allow-dummy-audio
node experiments/sdl-resize/qualify.js --allow-dummy-video --allow-synthetic-events
```

The separate higher-rate audio draft has a different helper at the same
path. Its compatibility check requires the companion patch on a separate
checkout of #249. No high-rate command is added here.

## Later target checks

Use an approved native host with the official platform SDK, Clang and
SDL 2.32.4. Set SDL_INCLUDE to the parent of SDL2/SDL.h. Confirm target
architecture first. From the root on macOS run the following.

```sh
uname -m
xcrun --sdk macosx clang -std=c11 -Wall -Wextra -Werror -isystem "$SDL_INCLUDE" -fsyntax-only experiments/sdl2-check.c
for src in experiments/sdl-*/dummy.c; do
  xcrun --sdk macosx clang -std=c11 -Wall -Wextra -Werror -isystem "$SDL_INCLUDE" -fsyntax-only "$src" || exit 1
done
```

Use a Windows x64 developer PowerShell with clang.exe on PATH.

```powershell
$files = @('experiments/sdl2-check.c') + (Get-ChildItem experiments/sdl-*/dummy.c).FullName
foreach ($file in $files) {
  clang.exe -std=c11 -Wall -Wextra -Werror -isystem $env:SDL_INCLUDE -fsyntax-only $file
  if ($LASTEXITCODE -ne 0) { throw "SDL header check failed for $file" }
}
```

These are compile checks only. Neither target has a supported native CLI
in this draft. Before executing, supply a reviewed platform launcher with
a matching SDL library, bounded binary pipes (including Windows CRT binary
mode), correct SDL main initialization, temporary-directory cleanup and
the original explicit grants. Require the same fixture bytes, exit codes,
refusals, queue drain and failure cleanup as Linux. Never bypass the host
guard or fall back to a physical driver.
