# Runelle on macOS

Source-only preview. Use native Node 22 (reference 22.23.4) on Apple silicon
or Intel. From the checkout root, choose a new directory under an existing
private parent. No npm dependencies, elevated privileges or shell profile edits.

    node tools/macos/setup.js "$HOME/Runelle local"
    export PATH="$HOME/Runelle local:$PATH"
    runelle-cli check example.runelle
    runelle-cli run example.runelle
    runelle-cli run span.runelle

Expect OK, Hello, Runelle! and 13. Setup copies the standalone JS interpreter
and CLI, independent of the checkout. Keep node on PATH. Pass caller-relative
or absolute source paths. Package commands use the installed standard library by default. Examples remain in the checkout.
Use a fresh directory to upgrade or retry a partial setup.

## Run the statistics example

On macOS, both `experimental-win64-statistics` and
`experimental-linux-x64-statistics` report `UnsupportedTarget` for a
well-formed invocation. Neither backend ships in this source install.
Use the interpreter with the installed libraries. From the checkout root
or the offline source directory, using the prefix above, run

    runelle-cli run-modules examples/statistics/digits.runelle --input examples/statistics/sample.txt \
      "$HOME/Runelle local/stdlib/ascii.runelle" "$HOME/Runelle local/stdlib/bounds.runelle"

The supplied LF sample prints `bytes=10 digits=4 digitSum=12`.

## Generate a command-line application

Install Xcode Command Line Tools (xcode-select --install) and native stable
Rust with rustc on PATH (repository reference 1.99.0). An absolute path in
RUNELLE_RUSTC selects a different compiler. Use trusted tool and output
directories. No Homebrew prefix, PowerShell, MSVC or bootstrap is required.

    runelle-cli native compiler/digit.runelle
    runelle-cli build sum.runelle "$HOME/Sum example"
    "$HOME/Sum example"

Expect true and 10. Native builds temporarily and executes. Build creates a
new Mach-O executable using the existing scalar Rust emitter and system linker.
It requires a local filesystem with hard links and an existing parent. Existing
outputs are refused. If cleanup fails after linking, inspect the destination
before retrying. The executable needs neither Node nor Rust at runtime.
Arithmetic faults print to stderr and exit 1. Only closed scalar Int and Bool
programs qualify. Use run or run-modules for data, strings, bytes and libraries.
Host jobs use the demo interpreter. The Windows x64 direct backend remains
Windows-only. No GUI bundle, universal binary, distribution signing, notarization
or cross-version deployment guarantee. Node architecture selects the Rust target
each invocation. Avoid Rosetta for native Apple silicon verification.

## Native Mac verification

Run separately on physical Apple silicon and Intel Macs from a clean checkout
with LF sample data. Record the commit, OS, hardware, tool versions and output.

    git rev-parse HEAD
    sw_vers
    uname -m
    node -p 'process.version + " " + process.arch'
    node tools/macos/smoke.js --interpreter-only
    xcode-select -p
    xcrun --find clang
    rustc -vV
    node tools/macos/smoke.js

Expect arm64 / arm64 / aarch64-apple-darwin or x86_64 / x64 /
x86_64-apple-darwin for uname, Node and rustc host. Require both Passed
lines and exit 0 per machine. Full smoke checks the installed CLI outside
the checkout, spaces in paths, statistics input, scalar parity, lipo architecture,
minimal PATH execution, existing output preservation, unsupported data and overflow.
For compiler override coverage repeat with RUNELLE_RUSTC="$(command -v rustc)"
exported. A translated run cannot qualify Intel hardware.
