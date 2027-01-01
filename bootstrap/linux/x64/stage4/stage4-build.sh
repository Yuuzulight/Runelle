#!/bin/sh
set -eu

# Pure POSIX zero-Node, zero-Rust, zero-GNU-as build driver for Runelle Stage-4.
#
# Subcommands:
#   1. Bootstrap rc4_1 -> rc4_2 === rc4_3 from runellec3 and verify fixed point:
#      stage4-build.sh bootstrap \
#        --runellec3 <path/to/runellec3> \
#        --entry-obj <path/to/entry.o> \
#        [--runtime-obj <path/to/runtime-stage4.o>] \
#        --out-dir <dir>
#
#   2. Build a Stage-4 native executable (or .o) with optional --lib stdlib files:
#      stage4-build.sh build \
#        [--rc4 <path/to/rc4_3>] \
#        [--runtime-obj <path/to/runtime-stage4.o>] \
#        [--lib <stdlib.runelle> ...] \
#        <entry.runelle> \
#        -o <out_bin> \
#        [--emit-obj <out.o>]

script_dir="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
rc4_src="$script_dir/runellec4.runelle"
rt_src="$script_dir/runtime-stage4.c"

usage() {
  cat >&2 <<'EOF'
Usage:
  stage4-build.sh bootstrap --runellec3 <rc3> --entry-obj <entry.o> [--runtime-obj <runtime-stage4.o>] --out-dir <dir>
  stage4-build.sh build [--rc4 <rc4_3>] [--runtime-obj <runtime-stage4.o>] [--lib <mod.runelle>...] <entry.runelle> -o <out_bin> [--emit-obj <out.o>]
EOF
  exit 2
}

run_bounded() {
  timeout 20s /usr/bin/setpriv --no-new-privs /usr/bin/prlimit --cpu=10 "$@"
}

[ "$#" -ge 1 ] || usage
cmd="$1"
shift

tmp="$(mktemp -d "${TMPDIR:-/tmp}/runelle-stage4-build-XXXXXX")"
trap 'rm -rf "$tmp"' EXIT INT TERM

case "$cmd" in
  bootstrap)
    runellec3="${RUNELLEC3:-}"
    entry_obj="${RUNELLE_ENTRY_OBJ:-}"
    runtime_obj="${RUNELLE_STAGE4_RUNTIME_OBJ:-}"
    out_dir=""
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --runellec3|--runellec) [ "$#" -ge 2 ] || usage; runellec3="$2"; shift 2 ;;
        --entry-obj)            [ "$#" -ge 2 ] || usage; entry_obj="$2"; shift 2 ;;
        --runtime-obj)          [ "$#" -ge 2 ] || usage; runtime_obj="$2"; shift 2 ;;
        --out-dir)              [ "$#" -ge 2 ] || usage; out_dir="$2"; shift 2 ;;
        -h|--help)              usage ;;
        *)                      echo "stage4-build.sh bootstrap: unknown option: $1" >&2; usage ;;
      esac
    done
    [ -n "$runellec3" ] && [ -n "$entry_obj" ] && [ -n "$out_dir" ] || usage
    [ -x "$runellec3" ] || { echo "stage4-build.sh: non-executable runellec3: $runellec3" >&2; exit 2; }
    [ -r "$entry_obj" ] || { echo "stage4-build.sh: unreadable entry.o: $entry_obj" >&2; exit 2; }
    [ -r "$rc4_src" ]   || { echo "stage4-build.sh: unreadable runellec4.runelle: $rc4_src" >&2; exit 2; }
    mkdir -p "$out_dir"

    if [ -z "$runtime_obj" ]; then
      runtime_obj="$out_dir/runtime-stage4.o"
      cc -std=c11 -O2 -Wall -Wextra -Werror -c "$rt_src" -o "$runtime_obj"
    else
      [ -r "$runtime_obj" ] || { echo "stage4-build.sh: unreadable runtime-stage4.o: $runtime_obj" >&2; exit 2; }
      case "$runtime_obj" in
        "$out_dir/runtime-stage4.o") ;;
        *) cp "$runtime_obj" "$out_dir/runtime-stage4.o" ;;
      esac
    fi

    # Stage 4.1: runellec3 < runellec4.runelle > rc4_1.o -> link with runtime-stage4.o + entry.o
    run_bounded "$runellec3" < "$rc4_src" > "$out_dir/rc4_1.o"
    cc "$runtime_obj" "$entry_obj" "$out_dir/rc4_1.o" -Wl,-z,noexecstack -o "$out_dir/rc4_1"

    # Stage 4.2: rc4_1 < runellec4.runelle > rc4_2.o -> link with runtime-stage4.o
    run_bounded "$out_dir/rc4_1" < "$rc4_src" > "$out_dir/rc4_2.o"
    cc "$runtime_obj" "$out_dir/rc4_2.o" -Wl,-z,noexecstack -o "$out_dir/rc4_2"

    # Stage 4.3: rc4_2 < runellec4.runelle > rc4_3.o -> link with runtime-stage4.o
    run_bounded "$out_dir/rc4_2" < "$rc4_src" > "$out_dir/rc4_3.o"
    cc "$runtime_obj" "$out_dir/rc4_3.o" -Wl,-z,noexecstack -o "$out_dir/rc4_3"

    # Verify bit-identical fixed point
    if ! cmp -s "$out_dir/rc4_2.o" "$out_dir/rc4_3.o"; then
      echo "stage4-build.sh: FIXED-POINT MISMATCH: rc4_2.o !== rc4_3.o" >&2
      exit 1
    fi
    if ! cmp -s "$out_dir/rc4_2" "$out_dir/rc4_3"; then
      echo "stage4-build.sh: FIXED-POINT MISMATCH: rc4_2 !== rc4_3" >&2
      exit 1
    fi
    ;;

  build)
    rc4="${RUNELLE_RC4:-}"
    runtime_obj="${RUNELLE_STAGE4_RUNTIME_OBJ:-}"
    extra_objs=""
    libs_file="$tmp/libs.list"
    : > "$libs_file"
    entry_src=""
    out_bin=""
    emit_obj=""
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --rc4)         [ "$#" -ge 2 ] || usage; rc4="$2"; shift 2 ;;
        --runtime-obj) [ "$#" -ge 2 ] || usage; runtime_obj="$2"; shift 2 ;;
        --extra-obj)   [ "$#" -ge 2 ] || usage; extra_objs="${extra_objs:+$extra_objs }$2"; shift 2 ;;
        --lib)         [ "$#" -ge 2 ] || usage; printf '%s\n' "$2" >> "$libs_file"; shift 2 ;;
        --in)          [ "$#" -ge 2 ] || usage; entry_src="$2"; shift 2 ;;
        -o|--out)      [ "$#" -ge 2 ] || usage; out_bin="$2"; shift 2 ;;
        --emit-obj)    [ "$#" -ge 2 ] || usage; emit_obj="$2"; shift 2 ;;
        -h|--help)     usage ;;
        -*)            echo "stage4-build.sh build: unknown option: $1" >&2; usage ;;
        *)
          [ -z "$entry_src" ] || { echo "stage4-build.sh build: multiple entry files: $1" >&2; usage; }
          entry_src="$1"
          shift
          ;;
      esac
    done

    [ -n "$rc4" ] || rc4="$script_dir/rc4_3"
    [ -x "$rc4" ] || { echo "stage4-build.sh: non-executable rc4 compiler: $rc4" >&2; exit 2; }
    [ -n "$entry_src" ] && [ -r "$entry_src" ] || { echo "stage4-build.sh: unreadable entry: $entry_src" >&2; exit 2; }
    if [ -z "$out_bin" ] && [ -z "$emit_obj" ]; then
      echo "stage4-build.sh build: specify -o <out_bin> and/or --emit-obj <out.o>" >&2
      usage
    fi

    combined="$tmp/combined.runelle"
    : > "$combined"
    while IFS= read -r lib; do
      [ -n "$lib" ] || continue
      [ -r "$lib" ] || { echo "stage4-build.sh: unreadable lib: $lib" >&2; exit 2; }
      cat "$lib" >> "$combined"
      printf '\n' >> "$combined"
    done < "$libs_file"
    cat "$entry_src" >> "$combined"
    printf '\n' >> "$combined"

    obj="$tmp/prog.o"
    run_bounded "$rc4" < "$combined" > "$obj"

    if [ -n "$emit_obj" ]; then
      cp "$obj" "$emit_obj"
    fi

    if [ -n "$out_bin" ]; then
      case "$out_bin" in
        *.o)
          cp "$obj" "$out_bin"
          ;;
        *)
          if [ -z "$runtime_obj" ]; then
            runtime_obj="$tmp/runtime-stage4.o"
            cc -std=c11 -O2 -Wall -Wextra -Werror -c "$rt_src" -o "$runtime_obj"
          else
            [ -r "$runtime_obj" ] || { echo "stage4-build.sh: unreadable runtime-stage4.o: $runtime_obj" >&2; exit 2; }
          fi
          if [ -n "$extra_objs" ]; then
            # shellcheck disable=SC2086
            cc "$runtime_obj" $extra_objs "$obj" -Wl,-z,noexecstack -o "$out_bin"
          else
            cc "$runtime_obj" "$obj" -Wl,-z,noexecstack -o "$out_bin"
          fi
          ;;
      esac
    fi
    ;;

  *)
    usage
    ;;
esac
