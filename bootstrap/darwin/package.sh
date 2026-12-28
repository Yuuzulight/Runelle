#!/bin/sh
set -eu
unset CDPATH
objects_mode=0
if [ "${1:-}" = "--objects" ]; then
    objects_mode=1
    shift
    [ "$#" -eq 5 ] || { echo 'usage: package.sh --objects x86_64|arm64 RUNTIME_O ENTRY_O BLOB_O OUT' >&2; exit 2; }
    arch=$1
    runtime_o=$2
    entry_o=$3
    blob_o=$4
    out=$5
else
    [ "$#" -eq 3 ] || { echo 'usage: package.sh x86_64|arm64 INPUT OUT' >&2; exit 2; }
    arch=$1
    input=$2
    out=$3
fi
case "$arch" in x86_64|arm64) ;; *) exit 2 ;; esac
[ "$(uname -s)" = Darwin ] || { echo 'macOS required' >&2; exit 2; }
if [ "$objects_mode" -eq 1 ]; then
    for obj in "$runtime_o" "$entry_o" "$blob_o"; do
        [ -f "$obj" ] && [ -s "$obj" ] || { echo 'expected nonempty object file' >&2; exit 2; }
    done
else
    [ -f "$input" ] && [ -s "$input" ] || { echo 'expected nonempty input file' >&2; exit 2; }
fi
case "$out" in /*) ;; *) out=$PWD/$out ;; esac
[ ! -e "$out" ] && [ ! -L "$out" ] || { echo 'output exists' >&2; exit 2; }
here=$(cd "$(dirname "$0")" && pwd)
tmp=$(mktemp -d "$(dirname "$out")/.runelle.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
trap 'exit 1' HUP INT TERM
if [ "$objects_mode" -eq 1 ]; then
    cp "$runtime_o" "$tmp/runtime.o"
    cp "$entry_o" "$tmp/entry.o"
    cp "$blob_o" "$tmp/blob.o"
elif [ "$arch" = x86_64 ]; then
    cat < "$input" > "$tmp/code.bin"
    cat > "$tmp/blob.s" <<'ASM'
.text
.p2align 4
.globl _blobcode
_blobcode:
.incbin "code.bin"
ASM
else
    cat < "$input" > "$tmp/blob.s"
fi
(
    cd "$tmp"
    if [ "$objects_mode" -eq 0 ]; then
        xcrun --sdk macosx clang -arch "$arch" -mmacosx-version-min=11.0 -std=c11 -O2 \
            -c "$here/runtime.c" -o runtime.o
        xcrun --sdk macosx clang -arch "$arch" -mmacosx-version-min=11.0 \
            -c "$here/entry.S" -o entry.o
        xcrun --sdk macosx clang -arch "$arch" -mmacosx-version-min=11.0 \
            -c blob.s -o blob.o
        if [ "$arch" = arm64 ] && [ -f "$here/../prelink-validate.js" ] && command -v node >/dev/null 2>&1; then
            node -e '
              const fs = require("node:fs");
              const { checkMachoArm64 } = require(process.argv[1]);
              for (const f of process.argv.slice(2)) {
                const r = checkMachoArm64(fs.readFileSync(f));
                if (!r.ok) { console.error(f + ": " + r.code + ": " + r.message); process.exit(1); }
              }
            ' "$here/../prelink-validate.js" runtime.o entry.o blob.o
        fi
    fi
    xcrun --sdk macosx clang -arch "$arch" -mmacosx-version-min=11.0 \
        runtime.o entry.o blob.o -o program
    /usr/bin/codesign --force --sign - --timestamp=none program
    /usr/bin/codesign --verify --strict program
    ln program "$out"
)
