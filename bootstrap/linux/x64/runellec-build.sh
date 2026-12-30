#!/bin/sh
set -eu

# Pure POSIX zero-Node, zero-Rust, zero-GNU-as native build driver for the
# self-hosted Runelle compiler (runellec3).
#
# Usage:
#   runellec-build.sh \
#     --runellec    <path/to/runellec3> \
#     --in          <path/to/program.runelle> \
#     [--lib        <path/to/module.runelle>]... \
#     [--emit-obj   <path/to/output.o>] \
#     [--out        <path/to/output-exe>] \
#     [--runtime-obj <path/to/runtime.o>] \
#     [--entry-obj   <path/to/entry.o>]

runellec=""
runtime_obj=""
entry_obj=""
input_src=""
output_exe=""
emit_obj=""
libs_file=""

tmp="$(mktemp -d "${TMPDIR:-/tmp}/runellec-build-XXXXXX")"
trap 'rm -rf "$tmp"' EXIT INT TERM
libs_file="$tmp/libs.list"
: > "$libs_file"

usage() {
  cat >&2 <<'EOF'
Usage: runellec-build.sh --runellec <runellec3> --in <prog.runelle> [--lib <mod.runelle>]... [--emit-obj <out.o>] [--out <exe> --runtime-obj <runtime.o> --entry-obj <entry.o>]
EOF
  exit 2
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --runellec)    [ "$#" -ge 2 ] || usage; runellec="$2"; shift 2 ;;
    --runtime-obj) [ "$#" -ge 2 ] || usage; runtime_obj="$2"; shift 2 ;;
    --entry-obj)   [ "$#" -ge 2 ] || usage; entry_obj="$2"; shift 2 ;;
    --lib)         [ "$#" -ge 2 ] || usage; printf '%s\n' "$2" >> "$libs_file"; shift 2 ;;
    --in)          [ "$#" -ge 2 ] || usage; input_src="$2"; shift 2 ;;
    --out)         [ "$#" -ge 2 ] || usage; output_exe="$2"; shift 2 ;;
    --emit-obj)    [ "$#" -ge 2 ] || usage; emit_obj="$2"; shift 2 ;;
    -h|--help)     usage ;;
    *)             echo "runellec-build.sh: unknown option: $1" >&2; usage ;;
  esac
done

[ -n "$runellec" ] && [ -n "$input_src" ] || usage
if [ -z "$output_exe" ] && [ -z "$emit_obj" ]; then
  echo "runellec-build.sh: specify --out <exe> and/or --emit-obj <out.o>" >&2
  usage
fi
[ -x "$runellec" ] || { echo "runellec-build.sh: non-executable compiler: $runellec" >&2; exit 2; }
[ -r "$input_src" ] || { echo "runellec-build.sh: unreadable input: $input_src" >&2; exit 2; }

if [ -n "$output_exe" ]; then
  [ -n "$runtime_obj" ] && [ -n "$entry_obj" ] || {
    echo "runellec-build.sh: --out requires --runtime-obj and --entry-obj" >&2
    usage
  }
  [ -r "$runtime_obj" ] || { echo "runellec-build.sh: unreadable runtime object: $runtime_obj" >&2; exit 2; }
  [ -r "$entry_obj" ] || { echo "runellec-build.sh: unreadable entry object: $entry_obj" >&2; exit 2; }
fi

combined="$tmp/combined.runelle"
: > "$combined"
while IFS= read -r lib; do
  [ -n "$lib" ] || continue
  [ -r "$lib" ] || { echo "runellec-build.sh: unreadable lib: $lib" >&2; exit 2; }
  cat "$lib" >> "$combined"
  printf '\n' >> "$combined"
done < "$libs_file"
cat "$input_src" >> "$combined"
printf '\n' >> "$combined"

obj="$tmp/prog.o"
"$runellec" < "$combined" > "$obj"

if [ -n "$emit_obj" ]; then
  cp "$obj" "$emit_obj"
fi

if [ -n "$output_exe" ]; then
  cc "$runtime_obj" "$entry_obj" "$obj" -Wl,-z,noexecstack -o "$output_exe"
fi
