#!/bin/sh
set -eu
# Run from any directory. Use the existing Stage-6 compiler and a private build dir.
cd "$(dirname "$0")"
: "${RUNELLE_RC6:?set RUNELLE_RC6 to an absolute rc6_3 path}"
: "${OUT:?set OUT to an absolute output directory}"
case "$OUT" in /*) ;; *) exit 1;; esac
mkdir -p "$OUT"
"$RUNELLE_RC6" runelle2-registry.runelle -o "$OUT/registry.o"
cc -std=c11 -O2 -Wall -Wextra -Werror -c ../../../bootstrap/linux/x64/stage6/runtime-stage6-vheap.c -o "$OUT/registry-runtime.o"
c++ -std=c++17 -O2 -Wall -Wextra -Werror -no-pie client.cpp "$OUT/registry.o" "$OUT/registry-runtime.o" \
  -lcurl -lcrypto -Wl,-z,noexecstack,-z,relro,-z,now -o "$OUT/runelle2-registry"
