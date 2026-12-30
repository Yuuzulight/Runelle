#!/bin/sh
# Build/link only. Neither helper is executed.
set -eu
cd "$(dirname "$0")"
test "$(uname -sm)" = 'Linux x86_64'
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
cc_check() {
  /usr/bin/cc -std=c11 -Wall -Wextra -Werror "$@"
}
cc_check -DEXPECT_X64 -fsyntax-only abi.c
cc_check -DRUNELLE_FRAME ../sdl-dummy/dummy.c -l:libSDL2-2.0.so.0 -o "$work/frame"
cc_check ../sdl-pcm/dummy.c -l:libSDL2-2.0.so.0 -o "$work/pcm"
sed -n 's/^CHECK(\(SDL_[[:alnum:]_]*\),.*/\1/p' ../sdl2-check.c abi.c | sort -u > "$work/checked"
test "$(wc -l < "$work/checked")" -eq 41
for helper in frame pcm; do
  nm -D -u "$work/$helper" > "$work/$helper.imports"
  grep -q ' SDL_Init' "$work/$helper.imports"
  grep -q ' SDL_Quit' "$work/$helper.imports"
done
sed -n 's/.* U \(SDL_[[:alnum:]_]*\).*/\1/p' "$work"/*.imports | sort -u > "$work/used"
comm -23 "$work/used" "$work/checked" > "$work/missing"
if test -s "$work/missing"; then
  cat "$work/missing" >&2
  exit 1
fi
echo "Linux x64 linked both helpers. All $(wc -l < "$work/used") imported SDL names have signature checks."
