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

A Stage-6 kit with the #385 file stream API can install
`runelle2-graph-core`. This read-only command plans recompilation for a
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
Use the full graph driver for builds or changes to the graph itself.

The planner permits 128 modules, 1024 dependency edges, printable ASCII
module aliases without spaces or path separators, and 1 MiB per regular
file with a one-byte oversize probe. It follows the host's ordinary
path rules. Only use trusted files and keep them stable during comparison.
Run `python3 tests/native-graph-core.py /path/to/prefix/bin` for focused
checks against the installed compiler and planner.
