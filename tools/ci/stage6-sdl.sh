#!/usr/bin/env bash
# CI only. Build a local shared dummy driver from the same source as the scope lane.
set -euo pipefail
work=$(mktemp -d "${RUNNER_TEMP:?}/scope-sdl.XXXXXXXX")
cd "$work"
curl --proto '=https' --fail --silent --show-error -o source.tar.gz \
  https://deb.debian.org/debian/pool/main/libs/libsdl2/libsdl2_2.32.4+dfsg.orig.tar.gz
echo 'd364cded8bf41f3f503014d3fb6473f1a7077ff468da1638dae4a6bec6ef2277  source.tar.gz' | sha256sum -c -
tar xzf source.tar.gz
(
  cd SDL2-2.32.4
  ./configure --prefix="$work/sdk" --enable-shared --disable-static --disable-video-x11 \
    --disable-video-wayland --disable-alsa --disable-pulseaudio --disable-pipewire
  make -j3
  make install
)
test -f sdk/include/SDL2/SDL.h
test -f sdk/lib/libSDL2-2.0.so.0
echo "RUNELLE_SDL_PREFIX=$work/sdk" >> "${GITHUB_ENV:?}"
