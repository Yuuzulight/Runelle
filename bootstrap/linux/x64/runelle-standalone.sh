#!/bin/sh
set -eu

# Pure POSIX zero-Node, zero-Rust, zero-GNU-as standalone CLI for Runelle's
# self-hosted native developer toolchain (fmt, check, build).
#
# Usage:
#   runelle-standalone.sh [global-opts] fmt [-i|--in-place] [--check] [<file.runelle>|-]
#   runelle-standalone.sh [global-opts] check [<file.runelle>...|-]
#   runelle-standalone.sh [global-opts] build [--lib <lib.runelle>...] <entry.runelle> -o <out> [--emit-obj <out.o>]
#
# Global options (or environment variables):
#   --bin-dir <dir>        (env: RUNELLE_BIN_DIR)
#   --fmt-bin <path>       (env: RUNELLE_FMT)
#   --check-bin <path>     (env: RUNELLE_CHECK)
#   --runellec <path>      (env: RUNELLEC)
#   --runtime-obj <path>   (env: RUNELLE_RUNTIME_OBJ)
#   --entry-obj <path>     (env: RUNELLE_ENTRY_OBJ)
#   --modeb-obj <path>     (env: RUNELLE_MODEB_OBJ)

script_dir="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
bin_dir="${RUNELLE_BIN_DIR:-$script_dir}"
fmt_bin="${RUNELLE_FMT:-}"
check_bin="${RUNELLE_CHECK:-}"
runellec="${RUNELLEC:-}"
runtime_obj="${RUNELLE_RUNTIME_OBJ:-}"
entry_obj="${RUNELLE_ENTRY_OBJ:-}"
modeb_obj="${RUNELLE_MODEB_OBJ:-}"

usage() {
  cat >&2 <<'EOF'
Usage:
  runelle-standalone.sh [--bin-dir <dir>] fmt [-i|--in-place] [--check] [<file.runelle>|-]
  runelle-standalone.sh [--bin-dir <dir>] check [<file.runelle>...|-]
  runelle-standalone.sh [--bin-dir <dir>] build [--lib <lib.runelle>...] <entry.runelle> -o <out> [--emit-obj <out.o>]
EOF
  exit 2
}

resolve_tools() {
  [ -n "$fmt_bin" ]     || fmt_bin="$bin_dir/runelle-fmt"
  [ -n "$check_bin" ]   || check_bin="$bin_dir/runelle-check"
  [ -n "$runellec" ]    || runellec="$bin_dir/runellec3"
  [ -n "$runtime_obj" ] || runtime_obj="$bin_dir/runtime.o"
  [ -n "$entry_obj" ]   || entry_obj="$bin_dir/entry.o"
  [ -n "$modeb_obj" ]   || modeb_obj="$bin_dir/modeb.o"
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --bin-dir|--toolchain-dir) [ "$#" -ge 2 ] || usage; bin_dir="$2"; shift 2 ;;
    --fmt-bin)                 [ "$#" -ge 2 ] || usage; fmt_bin="$2"; shift 2 ;;
    --check-bin)               [ "$#" -ge 2 ] || usage; check_bin="$2"; shift 2 ;;
    --runellec)                [ "$#" -ge 2 ] || usage; runellec="$2"; shift 2 ;;
    --runtime-obj)             [ "$#" -ge 2 ] || usage; runtime_obj="$2"; shift 2 ;;
    --entry-obj)               [ "$#" -ge 2 ] || usage; entry_obj="$2"; shift 2 ;;
    --modeb-obj)               [ "$#" -ge 2 ] || usage; modeb_obj="$2"; shift 2 ;;
    -h|--help)                 usage ;;
    fmt|check|build)           break ;;
    *)                         echo "runelle-standalone.sh: unknown command or option: $1" >&2; usage ;;
  esac
done

[ "$#" -ge 1 ] || usage
cmd="$1"
shift

tmp="$(mktemp -d "${TMPDIR:-/tmp}/runelle-standalone-XXXXXX")"
trap 'rm -rf "$tmp"' EXIT INT TERM

case "$cmd" in
  fmt)
    in_place=0
    check_only=0
    target=""
    while [ "$#" -gt 0 ]; do
      case "$1" in
        -i|--in-place) in_place=1; shift ;;
        --check)       check_only=1; shift ;;
        --bin-dir|--toolchain-dir) [ "$#" -ge 2 ] || usage; bin_dir="$2"; shift 2 ;;
        --fmt-bin)     [ "$#" -ge 2 ] || usage; fmt_bin="$2"; shift 2 ;;
        -h|--help)     usage ;;
        -)             [ -z "$target" ] || usage; target="-"; shift ;;
        -*)            echo "runelle-standalone.sh fmt: unknown option: $1" >&2; usage ;;
        *)             [ -z "$target" ] || usage; target="$1"; shift ;;
      esac
    done
    resolve_tools
    [ -x "$fmt_bin" ] || { echo "runelle-standalone.sh: non-executable formatter: $fmt_bin" >&2; exit 2; }
    if [ -z "$target" ] || [ "$target" = "-" ]; then
      if [ "$in_place" -eq 1 ] || [ "$check_only" -eq 1 ]; then
        echo "runelle-standalone.sh fmt: --in-place and --check require a file path" >&2
        exit 2
      fi
      exec "$fmt_bin"
    fi
    [ -r "$target" ] || { echo "runelle-standalone.sh fmt: unreadable input: $target" >&2; exit 2; }
    out_file="$tmp/formatted.runelle"
    "$fmt_bin" < "$target" > "$out_file"
    if [ "$check_only" -eq 1 ]; then
      if cmp -s "$target" "$out_file"; then
        exit 0
      fi
      echo "runelle-standalone.sh fmt: needs formatting: $target" >&2
      exit 1
    fi
    if [ "$in_place" -eq 1 ]; then
      cp "$out_file" "$target"
    else
      cat "$out_file"
    fi
    ;;

  check)
    files_list="$tmp/check-files.list"
    : > "$files_list"
    count=0
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --bin-dir|--toolchain-dir) [ "$#" -ge 2 ] || usage; bin_dir="$2"; shift 2 ;;
        --check-bin)   [ "$#" -ge 2 ] || usage; check_bin="$2"; shift 2 ;;
        -h|--help)     usage ;;
        -)             printf '%s\n' "-" >> "$files_list"; count=$((count + 1)); shift ;;
        -*)            echo "runelle-standalone.sh check: unknown option: $1" >&2; usage ;;
        *)             printf '%s\n' "$1" >> "$files_list"; count=$((count + 1)); shift ;;
      esac
    done
    resolve_tools
    [ -x "$check_bin" ] || { echo "runelle-standalone.sh: non-executable checker: $check_bin" >&2; exit 2; }
    if [ "$count" -eq 0 ]; then
      out="$tmp/check.out"
      if "$check_bin" > "$out"; then
        cat "$out"
        exit 0
      else
        rc=$?
        cat "$out" >&2
        exit "$rc"
      fi
    fi
    overall=0
    while IFS= read -r target; do
      [ -n "$target" ] || continue
      out="$tmp/check.out"
      if [ "$target" = "-" ]; then
        if "$check_bin" > "$out"; then
          cat "$out"
        else
          rc=$?
          cat "$out" >&2
          overall="$rc"
        fi
      else
        if [ ! -r "$target" ]; then
          echo "runelle-standalone.sh check: unreadable input: $target" >&2
          exit 2
        fi
        if "$check_bin" < "$target" > "$out"; then
          cat "$out"
        else
          rc=$?
          printf '%s: ' "$target" >&2
          cat "$out" >&2
          overall="$rc"
        fi
      fi
    done < "$files_list"
    exit "$overall"
    ;;

  build)
    libs_file="$tmp/libs.list"
    : > "$libs_file"
    entry_src=""
    out_path=""
    emit_obj=""
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --lib)         [ "$#" -ge 2 ] || usage; printf '%s\n' "$2" >> "$libs_file"; shift 2 ;;
        -o|--out)      [ "$#" -ge 2 ] || usage; out_path="$2"; shift 2 ;;
        --in)          [ "$#" -ge 2 ] || usage; entry_src="$2"; shift 2 ;;
        --emit-obj)    [ "$#" -ge 2 ] || usage; emit_obj="$2"; shift 2 ;;
        --bin-dir|--toolchain-dir) [ "$#" -ge 2 ] || usage; bin_dir="$2"; shift 2 ;;
        --runellec)    [ "$#" -ge 2 ] || usage; runellec="$2"; shift 2 ;;
        --runtime-obj) [ "$#" -ge 2 ] || usage; runtime_obj="$2"; shift 2 ;;
        --entry-obj)   [ "$#" -ge 2 ] || usage; entry_obj="$2"; shift 2 ;;
        --modeb-obj)   [ "$#" -ge 2 ] || usage; modeb_obj="$2"; shift 2 ;;
        -h|--help)     usage ;;
        -*)            echo "runelle-standalone.sh build: unknown option: $1" >&2; usage ;;
        *)
          [ -z "$entry_src" ] || { echo "runelle-standalone.sh build: multiple entry files: $1" >&2; usage; }
          entry_src="$1"
          shift
          ;;
      esac
    done
    resolve_tools
    [ -n "$entry_src" ] || usage
    if [ -z "$out_path" ] && [ -z "$emit_obj" ]; then
      echo "runelle-standalone.sh build: specify -o <out> and/or --emit-obj <out.o>" >&2
      usage
    fi
    [ -x "$runellec" ] || { echo "runelle-standalone.sh build: non-executable compiler: $runellec" >&2; exit 2; }
    [ -r "$entry_src" ] || { echo "runelle-standalone.sh build: unreadable entry: $entry_src" >&2; exit 2; }

    combined="$tmp/combined.runelle"
    : > "$combined"
    while IFS= read -r lib; do
      [ -n "$lib" ] || continue
      [ -r "$lib" ] || { echo "runelle-standalone.sh build: unreadable lib: $lib" >&2; exit 2; }
      cat "$lib" >> "$combined"
      printf '\n' >> "$combined"
    done < "$libs_file"
    cat "$entry_src" >> "$combined"
    printf '\n' >> "$combined"

    obj="$tmp/prog.o"
    "$runellec" < "$combined" > "$obj"

    if [ -n "$emit_obj" ]; then
      cp "$obj" "$emit_obj"
    fi

    if [ -n "$out_path" ]; then
      case "$out_path" in
        *.o)
          cp "$obj" "$out_path"
          ;;
        *)
          if nm -g "$obj" | grep -q ' T runelle_bytes$'; then
            [ -r "$modeb_obj" ] || {
              echo "runelle-standalone.sh build: Mode B link requires readable modeb.o (--modeb-obj): $modeb_obj" >&2
              exit 2
            }
            cc "$modeb_obj" "$obj" -Wl,-z,noexecstack -o "$out_path"
          else
            [ -r "$runtime_obj" ] || {
              echo "runelle-standalone.sh build: Mode A link requires readable runtime.o (--runtime-obj): $runtime_obj" >&2
              exit 2
            }
            [ -r "$entry_obj" ] || {
              echo "runelle-standalone.sh build: Mode A link requires readable entry.o (--entry-obj): $entry_obj" >&2
              exit 2
            }
            cc "$runtime_obj" "$entry_obj" "$obj" -Wl,-z,noexecstack -o "$out_path"
          fi
          ;;
      esac
    fi
    ;;

  *)
    usage
    ;;
esac
