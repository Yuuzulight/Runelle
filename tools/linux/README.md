# Linux x64 scalar command-line applications (source checkout)

Experimental additive Linux entry point, distinct from the direct Windows
COFF compiler and the Darwin self-hosted bootstrap. From a trusted full
Runelle checkout, with installed native x64 Node 22+, native stable Rust
and a GNU libc-compatible system linker:

    node cli.js check sum.runelle
    node cli.js native sum.runelle
    node cli.js build sum.runelle "$HOME/Sum example"
    "$HOME/Sum example"

Expect OK followed by 10 and 10. Build produces a **Rust-backed ELF64 x86-64
Linux executable**, not a new Runelle native instruction emitter or optimized
Typed IR backend. The executable does not require Node or rustc at runtime,
but it does need its target's applicable system libraries. There is no
installer, other Linux architecture, musl/cross-distro distribution,
notarization, cross-compilation or cross-platform ABI promise here.

Only the existing closed scalar Int32 and Bool subset qualifies; source
types, parser restrictions, shared fuel, checked arithmetic and evaluation
order do not change. Use the pure interpreter for byte input, strings,
modules and aggregate data. The compiled program has no host capability
or implicit I/O beyond its result/fault streams. Existing macOS and Windows
commands are unchanged.

## Compiler and output selection

The Linux builder selects the first executable rustc on absolute PATH entries,
or an explicit absolute `RUNELLE_RUSTC` path. Relative and empty PATH
entries are ignored. An explicit literal `rustc` selects PATH discovery.
Use a trusted installed compiler and linker; no shell, package manager,
installer or toolchain download is invoked. Modern rustup proxies receive
`RUSTUP_AUTO_INSTALL=0`; use a current rustup or a direct installed rustc.
The compiler is selected once per build, and its `-vV` host must be
`x86_64-unknown-linux-gnu` when queried in the same build stage.

A private directory in the output's existing parent contains the generated
Rust and its executable. The builder checks the ELF header's format and
architecture, then publishes via a hard link. It will not overwrite an
existing file or symlink. Use an existing trusted parent directory on a
filesystem that supports hard links. Temporary files are removed in normal
success and failure cleanup; if cleanup itself fails, inspect the intended
output before retrying.

`native` builds into a private temporary directory, runs the binary, and
checks the exact result or fault streams, then cleans up. Native Int and Bool
values are typed JSON results for this Linux entry, with the existing
`--format=json` CLI envelope. Compile/native invocation time and output
are bounded. Compiler failure details and paths are not dumped into JSON;
the stable command diagnostics distinguish missing compiler, bad compiler
path, host mismatch, compiler timeout/failure, invalid output ELF, and
execution/protocol failure. Arithmetic faults use existing Overflow,
Division and Limit outcomes.

This is not a sandbox or proof of a generated executable. Supply a trusted
toolchain, filesystem and environment.

## Qualification

Run in a native Linux x64 environment:

    uname -m
    node -p '[process.platform,process.arch,process.version]'
    rustc -vV
    node --test linux-native-cli.test.js

The test starts from outside the checkout with spaces in source/output
paths, exercises real ELF output, strict result/fault streams, typed JSON,
a minimal runtime PATH, missing/wrong compiler, existing-output and symlink
preservation, unsupported source before compiler invocation, no-write
failure and temp cleanup. It runs in the existing Linux CI test suite,
not a duplicate matrix. Runtime and installation performance are not
measured by these tests.
