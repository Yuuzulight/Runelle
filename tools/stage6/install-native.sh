#!/bin/sh
# Build from a trusted Stage-6 Linux x64 bundle or checkout. No bootstrap,
# registry access, JS generator, or project hook runs during installation.
set -eu
export LC_ALL=C
if [ "$#" != 1 ] || [ -z "$1" ]; then
    echo 'usage: sh tools/stage6/install-native.sh NEW_PREFIX' >&2
    exit 2
fi
if [ "$(uname -sm)" != 'Linux x86_64' ]; then
    echo 'native tool installation currently requires Linux x86-64' >&2
    exit 1
fi
tools=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
root=$(CDPATH='' cd -- "$tools/../.." && pwd -P)
rc=${RUNELLE_RC6:-"$root/bin/rc6"}
case $rc in /*) ;; *) rc="$PWD/$rc" ;; esac
if [ ! -f "$rc" ] || [ ! -x "$rc" ]; then
    echo 'provide a trusted Linux x64 bin/rc6 or set RUNELLE_RC6 to the bootstrapped Stage-6 executable' >&2
    exit 1
fi
runtime="$root/runtime/runtime-stage6-vheap.c"
if [ ! -f "$runtime" ]; then
    runtime="$root/bootstrap/linux/x64/stage6/runtime-stage6-vheap.c"
fi
prefix=$1
case $prefix in /*) ;; *) prefix="$PWD/$prefix" ;; esac
if [ -e "$prefix" ] || [ -L "$prefix" ]; then
    echo "refusing to replace existing prefix: $prefix" >&2
    exit 1
fi
case ${RUNELLE_INSTALL_REGISTRY:-off} in
    off|curl|runtime) ;;
    *) echo 'RUNELLE_INSTALL_REGISTRY must be off, curl or runtime' >&2; exit 2 ;;
esac
cc=${CC:-cc}
cxx=${CXX:-c++}
parent=$(dirname -- "$prefix")
mkdir -p -- "$parent"
tmp=$(mktemp -d -- "$parent/.runelle2.XXXXXXXX")
trap 'rm -rf -- "$tmp"' EXIT
trap 'exit 1' HUP INT TERM
bin="$tmp/image/bin"
mkdir -p "$bin" "$tmp/image/stdlib/stage6"
install -m 755 "$rc" "$bin/rc6_3"
ln -s rc6_3 "$bin/rc6"
rt="$bin/runtime-stage6-vheap.o"
"$cc" -std=c11 -O2 -c "$runtime" -o "$rt"
install -m 644 "$root"/stdlib/stage6/*.runelle "$tmp/image/stdlib/stage6/"
cd "$tmp"
for module in lex expr; do
    "$bin/rc6_3" "image/stdlib/stage6/$module.runelle" --lib --emit-rmi "$module.rmi" -o "$module.o"
done
for tool in cli doc eval fmt inspect pkg test; do
    name=runelle2-$tool
    src="$tools/$name.runelle"
    if [ "$tool" = cli ]; then name=runelle2; fi
    if [ "$tool" = eval ]; then
        "$bin/rc6_3" "$src" --import-rmi lex.rmi --import-rmi expr.rmi -o "$tool.o"
        set -- lex.o expr.o
    else
        "$bin/rc6_3" "$src" -o "$tool.o"
        set --
    fi
    "$cc" -no-pie "$tool.o" "$@" "$rt" -Wl,-z,noexecstack -o "$bin/$name"
    "$bin/$name" --version
done
cd "$tools/native"
for tool in build-graph migrate lsp; do
    "$cxx" -std=c++17 -O2 "$tool.cpp" -Wl,-z,noexecstack -o "$bin/runelle2-${tool#build-}"
done
if [ "${RUNELLE_INSTALL_REGISTRY:-off}" != off ]; then
    # Match the target marker required by the separate TLS application builder.
    printf %s x64-elf > "$bin/runelle2.target"
    # Build in staging so errors never publish an incomplete SDK. Select
    # the transport explicitly even when the caller has a runtime override.
    tls_src=
    if [ "$RUNELLE_INSTALL_REGISTRY" = runtime ]; then tls_src=$runtime; fi
    RUNELLE_RUNTIME_SRC="$tls_src" RUNELLE_RC6="$bin/rc6" OUT="$tmp/registry" \
        sh "$tools/registry/build.sh"
    install -m 755 "$tmp/registry/runelle2-registry" "$bin/runelle2-registry"
fi
cd "$tmp/image"
sha256sum bin/* stdlib/stage6/*.runelle > SHA256SUMS
cd "$parent"
mv -Tn -- "$tmp/image" "$prefix"
if [ -d "$tmp/image" ]; then
    echo 'destination appeared during build, refusing to replace it' >&2
    exit 1
fi
printf 'Installed Stage-6 developer tools in %s/bin\n' "$prefix"
