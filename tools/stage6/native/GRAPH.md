# Incremental builds on Linux x64

Use a trusted local project and a private cache directory. The installed
`runelle2 build-graph` dispatches to its sibling `runelle2-graph`. Both
forms support the same arguments. The C++17 driver finds `rc6_3` and
`runtime-stage6-vheap.o` beside the installed tools. Linking a Linux x64
program also needs a native `cc` toolchain. Node is unnecessary.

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
receives separate arguments. No shell expansion is performed. Only
`x64-elf` links an executable. `win64-coff`, `arm64-macho` and
`arm64-elf` emit objects and interfaces only.

## Cache behavior

The driver processes up to 1024 modules in deterministic dependency order.
The shared JSON parser also bounds depth and value count. Keep builds
within the compiler's import limits. Independent processes targeting the
same private cache serialize via a directory lock. Concurrent project edits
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
object for Linux linking. The native installer ships Stage-6 only. The
driver performs no automatic Stage-4 bootstrap.

## Check an installed prefix

```sh
python3 tests/native-graph.py /path/to/prefix/bin
```

Optionally append a trusted Linux x64 Stage-4 compiler path and matching
runtime object to include legacy compatibility. The test runs in temporary
projects with only the assembler, linker and C driver on PATH.
