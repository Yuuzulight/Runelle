#!/bin/sh
set -eu

# Pure POSIX zero-Node, zero-Rust, zero-GNU-as unified Stage-4 developer CLI.
#
# Subcommands:
#   runelle-stage4.sh [opts] init <dir> <name> [--spell]
#   runelle-stage4.sh [opts] resolve <dir>
#   runelle-stage4.sh [opts] lock <dir>
#   runelle-stage4.sh [opts] verify-lock <dir>
#   runelle-stage4.sh [opts] build <dir> [-o <out>] [--emit-obj <out.o>]
#   runelle-stage4.sh [opts] run <dir> [-- <args...>]
#   runelle-stage4.sh [opts] test <dir>
#
# Optional network registry subcommands (delegates to tools/registry/registry-cli.js via node):
#   runelle-stage4.sh registry-serve [registry-cli args...]
#   runelle-stage4.sh publish [registry-cli args...]
#   runelle-stage4.sh fetch [registry-cli args...]
#   runelle-stage4.sh search [registry-cli args...]
#   runelle-stage4.sh yank [registry-cli args...]
#
# Global options (or environment variables):
#   --bin-dir <dir>        (env: RUNELLE_STAGE4_BIN_DIR)
#   --rc4 <path>           (env: RUNELLE_RC4)
#   --runtime-obj <path>   (env: RUNELLE_STAGE4_RUNTIME_OBJ)
#   --pkg-bin <path>       (env: RUNELLE_PKG_BIN)

script_dir="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
repo_root="$(CDPATH= cd -- "$script_dir/../../../.." && pwd)"
stdlib_s4="$repo_root/stdlib/stage4"

bin_dir="${RUNELLE_STAGE4_BIN_DIR:-$script_dir}"
rc4="${RUNELLE_RC4:-}"
runtime_obj="${RUNELLE_STAGE4_RUNTIME_OBJ:-}"
pkg_bin="${RUNELLE_PKG_BIN:-}"
pkg_bin_explicit=0
if [ -n "$pkg_bin" ]; then
  pkg_bin_explicit=1
fi

usage() {
  cat >&2 <<'EOF'
Usage:
  runelle-stage4.sh [opts] init <dir> <name> [--spell]
  runelle-stage4.sh [opts] resolve <dir>
  runelle-stage4.sh [opts] lock <dir>
  runelle-stage4.sh [opts] verify-lock <dir>
  runelle-stage4.sh [opts] build <dir> [-o <out>] [--emit-obj <out.o>]
  runelle-stage4.sh [opts] run <dir> [-- <args...>]
  runelle-stage4.sh [opts] test <dir>
  runelle-stage4.sh registry-serve [args...]
  runelle-stage4.sh publish [args...]
  runelle-stage4.sh fetch [args...]
  runelle-stage4.sh search [args...]
  runelle-stage4.sh yank [args...]

Options:
  --bin-dir <dir>        Directory containing rc4_3, runtime-stage4.o, runelle-pkg
  --rc4 <path>           Path to native Stage-4 compiler binary (rc4_3)
  --runtime-obj <path>   Path to compiled runtime-stage4.o
  --pkg-bin <path>       Path to native Stage-4 package manager binary (runelle-pkg)
EOF
  exit 2
}

run_bounded() {
  timeout 20s /usr/bin/setpriv --no-new-privs /usr/bin/prlimit --cpu=10 "$@"
}

tmp="$(mktemp -d "${TMPDIR:-/tmp}/runelle-stage4-cli-XXXXXX")"
trap 'rm -rf "$tmp"' EXIT INT TERM

resolve_compiler_tools() {
  [ -n "$rc4" ]         || rc4="$bin_dir/rc4_3"
  [ -n "$runtime_obj" ] || runtime_obj="$bin_dir/runtime-stage4.o"
  [ -x "$rc4" ]         || { echo "runelle-stage4.sh: non-executable rc4 compiler: $rc4" >&2; exit 2; }
  [ -r "$runtime_obj" ] || { echo "runelle-stage4.sh: unreadable runtime-stage4.o: $runtime_obj" >&2; exit 2; }
}

resolve_pkg_tool() {
  if [ -z "$pkg_bin" ]; then
    pkg_bin="$bin_dir/runelle-pkg"
  fi
  if [ -x "$pkg_bin" ]; then
    return 0
  fi
  if [ "$pkg_bin_explicit" -eq 1 ]; then
    echo "runelle-stage4.sh: non-executable runelle-pkg binary: $pkg_bin" >&2
    exit 2
  fi
  # Auto-compile runelle-pkg natively with rc4_3 + stdlib/stage4/* (zero JS/Rust/GNU as)
  resolve_compiler_tools
  pkg_src="$script_dir/runelle-pkg.runelle"
  [ -r "$pkg_src" ] || { echo "runelle-stage4.sh: missing runelle-pkg.runelle: $pkg_src" >&2; exit 2; }
  pkg_comb="$tmp/runelle-pkg-combined.runelle"
  : > "$pkg_comb"
  for mod in mem vec str hashmap io buf path hash; do
    mod_file="$stdlib_s4/$mod.runelle"
    [ -r "$mod_file" ] || { echo "runelle-stage4.sh: missing stdlib module: $mod_file" >&2; exit 2; }
    cat "$mod_file" >> "$pkg_comb"
    printf '\n' >> "$pkg_comb"
  done
  cat "$pkg_src" >> "$pkg_comb"
  printf '\n' >> "$pkg_comb"
  pkg_obj="$tmp/runelle-pkg.o"
  pkg_bin="$tmp/runelle-pkg"
  pkg_cli_o=""
  rt_dir="$(dirname -- "$runtime_obj")"
  if [ -r "$rt_dir/runtime-stage4-cli.o" ]; then
    pkg_cli_o="$rt_dir/runtime-stage4-cli.o"
  elif [ -r "$bin_dir/runtime-stage4-cli.o" ]; then
    pkg_cli_o="$bin_dir/runtime-stage4-cli.o"
  else
    pkg_cli_c="$script_dir/runtime-stage4-cli.c"
    pkg_cli_o="$tmp/runtime-stage4-cli.o"
    [ -r "$pkg_cli_c" ] || { echo "runelle-stage4.sh: missing runtime-stage4-cli.c: $pkg_cli_c" >&2; exit 2; }
    cc -std=c11 -O2 -c "$pkg_cli_c" -o "$pkg_cli_o"
  fi
  run_bounded "$rc4" < "$pkg_comb" > "$pkg_obj"
  cc "$runtime_obj" "$pkg_cli_o" "$pkg_obj" -Wl,-z,noexecstack -o "$pkg_bin"
}

canonical_dir() {
  if [ -d "$1" ]; then
    (CDPATH= cd -- "$1" && pwd)
  else
    printf '%s\n' "$1"
  fi
}

compile_and_link() {
  # $1=plan_file  $2=out_bin  $3=emit_obj (may be empty)
  plan_file="$1"
  out_bin="$2"
  emit_obj="$3"

  combined="$tmp/build-combined.runelle"
  : > "$combined"
  entry_file=""
  while IFS= read -r line; do
    case "$line" in
      "LIB "*)
        lib_p="${line#LIB }"
        [ -r "$lib_p" ] || { echo "runelle-stage4.sh: unreadable library: $lib_p" >&2; exit 2; }
        cat "$lib_p" >> "$combined"
        printf '\n' >> "$combined"
        ;;
      "ENTRY "*)
        entry_file="${line#ENTRY }"
        ;;
    esac
  done < "$plan_file"

  [ -n "$entry_file" ] || { echo "runelle-stage4.sh: resolve plan missing ENTRY" >&2; exit 2; }
  [ -r "$entry_file" ] || { echo "runelle-stage4.sh: unreadable entry: $entry_file" >&2; exit 2; }
  cat "$entry_file" >> "$combined"
  printf '\n' >> "$combined"

  obj="$tmp/build-prog.o"
  run_bounded "$rc4" < "$combined" > "$obj"

  if [ -n "$emit_obj" ]; then
    emit_dir="$(dirname -- "$emit_obj")"
    [ -d "$emit_dir" ] || mkdir -p "$emit_dir"
    cp "$obj" "$emit_obj"
  fi

  if [ -n "$out_bin" ]; then
    out_dir="$(dirname -- "$out_bin")"
    [ -d "$out_dir" ] || mkdir -p "$out_dir"
    case "$out_bin" in
      *.o)
        cp "$obj" "$out_bin"
        ;;
      *)
        if [ -n "${extra_objs:-}" ]; then
          # shellcheck disable=SC2086
          cc "$runtime_obj" $extra_objs "$obj" -Wl,-z,noexecstack -o "$out_bin"
        else
          cc "$runtime_obj" "$obj" -Wl,-z,noexecstack -o "$out_bin"
        fi
        ;;
    esac
  fi
}

# Parse global options before subcommand
while [ "$#" -gt 0 ]; do
  case "$1" in
    --bin-dir|--toolchain-dir) [ "$#" -ge 2 ] || usage; bin_dir="$2"; shift 2 ;;
    --rc4)                     [ "$#" -ge 2 ] || usage; rc4="$2"; shift 2 ;;
    --runtime-obj)             [ "$#" -ge 2 ] || usage; runtime_obj="$2"; shift 2 ;;
    --pkg-bin)                 [ "$#" -ge 2 ] || usage; pkg_bin="$2"; pkg_bin_explicit=1; shift 2 ;;
    -h|--help)                 usage ;;
    init|resolve|lock|verify-lock|build|run|test|registry-serve|publish|fetch|search|yank) break ;;
    *)                         echo "runelle-stage4.sh: unknown command or option: $1" >&2; usage ;;
  esac
done

[ "$#" -ge 1 ] || usage
cmd="$1"
shift

case "$cmd" in
  registry-serve|publish|fetch|search|yank)
    command -v node >/dev/null 2>&1 || { echo "runelle-stage4.sh: '$cmd' requires node (core subcommands remain zero-Node)" >&2; exit 2; }
    reg_cli="$repo_root/tools/registry/registry-cli.js"
    [ -r "$reg_cli" ] || { echo "runelle-stage4.sh: missing registry CLI: $reg_cli" >&2; exit 2; }
    reg_cmd="$cmd"
    if [ "$cmd" = "registry-serve" ]; then
      reg_cmd="serve"
    fi
    exec node "$reg_cli" "$reg_cmd" "$@"
    ;;

  init)
    proj_dir=""
    proj_name=""
    spell_flag=""
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --bin-dir|--toolchain-dir) [ "$#" -ge 2 ] || usage; bin_dir="$2"; shift 2 ;;
        --rc4)                     [ "$#" -ge 2 ] || usage; rc4="$2"; shift 2 ;;
        --runtime-obj)             [ "$#" -ge 2 ] || usage; runtime_obj="$2"; shift 2 ;;
        --pkg-bin)                 [ "$#" -ge 2 ] || usage; pkg_bin="$2"; pkg_bin_explicit=1; shift 2 ;;
        --spell)                   spell_flag="--spell"; shift ;;
        -h|--help)                 usage ;;
        -*)                        echo "runelle-stage4.sh init: unknown option: $1" >&2; usage ;;
        *)
          if [ -z "$proj_dir" ]; then
            proj_dir="$1"
          elif [ -z "$proj_name" ]; then
            proj_name="$1"
          else
            echo "runelle-stage4.sh init: unexpected argument: $1" >&2
            usage
          fi
          shift
          ;;
      esac
    done
    [ -n "$proj_dir" ] && [ -n "$proj_name" ] || usage
    resolve_pkg_tool
    if [ -n "$spell_flag" ]; then
      run_bounded "$pkg_bin" init "$proj_dir" "$proj_name" "$spell_flag"
    else
      run_bounded "$pkg_bin" init "$proj_dir" "$proj_name"
    fi
    ;;

  resolve|lock|verify-lock)
    proj_dir=""
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --bin-dir|--toolchain-dir) [ "$#" -ge 2 ] || usage; bin_dir="$2"; shift 2 ;;
        --rc4)                     [ "$#" -ge 2 ] || usage; rc4="$2"; shift 2 ;;
        --runtime-obj)             [ "$#" -ge 2 ] || usage; runtime_obj="$2"; shift 2 ;;
        --pkg-bin)                 [ "$#" -ge 2 ] || usage; pkg_bin="$2"; pkg_bin_explicit=1; shift 2 ;;
        -h|--help)                 usage ;;
        -*)                        echo "runelle-stage4.sh $cmd: unknown option: $1" >&2; usage ;;
        *)
          [ -z "$proj_dir" ] || { echo "runelle-stage4.sh $cmd: multiple directories: $1" >&2; usage; }
          proj_dir="$1"
          shift
          ;;
      esac
    done
    [ -n "$proj_dir" ] || proj_dir="."
    proj_dir="$(canonical_dir "$proj_dir")"
    resolve_pkg_tool
    run_bounded "$pkg_bin" "$cmd" "$proj_dir"
    ;;

  build)
    proj_dir=""
    out_bin=""
    emit_obj=""
    extra_objs=""
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --bin-dir|--toolchain-dir) [ "$#" -ge 2 ] || usage; bin_dir="$2"; shift 2 ;;
        --rc4)                     [ "$#" -ge 2 ] || usage; rc4="$2"; shift 2 ;;
        --runtime-obj)             [ "$#" -ge 2 ] || usage; runtime_obj="$2"; shift 2 ;;
        --extra-obj)               [ "$#" -ge 2 ] || usage; extra_objs="${extra_objs:+$extra_objs }$2"; shift 2 ;;
        --pkg-bin)                 [ "$#" -ge 2 ] || usage; pkg_bin="$2"; pkg_bin_explicit=1; shift 2 ;;
        -o|--out)                  [ "$#" -ge 2 ] || usage; out_bin="$2"; shift 2 ;;
        --emit-obj)                [ "$#" -ge 2 ] || usage; emit_obj="$2"; shift 2 ;;
        -h|--help)                 usage ;;
        -*)                        echo "runelle-stage4.sh build: unknown option: $1" >&2; usage ;;
        *)
          [ -z "$proj_dir" ] || { echo "runelle-stage4.sh build: multiple directories: $1" >&2; usage; }
          proj_dir="$1"
          shift
          ;;
      esac
    done
    [ -n "$proj_dir" ] || proj_dir="."
    proj_dir="$(canonical_dir "$proj_dir")"
    resolve_compiler_tools
    resolve_pkg_tool

    plan_file="$tmp/resolve.plan"
    run_bounded "$pkg_bin" resolve "$proj_dir" > "$plan_file"

    if [ -z "$out_bin" ] && [ -z "$emit_obj" ]; then
      base_name="$(basename -- "$proj_dir")"
      [ -n "$base_name" ] && [ "$base_name" != "/" ] || base_name="app"
      out_bin="$proj_dir/target/$base_name"
    fi
    compile_and_link "$plan_file" "$out_bin" "$emit_obj"
    ;;

  run)
    proj_dir=""
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --)                        shift; break ;;
        --bin-dir|--toolchain-dir) [ "$#" -ge 2 ] || usage; bin_dir="$2"; shift 2 ;;
        --rc4)                     [ "$#" -ge 2 ] || usage; rc4="$2"; shift 2 ;;
        --runtime-obj)             [ "$#" -ge 2 ] || usage; runtime_obj="$2"; shift 2 ;;
        --pkg-bin)                 [ "$#" -ge 2 ] || usage; pkg_bin="$2"; pkg_bin_explicit=1; shift 2 ;;
        -h|--help)                 usage ;;
        -*)                        echo "runelle-stage4.sh run: unknown option: $1" >&2; usage ;;
        *)
          if [ -z "$proj_dir" ]; then
            proj_dir="$1"
            shift
          else
            echo "runelle-stage4.sh run: pass program arguments after '--'" >&2
            usage
          fi
          ;;
      esac
    done
    [ -n "$proj_dir" ] || proj_dir="."
    proj_dir="$(canonical_dir "$proj_dir")"
    resolve_compiler_tools
    resolve_pkg_tool

    plan_file="$tmp/run-resolve.plan"
    run_bounded "$pkg_bin" resolve "$proj_dir" > "$plan_file"
    run_bin="$tmp/runelle-stage4-run-bin"
    compile_and_link "$plan_file" "$run_bin" ""
    run_bounded "$run_bin" "$@"
    ;;

  test)
    proj_dir=""
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --bin-dir|--toolchain-dir) [ "$#" -ge 2 ] || usage; bin_dir="$2"; shift 2 ;;
        --rc4)                     [ "$#" -ge 2 ] || usage; rc4="$2"; shift 2 ;;
        --runtime-obj)             [ "$#" -ge 2 ] || usage; runtime_obj="$2"; shift 2 ;;
        --pkg-bin)                 [ "$#" -ge 2 ] || usage; pkg_bin="$2"; pkg_bin_explicit=1; shift 2 ;;
        -h|--help)                 usage ;;
        -*)                        echo "runelle-stage4.sh test: unknown option: $1" >&2; usage ;;
        *)
          [ -z "$proj_dir" ] || { echo "runelle-stage4.sh test: multiple directories: $1" >&2; usage; }
          proj_dir="$1"
          shift
          ;;
      esac
    done
    [ -n "$proj_dir" ] || proj_dir="."
    proj_dir="$(canonical_dir "$proj_dir")"
    resolve_compiler_tools
    resolve_pkg_tool

    plan_file="$tmp/test-resolve.plan"
    run_bounded "$pkg_bin" resolve-tests "$proj_dir" > "$plan_file"

    libs_comb="$tmp/test-libs.runelle"
    tests_list="$tmp/tests.list"
    : > "$libs_comb"
    : > "$tests_list"
    test_total=0
    while IFS= read -r line; do
      case "$line" in
        "LIB "*)
          lib_p="${line#LIB }"
          [ -r "$lib_p" ] || { echo "runelle-stage4.sh test: unreadable library: $lib_p" >&2; exit 2; }
          cat "$lib_p" >> "$libs_comb"
          printf '\n' >> "$libs_comb"
          ;;
        "TEST "*)
          test_p="${line#TEST }"
          printf '%s\n' "$test_p" >> "$tests_list"
          test_total=$((test_total + 1))
          ;;
      esac
    done < "$plan_file"

    if [ "$test_total" -eq 0 ]; then
      echo "runelle-stage4.sh test: no tests declared in manifest: $proj_dir" >&2
      exit 2
    fi

    passed=0
    failed=0
    idx=0
    while IFS= read -r test_p; do
      [ -n "$test_p" ] || continue
      [ -r "$test_p" ] || { echo "runelle-stage4.sh test: unreadable test: $test_p" >&2; exit 2; }
      idx=$((idx + 1))
      t_src="$tmp/test-$idx.runelle"
      t_obj="$tmp/test-$idx.o"
      t_bin="$tmp/test-$idx-bin"
      cat "$libs_comb" "$test_p" > "$t_src"
      printf '\n' >> "$t_src"
      run_bounded "$rc4" < "$t_src" > "$t_obj"
      cc "$runtime_obj" "$t_obj" -Wl,-z,noexecstack -o "$t_bin"
      if run_bounded "$t_bin"; then
        echo "PASS $test_p"
        passed=$((passed + 1))
      else
        rc=$?
        echo "FAIL $test_p (exit $rc)" >&2
        failed=$((failed + 1))
      fi
    done < "$tests_list"

    echo "stage4 test summary: $passed/$test_total passed"
    if [ "$failed" -gt 0 ]; then
      exit 1
    fi
    ;;

  *)
    usage
    ;;
esac
