# Native Stage-6 incremental builds

Use a trusted local project and a private cache directory. The installed
`runelle2 build-graph` dispatches to its sibling `runelle2-graph`. Both
forms support the same arguments. The C++17 driver finds `rc6_3` and
`runtime-stage6-vheap.o` beside the installed tools. Linking requires a native `cc` toolchain on Unix or `link.exe` in
an x64 MSVC developer environment on Windows. Node is unnecessary.

A minimal `runelle2.json` for an application importing a library looks like this.

```json
{
  "entry": "app",
  "out": "build/app",
  "modules": [
    {"name": "app", "src": "src/main.runelle", "deps": ["math"]},
    {"name": "math", "src": "src/math.runelle"}
  ]
}
```

Declare imports explicitly in the source and their dependency edges in
the manifest. Source, cache and output paths in the manifest are relative
to the project directory. The object form of `modules` uses module names
as keys. Library mode defaults to true except on the entry.

```sh
runelle2 build-graph --project . --json
runelle2 build-graph -m runelle2.json --compile-only --target arm64-elf
runelle2-graph --module app=src/main.runelle:math --module math=src/math.runelle --entry app -o build/app
```

CLI paths are relative to the working directory. Use one manifest or a
list of `--module` arguments. The latter takes precedence. Explicit flags
`--rc6`, `--rt6`, `--cc` override `RUNELLE_RC6`, `RUNELLE_RT6` and
`RUNELLE_CC`. The compiler and runtime overrides are paths. Each tool
receives separate arguments. No shell expansion is performed. The default
target follows the graph executable's host. Only that target can link
an executable. Other targets emit objects and interfaces only.

| Host | Target |
| --- | --- |
| Linux x64 | `x64-elf` |
| Linux ARM64 | `arm64-elf` |
| Darwin ARM64 | `arm64-macho` |
| Windows x64 | `win64-coff` |

These are driver selections. Runtime qualification still requires the
matching host and toolchain. Use `.exe` names on Windows, including
`rc6_3.exe`, keep `runtime-stage6-vheap.o` as named on all hosts, and
use paths representable by the compiler's host character set. Windows
uses the ordinary MSVC toolchain and needs its `LIB` and `PATH` variables.

## Cache behavior

The driver processes up to 1024 modules in deterministic dependency order.
The shared JSON parser also bounds depth and value count. Keep builds
within the compiler's import limits. Independent processes targeting the
same private cache serialize via a directory lock on Unix and
an exclusive `.graph.lock` file on Windows. Concurrent project edits
and changes to external tools during a build are unsupported.

Use `--cache-dir` to override `.runelle-cache`. Its `graph.json` retains
the JavaScript driver's v1 fields with additional order and output hashes.
On the first native build, entries without those checks are rebuilt.
A source change recompiles its owner. Ordered transitive RMI1 HASH values
determine downstream invalidation. Only a changed link input or a missing,
changed or non-executable destination requires relinking. Preserve the
source, object and interface hashes when comparing build results.
These checks are for freshness. They do not authenticate a cache of
unknown origin. Use a fresh cache after replacing a system linker in place.

An unsuccessful build leaves the previous graph and executable in place.
Each successfully compiled object and interface can already have been
published independently. The next run verifies their bytes before reuse.

## Legacy compatibility

`--stage4-compat` uses a caller-provided compiler for the requested target
via `--rc4` or `RUNELLE_RC4`. Set `RUNELLE_RT4` to the Stage-4 runtime
object for native linking. The native installer ships Stage-6 only. The
driver performs no automatic Stage-4 bootstrap.

## Check an installed prefix

```sh
python3 tests/native-graph.py /path/to/prefix/bin
```

Optionally append a trusted Linux x64 Stage-4 compiler path and matching
runtime object to include legacy compatibility. The test runs in temporary
projects with a restricted PATH. It checks that Node is absent.

## Optional pure-Runelle planner

A Stage-6 kit with file streams and timed child capture can install
`runelle2-graph-core`. Its default read-only mode plans recompilation for a
fixed graph when the caller already has two sets of compiler-emitted RMI1
snapshots. Use matching compiler, target, options and module identities.
For example, to compare a base module and its dependent, run

```sh
runelle2-graph-core --module app old/app.rmi new/app.rmi --dep base \
  --module base old/base.rmi new/base.rmi --sources old/base.runelle new/base.runelle
```

Use `-` for a cold previous RMI. Omit `--sources` only when comparing
interfaces alone. Each output line is `compile NAME` or `skip NAME` in
dependency order. Changing only the source marks that module. Changing
an interface also marks every transitive dependent. The planner checks
the compiler's LF-framed FNV-1a payload and compares the full bytes. It
does not validate declaration types, create snapshots, compile or link.
For builds, choose the full graph driver or the explicit mode below.

The planner permits 128 modules, 1024 dependency edges, printable ASCII
module aliases without spaces or path separators, and 1 MiB per regular
file with a one-byte oversize probe. It follows the host's ordinary
path rules. Only use trusted files and keep them stable during comparison.
Run `python3 tests/native-graph-core.py /path/to/prefix/bin` for focused
checks against the installed compiler and planner.

## Opt-in pure Runelle execution on Linux x64 only

The separate `build` mode targets Linux x64 explicitly. It needs the #393
timed process ABI and #385 stream APIs. This leaves the existing C++ graph
driver, its manifests and its cache unchanged. Use the installed compiler
and runtime from one trusted kit and an absolute prefix, for example

```sh
bin="$HOME/.local/runelle2/bin"
cache="$(pwd -P)/private-build"
"$bin/runelle2-graph-core" build \
  --rc6 "$bin/rc6_3" --rt6 "$bin/runtime-stage6-vheap.o" \
  --cc /usr/bin/cc --cache-dir "$cache" --entry app --json \
  --module app src/main.runelle --dep math --module math src/math.runelle
```

Keep the five option pairs in the order shown. Use normalized absolute
tool and cache paths. Sources may also be relative to the current directory.
Avoid empty, dot and parent components. The cache must be a new or empty
directory under an existing private parent on first use. Later invocations
check its path marker. Reserve this directory exclusively for the builder.
Do not use competing writers, symlink aliases or hard links into the cache,
or put sources, tools or other valuable files inside it. The driver rejects
lexical overlaps but follows ordinary host file rules. The marker and cache
are freshness checks, not authentication. Stamps include source and tool
bytes. Keep them private.

Each module gets an object, RMI and binary stamp in this directory. A
successful link produces `$cache/app`. The command never runs that file.
The optional JSON summary contains mode, target, order, compiled, skipped
and relinked. Without it, the planner lines are followed by `link app` or
`skip link`. On a clean no-op the driver skips compilation and linking and
leaves cached files untouched.

Stamps compare length-framed bytes of arguments, actual inputs and outputs.
The ordered transitive imports carry verified RMI payloads. A body-only edit
recompiles the owner, then relinks if object bytes changed. An interface
change invalidates downstream compilations. Compiler, runtime and linker
bytes are checked. Keep PATH, assembler, system libraries and other implicit
toolchain inputs fixed or choose a fresh cache. A failed build can update
individual module caches. The linker writes a temporary image before rename.
Use the executable only after the command succeeds.

Files are limited to 1 MiB each except the linker (4 MiB) and each stamp
(8 MiB). Each child has a 60-second timeout. Each captured stream is bounded
by the runtime. Use the full driver for larger projects, cross-targets,
manifest discovery, ordinary JSON artifact paths and cache serialization.

Run `python3 tests/native-graph-build.py /path/to/prefix/bin` to compare
Linux x64 actions, objects, interfaces, linked bytes and program results
against the installed C++ driver in a temporary workspace.
