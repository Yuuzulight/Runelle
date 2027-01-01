#!/bin/sh
set -eu
# Run from any directory. Use the existing Stage-6 compiler and a private build dir.
cd "$(dirname "$0")"
: "${RUNELLE_RC6:?set RUNELLE_RC6 to an absolute rc6_3 path}"
: "${OUT:?set OUT to an absolute output directory}"
case "$OUT" in /*) ;; *) exit 1;; esac
mkdir -p "$OUT"
"$RUNELLE_RC6" runelle2-registry.runelle -o "$OUT/registry.o"
runtime=../../../runtime/runtime-stage6-vheap.c
if [ ! -f "$runtime" ]; then
  runtime=../../../bootstrap/linux/x64/stage6/runtime-stage6-vheap.c
fi
tls=-lcurl
define=
if [ -n "${RUNELLE_RUNTIME_SRC:-}" ]; then
  runtime=$RUNELLE_RUNTIME_SRC
  tls=-lssl
  define=-DRN_RUNTIME_TLS
fi
cc -std=c11 ${RUNELLE_RUNTIME_SRC:+-DR6_OPENSSL} -O2 -Wall -Wextra -Werror -c "$runtime" -o "$OUT/registry-runtime.o"
c++ -std=c++17 $define -O2 -Wall -Wextra -Werror -no-pie client.cpp "$OUT/registry.o" "$OUT/registry-runtime.o" \
  "$tls" -lcrypto -Wl,-z,noexecstack,-z,relro,-z,now -o "$OUT/runelle2-registry"
