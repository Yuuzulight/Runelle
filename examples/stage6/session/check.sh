#!/usr/bin/env bash
# Run only the dummy targets. The optional desktop client is never launched.
set -euo pipefail
src=$(cd "$(dirname "$0")" && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
"$src/build.sh" "$tmp/build" --local-kit
mkdir "$tmp/relocated bins"
cd "$tmp/relocated bins"
cp ../build/{demo,probe} .
for exe in demo probe; do
  readelf -W -l "$exe" | grep -E 'GNU_STACK.* RW ' >/dev/null
  if nm "$exe" | grep -w app_desktop >/dev/null; then exit 1; fi
done
run() {
  env -i SDL_VIDEODRIVER=invalid SDL_AUDIODRIVER=invalid \
    ASAN_OPTIONS=detect_leaks=1:halt_on_error=1 UBSAN_OPTIONS=halt_on_error=1 \
    /usr/bin/timeout 8 "$@" >../out 2>../err || {
      status=$?
      cat ../err >&2
      return "$status"
    }
  test ! -s ../err
}
reject() {
  local status=0
  run ./demo "$@" || status=$?
  test "$status" = 2 && test ! -s ../out && test ! -s ../err
}
reject
reject --dummy extra
reject --x11
printf '2\n' >../expected
for round in 1 2; do
  run ./probe
  test ! -s ../out
  run ./demo --dummy
  cmp ../out ../expected
done
echo 'SDL dummy probe and two-session Runelle client passed twice'
