# Darwin arm64 Self-Hosting Bootstrap

Verified on native Apple Silicon (`darwin-arm64`, no Rosetta translation).
See [REPRODUCIBLE.md](REPRODUCIBLE.md) for full build graph and comparison rules.

## Scope

- **Verified:** Native Apple Silicon Darwin `arm64` stage 0 seed emission,
  stage 1 -> stage 2 -> stage 3 self-hosting fixed point (`stage2 === stage3`
  raw A64 machine code, `__TEXT,__text`, full ad-hoc signed Mach-O binary,
  and `LC_UUID`), Mach-O pre-link object validation, and verified
  `runelle.provenance.v1` ledger emission.
- **Unverified here:** Intel macOS `x86_64` and Windows `x64` are outside this
  Darwin `arm64` self-host pipeline.

## Quick Verification

From the repository root on native Apple Silicon `arm64` with native `arm64`
Node and Xcode Command Line Tools:

    node bootstrap/darwin/arm64/verify.js
    node bootstrap/darwin/arm64/repro-check.js
    node selfhost-repro-arm64.test.js

`repro-check.js` runs in an isolated temporary directory (cleaned on exit) and:

1. Runs stage 0 (`bootstrap/darwin/arm64/emit.js`) twice on
   `bootstrap/darwin/arm64/compiler.runelle` to verify deterministic assembly.
2. Compiles and validates relocatable `arm64` Mach-O objects (`runtime.o`,
   `entry.o`, `stage1.o`, `stage2.o`, `stage3.o`) with
   `bootstrap/prelink-validate.js` (`validateMachoArm64`).
3. Builds `stage1` via `bootstrap/darwin/package.sh arm64`, compiles `stage2`
   natively with `stage1`, and self-compiles `stage3` natively with `stage2`.
4. Verifies `lipo -archs` (`arm64`), `codesign --verify --strict`, `otool -L`
   (`/usr/lib/libSystem.B.dylib` only — zero Node or Rust runtime dependencies),
   and byte-for-byte equality of `stage2` and `stage3` raw A64 and `__TEXT,__text`.
5. Emits and self-verifies a canonical `runelle.provenance.v1` ledger via
   `bootstrap/provenance.js` marking `darwin-arm64` verified and leaving
   `darwin-x86_64` and `windows-x64-msvc` explicitly unverified.

Pass `--json` to `repro-check.js` for machine-readable output (including the
pre-link validation summary and verified provenance ledger), or
`--ledger-out <path>` to write the canonical provenance ledger to disk.

## Stage 0 Seed Contract and Limits

`bootstrap/darwin/arm64/emit.js` is the trusted JavaScript stage 0 seed
following `bootstrap/seed.js` and `bootstrap/fixtures/PARAMS.md`. It accepts
`system`, lowercase names, signed decimal `Int32`, zero to four `Int`
parameters, previously declared or recursive `art`s, mandatory `else`, `while`,
and one entry (`main` or final `return`). Comparisons yield `Int` `0` or `1`.
Arithmetic traps on signed overflow (exit `3`), bounds traps exit `2`, and
call-depth exhaustion traps exit `5`.

Apple assembly exports `_blobcode`. Runtime (`bootstrap/darwin/runtime.c` and
`bootstrap/darwin/entry.S`) supplies `x28` pointing to five C ABI function
pointers at byte offsets `0/8/16/24/32` for `read`/`write`/`get`/`put`/`abort`.
Arguments use `w0` then `w1`, result `w0`. `abort` never returns. Runtime
preserves `x27` and `x28`. Entry saves and restores `x27`, using `w27` for 512
calls excluding entry. Frames save `x29` and `LR`, keeping `SP` 16-byte aligned.
Private `art` arguments are pushed left to right in 16-byte slots, last at
`FP+16`, caller cleaned. Register `x18` is never used.

## Stage 2 / Stage 3 Self-Hosted Compiler

`bootstrap/darwin/arm64/compiler.runelle` emits raw position-independent 32-bit
little-endian A64 machine code directly, supports both `system` and `program`
headers, `form` nominal structs, `bind` locals, `limit` loop budgets, and passes
the full positive, negative, and tamper conformance suite in
`selfhost-repro-arm64.test.js` under a minimal `PATH=/usr/bin:/bin` environment.
