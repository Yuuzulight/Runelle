#!/usr/bin/env bash
# Native Linux x64, from a trusted installed prefix. New output directory only.
set -euo pipefail
if [[ $# != 2 && $# != 3 ]]; then
  echo 'usage: bash accept.sh PREFIX NEW_OUTPUT [SDL_INCLUDE]' >&2
  exit 2
fi
[[ $(uname -sm) == 'Linux x86_64' ]]
src=$(cd "$(dirname "$0")" && pwd)
sdk=$(cd "$1" && pwd)
(cd "$sdk" && sha256sum --check --strict --quiet SHA256SUMS)
[[ $(<"$sdk/bin/runelle2.target") == x64-elf ]]
if [[ $# == 3 ]]; then
  include=$(cd "$3" && pwd)
  [[ -f "$include/SDL2/SDL.h" ]]
fi
mkdir -- "$2"
cd "$2"
rc="$sdk/bin/rc6"
compile() {
  local file=$1 name=$2
  shift 2
  "$rc" "$file" --target x64-elf --lib --emit-rmi "$name.rmi" "$@" -o "$name.o"
}
for name in utf8 canvas2d; do
  compile "$sdk/stdlib/stage6/$name.runelle" "$name"
done
compile "$src/field.runelle" field --import-rmi utf8.rmi --import-rmi canvas2d.rmi
compile "$src/software.runelle" software
"$rc" "$src/replay.runelle" --target x64-elf --import-rmi field.rmi \
  --import-rmi software.rmi --import-rmi canvas2d.rmi -o replay.o
common=(-no-pie -Wl,-z,noexecstack replay.o field.o utf8.o canvas2d.o "$sdk/bin/runtime-stage6-vheap.o")
cc "${common[@]}" software.o -o software
python3 "$src/check.py" ./software
if [[ $# == 3 ]]; then
  compile "$src/dummy.runelle" dummy
  cmp software.rmi dummy.rmi
  flags=(-std=c11 -Wall -Wextra -Werror -Wpedantic -O2 "-I$include")
  if [[ ${SANITIZE:-0} == 1 ]]; then
    flags+=(-fsanitize=address,undefined -fno-sanitize-recover=all -fno-omit-frame-pointer)
  fi
  for name in dummy fault; do
    args=()
    if [[ $name == fault ]]; then
      flags+=(-DREJECT_SECOND)
      args+=(--fault)
    fi
    cc "${flags[@]}" "${common[@]}" dummy.o "$src/dummy.c" -l:libSDL2-2.0.so.0 -o "$name"
    python3 "$src/check.py" "./$name" "${args[@]}"
  done
fi
