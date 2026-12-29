# Offline Native Mac Qualification (Runelle 1.0 RC)

This is the offline macOS source manifest and verification runbook for the
integrated Runelle 1.0 RC tree. Use a fresh private directory containing only
`tools/macos/SHA256SUMS` and the files it lists, with paths relative to its
root. Use Git blob bytes with LF line endings. The manifest excludes itself.
No Git metadata, npm packages, network access, Rosetta translation, or Windows
binaries are needed.

The manifest (`tools/macos/SHA256SUMS`) pins:

* Core interpreter and CLI (`cli.js`, `runelle/*.js`, `compiler/pure.js`,
  examples, and fixtures).
* Offline package runner, standard library JavaScript and Runelle modules,
  diagnostics, language server, and profiler.
* macOS CLI installer and smoke suite (`tools/macos/{setup.js,app.js,smoke.js,README.md,OFFLINE.md}`).
* Darwin runtime, stage 0 `arm64` seed, `x86_64` reference compiler, and the
  native Apple Silicon `arm64` 3-stage self-hosting compiler and verifier
  (`bootstrap/darwin/arm64/compiler.runelle`,
  `bootstrap/darwin/arm64/repro-check.js`, `bootstrap/prelink-validate.js`,
  `bootstrap/provenance.js`).

## Common Preflight and CLI

Run serially in a native shell (never under Rosetta). Stop on failure. Require
preinstalled Node 22+ and Apple Command Line Tools (or Xcode) with SDK and
signing tools. For scalar native builds (`smoke.js` full mode), also require a
preinstalled native stable `rustc` on `PATH` (or `RUNELLE_RUSTC`). If `rustc`
is absent, run `smoke.js --interpreter-only` and proceed with the Darwin
bootstrap checks.

    set -e
    shasum -a 256 -c tools/macos/SHA256SUMS
    sw_vers
    uname -m
    node -p '[process.platform, process.arch, process.version]'
    test "$(sysctl -in sysctl.proc_translated)" != 1
    node tools/macos/smoke.js --interpreter-only
    xcode-select -p
    xcrun clang --version
    xcrun --sdk macosx --show-sdk-version
    export RUNELLE_RUSTC="$(command -v rustc)"
    "$RUNELLE_RUSTC" -vV

## Apple Silicon (`arm64`) Only

    test "$(uname -m)" = arm64
    test "$(node -p process.arch)" = arm64
    "$RUNELLE_RUSTC" -vV | grep -Fx 'host: aarch64-apple-darwin'
    node tools/macos/smoke.js
    node bootstrap/darwin/verify.js arm64
    node bootstrap/darwin/arm64/verify.js
    node bootstrap/darwin/arm64/repro-check.js

Expect `arm64` scalar Mach-O smoke, 14 runtime cases, the stage 0 assembly
suite, and the 3-stage Darwin `arm64` self-hosting reproducibility check
(including Mach-O pre-link object validation and verified `runelle.provenance.v1`
ledger with `stage2 === stage3` raw A64, `__TEXT,__text`, full Mach-O, and
`LC_UUID`) to pass with exit code `0`.

## Intel Hardware (`x86_64`) Only

    test "$(uname -m)" = x86_64
    test "$(node -p process.arch)" = x64
    "$RUNELLE_RUSTC" -vV | grep -Fx 'host: x86_64-apple-darwin'
    node tools/macos/smoke.js
    node bootstrap/darwin/verify.js x86_64

Expect `x86_64` scalar Mach-O smoke, 14 runtime cases, and identical raw stages
2 and 3 against the pinned `x86_64` compiler (`bootstrap/darwin/compiler-f8228236.runelle`).
Intel `x86_64` qualification requires physical Intel hardware; Apple Silicon
results do not qualify Intel `x86_64`, and translated Rosetta runs are invalid.

For this integration rehearsal, the verified package includes the UTF-8
and ASCII CSV source modules. The core includes the scalar module linker.
Compiled module and Bytes experiments and the enhance report require the
full checkout. They are outside the installed CLI qualification.
