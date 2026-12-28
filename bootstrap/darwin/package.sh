#!/bin/sh
set -eu
unset CDPATH
[ "$#" -eq 3 ] || { echo 'usage: package.sh x86_64|arm64 INPUT OUT' >&2; exit 2; }
arch=$1
input=$2
out=$3
case "$arch" in x86_64|arm64) ;; *) exit 2 ;; esac
[ "$(uname -s)" = Darwin ] || { echo 'macOS required' >&2; exit 2; }
[ -f "$input" ] && [ -s "$input" ] || { echo 'expected nonempty input file' >&2; exit 2; }
case "$out" in /*) ;; *) out=$PWD/$out ;; esac
[ ! -e "$out" ] && [ ! -L "$out" ] || { echo 'output exists' >&2; exit 2; }
here=$(cd "$(dirname "$0")" && pwd)
tmp=$(mktemp -d "$(dirname "$out")/.runelle.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
trap 'exit 1' HUP INT TERM
if [ "$arch" = x86_64 ]; then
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
    xcrun --sdk macosx clang -arch "$arch" -mmacosx-version-min=11.0 -std=c11 -O2 \
        "$here/runtime.c" "$here/entry.S" blob.s -o program
    /usr/bin/codesign --force --sign - --timestamp=none program
    /usr/bin/codesign --verify --strict program
    ln program "$out"
)
