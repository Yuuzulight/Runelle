# Reproducible Darwin `arm64` Self-Host Build

## Platform scope

- **Verified:** Native Darwin `arm64` (Apple Silicon, no Rosetta translation).
- **Unverified:** Intel macOS `x86_64` and Windows `x64` are outside the scope of this harness and remain unverified here.

## Exact pinned inputs

All paths are relative to the repository root:

- `bootstrap/darwin/arm64/compiler.runelle` — self-hosting Runelle compiler emitting raw position-independent A64 machine code (32-bit fixed-width little-endian instruction words).
- `bootstrap/darwin/arm64/emit.js` — trusted stage 0 JavaScript seed emitter producing Darwin `arm64` assembly exporting `_blobcode`.
- `bootstrap/darwin/package.sh` — Darwin packaging script (unchanged from the pinned runtime qualification manifest).
- `bootstrap/darwin/runtime.c` — C runtime providing the five service functions (`read`, `write`, `get`, `put`, `abort`) and 1,048,576 zero-initialized `Int32` cells.
- `bootstrap/darwin/entry.S` — Darwin `arm64` entry stub setting `x28` to the service table and invoking `_blobcode`.

## Pinned compiler and signing flags

Packaging invokes `sh bootstrap/darwin/package.sh arm64 <input.s> <output>` serially (one `clang` process at a time) inside a fresh private temporary directory:

- Compiler/linker: `xcrun --sdk macosx clang -arch arm64 -mmacosx-version-min=11.0 -std=c11 -O2 runtime.c entry.S blob.s -o program`
- Signing: `/usr/bin/codesign --force --sign - --timestamp=none program`
- Verification: `/usr/bin/codesign --verify --strict program`
- Architecture check: `lipo -archs <output>` must print `arm64` alone.
- Dynamic link check: `otool -L <output>` must list only `/usr/lib/libSystem.B.dylib` (zero Node or Rust runtime dependencies).

Raw A64 blobs emitted by `stage1` and `stage2` are wrapped verbatim as `.long 0xXXXXXXXX` words under `.text`, `.p2align 2`, `.globl _blobcode` before passing to `package.sh arm64`, and the harness verifies that the resulting Mach-O binary contains the exact raw A64 byte sequence verbatim.

## Build graph (`stage1 -> stage2 -> stage3`)

```text
compiler.runelle
   |--(stage 0: node emit.js, run twice for determinism)--> stage1.s
   |                                                          |--(package.sh arm64)--> stage1 (Mach-O arm64)
   |
   +--(stage 1 native: stage1 < compiler.runelle)-----------> stage2.bin (raw A64)
   |                                                          |--(package.sh arm64)--> stage2 (Mach-O arm64)
   |
   +--(stage 2 native: stage2 < compiler.runelle)-----------> stage3.bin (raw A64)
                                                              |--(package.sh arm64)--> stage3 (Mach-O arm64)
```

- `stage1` is built from the JavaScript seed (`emit.js`) and runs natively on `arm64`.
- `stage2` is compiled entirely by native `stage1` without JavaScript or Rust.
- `stage3` is compiled entirely by self-hosted native `stage2` without JavaScript or Rust.

## SHA-256 comparison rules

`bootstrap/darwin/arm64/repro-check.js` computes and reports four independent comparisons transparently (never masking differences):

1. **Raw A64 blob equality (`stage2.bin` vs `stage3.bin`):** Required to be byte-for-byte identical. This proves the compiler fixed point independent of Mach-O container metadata.
2. **Mach-O `__TEXT,__text` section equality (`stage2` vs `stage3`):** Extracted directly from the 64-bit Mach-O `LC_SEGMENT_64` load commands and required to be byte-for-byte identical.
3. **Full signed Mach-O binary equality (`stage2` vs `stage3`):** Full-file SHA-256 of the ad-hoc signed executables. Because `package.sh` compiles to the fixed internal name `program`, `ld64` derives `LC_UUID` from linked content, and `codesign` uses `--timestamp=none`, `stage2` and `stage3` also match byte-for-byte under the verified Apple Clang / SDK toolchain. If a different macOS SDK or codesigner ever embeds distinct metadata (`LC_UUID` or `LC_CODE_SIGNATURE`), the raw binary SHA-256, `LC_UUID`, and `__TEXT,__text` section SHA-256 are all reported separately so any difference is visible.
4. **Input and stage 0 determinism:** `emit.js` is run twice on `compiler.runelle` and required to produce identical assembly bytes.

## Running verification

From the repository root on native Apple Silicon `arm64`:

```sh
node bootstrap/darwin/arm64/repro-check.js
node selfhost-repro-arm64.test.js
```

All temporary artifacts are created inside an isolated temp directory and removed automatically on exit. No generated binaries are committed to git.
