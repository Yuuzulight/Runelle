#!/usr/bin/env bash
# Linux x64. The default exporter requires no SDL headers or library.
set -euo pipefail
if [[ $# != 1 && ( $# != 2 || ${2:-} != --dummy ) ]]; then
  echo 'usage: build.sh NEW_DIRECTORY [--dummy]' >&2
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
cc -std=c11 -O2 -Wall -Wextra -Werror -Wpedantic -c \
  "$runtime" -o "$out/runtime.o"
imports=()
objects=("$out/runtime.o")
for lib in canvas2d audio_dsp; do
  "$compiler" "$root/stdlib/stage6/$lib.runelle" --lib --emit-rmi "$out/$lib.rmi" -o "$out/$lib.o"
  imports+=(--import-rmi "$out/$lib.rmi")
  objects+=("$out/$lib.o")
done
"$compiler" "$src/signal.runelle" "${imports[@]}" --lib --emit-rmi "$out/signal.rmi" -o "$out/signal.o"
imports+=(--import-rmi "$out/signal.rmi")
objects+=("$out/signal.o")
"$compiler" "$src/export.runelle" "${imports[@]}" -o "$out/export.o"
cc -no-pie -Wl,-z,noexecstack "$out/export.o" "${objects[@]}" -o "$out/scope"
if [[ $# == 2 ]]; then
  "$compiler" "$src/monitor.runelle" "${imports[@]}" -o "$out/monitor.o"
  cc -std=c11 -O2 -Wall -Wextra -Werror -no-pie -Wl,-z,noexecstack \
    "$out/monitor.o" "${objects[@]}" "$src/dummy.c" -l:libSDL2-2.0.so.0 -o "$out/monitor"
fi
