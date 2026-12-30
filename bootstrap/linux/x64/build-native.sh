#!/bin/sh
set -eu

# Pure POSIX zero-Node, zero-Rust native Linux x86-64 build driver for Runelle.
#
# Compiles a #219-compatible .runelle source file into a standalone Linux x64
# ELF executable using ONLY Runelle's pre-built native stage3 compiler (or
# native pack3 direct ELF64 emitter) plus the system linker (cc).
#
# Usage:
#   build-native.sh \
#     --runtime-obj <path/to/runtime.o> \
#     --entry-obj   <path/to/entry.o> \
#     --in          <path/to/program.runelle> \
#     --out         <path/to/output-binary> \
#     [--stage3     <path/to/stage3>] \
#     [--packager   <path/to/pack3>] \
#     [--emit-obj   <path/to/save.o>]
#
# When --packager is provided, Runelle's native ELF64 packager emits the
# relocatable object directly (zero GNU `as`). Otherwise --stage3 emits raw
# x86-64 machine code wrapped with GNU `as --64`.

runtime_obj=""
entry_obj=""
input_src=""
output_exe=""
stage3=""
packager=""
emit_obj=""

usage() {
  cat >&2 <<'EOF'
Usage: build-native.sh --runtime-obj <runtime.o> --entry-obj <entry.o> --in <prog.runelle> --out <exe> (--packager <pack3> | --stage3 <stage3>) [--emit-obj <out.o>]
EOF
  exit 2
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --runtime-obj) [ "$#" -ge 2 ] || usage; runtime_obj="$2"; shift 2 ;;
    --entry-obj)   [ "$#" -ge 2 ] || usage; entry_obj="$2"; shift 2 ;;
    --in)          [ "$#" -ge 2 ] || usage; input_src="$2"; shift 2 ;;
    --out)         [ "$#" -ge 2 ] || usage; output_exe="$2"; shift 2 ;;
    --stage3)      [ "$#" -ge 2 ] || usage; stage3="$2"; shift 2 ;;
    --packager)    [ "$#" -ge 2 ] || usage; packager="$2"; shift 2 ;;
    --emit-obj)    [ "$#" -ge 2 ] || usage; emit_obj="$2"; shift 2 ;;
    -h|--help)     usage ;;
    *)             echo "build-native.sh: unknown option: $1" >&2; usage ;;
  esac
done

[ -n "$runtime_obj" ] && [ -n "$entry_obj" ] && [ -n "$input_src" ] && [ -n "$output_exe" ] || usage
if [ -z "$packager" ] && [ -z "$stage3" ]; then
  echo "build-native.sh: specify --packager <pack3> or --stage3 <stage3>" >&2
  usage
fi

for f in "$runtime_obj" "$entry_obj" "$input_src"; do
  [ -r "$f" ] || { echo "build-native.sh: unreadable input: $f" >&2; exit 2; }
done
if [ -n "$packager" ]; then
  [ -x "$packager" ] || { echo "build-native.sh: non-executable packager: $packager" >&2; exit 2; }
else
  [ -x "$stage3" ] || { echo "build-native.sh: non-executable stage3: $stage3" >&2; exit 2; }
fi

tmp="$(mktemp -d "${TMPDIR:-/tmp}/runelle-native-XXXXXX")"
trap 'rm -rf "$tmp"' EXIT INT TERM

obj="$tmp/prog.o"

if [ -n "$packager" ]; then
  # Direct Runelle ELF64 emission: zero Node, zero Rust, zero GNU `as`.
  "$packager" < "$input_src" > "$obj"
else
  # Raw x86-64 emission via native stage3 + GNU `as` wrapper: zero Node, zero Rust.
  raw="$tmp/prog.raw"
  "$stage3" < "$input_src" > "$raw"
  cat > "$tmp/wrap.S" <<EOF
.section .runelle,"ax",@progbits
.globl _blobcode
_blobcode:
.incbin "$raw"
EOF
  as --64 -o "$obj" "$tmp/wrap.S"
fi

if [ -n "$emit_obj" ]; then
  cp "$obj" "$emit_obj"
fi

cc "$runtime_obj" "$entry_obj" "$obj" -Wl,-z,noexecstack -o "$output_exe"
