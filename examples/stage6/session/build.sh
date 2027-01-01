#!/usr/bin/env bash
# Stage-6, Linux x64. Build only. Never opens a device.
set -euo pipefail
if [[ $# != 1 && ( $# != 2 || ${2:-} != --local-kit ) ]]; then
  echo 'usage: build.sh NEW_DIRECTORY [--local-kit]' >&2
  exit 2
fi
src=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$src/../../.." && pwd)
runtime="$root/runtime/runtime-stage6-vheap.c"
if [[ -f "$runtime" ]]; then
  compiler=$(command -v "${RC6:-$root/bin/rc6}")
else
  runtime="$root/bootstrap/linux/x64/stage6/runtime-stage6-vheap.c"
  compiler=$(command -v "${RC6:-rc6_3}")
fi
mkdir -- "$1"
out=$(cd "$1" && pwd)
flags=(-std=c11 -Wall -Wextra -Werror -Wpedantic -O2)
if [[ ${SANITIZE:-0} == 1 ]]; then
  flags+=(-fsanitize=address,undefined -fno-omit-frame-pointer)
fi
cc "${flags[@]}" -c "$runtime" -o "$out/runtime.o"
if [[ -n ${RUNELLE_SDL_PREFIX:-} ]]; then
  flags+=("-I$RUNELLE_SDL_PREFIX/include" "-L$RUNELLE_SDL_PREFIX/lib" "-Wl,-rpath,$RUNELLE_SDL_PREFIX/lib")
fi
imports=()
objects=()
for name in canvas2d audio_dsp session; do
  unit="$root/stdlib/stage6/$name.runelle"
  if [[ $name == session ]]; then unit="$src/session.runelle"; fi
  "$compiler" "$unit" --lib --emit-rmi "$out/$name.rmi" -o "$out/$name.o"
  imports+=(--import-rmi "$out/$name.rmi")
  objects+=("$out/$name.o")
done
"$compiler" "$src/demo.runelle" "${imports[@]}" -o "$out/demo.o"
link=(-no-pie -Wl,-z,noexecstack "$out/runtime.o" "$src/app.c" "$src/audio.c" -l:libSDL2-2.0.so.0)
cc "${flags[@]}" "$out/demo.o" "${objects[@]}" "${link[@]}" -o "$out/demo"
cc "${flags[@]}" -Wl,--wrap=SDL_OpenAudioDevice "$src/probe.c" "${link[@]}" -o "$out/probe"
if [[ $# == 2 ]]; then
  cc "${flags[@]}" -DSESSION_DESKTOP "$src/local.c" "${link[@]}" -o "$out/local"
fi
