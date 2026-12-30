# Reproducible Linux `x64` 3-Stage Self-Hosting Build

## Platform scope

- **Verified:** Native Linux `x64` (`ubuntu` 24.04, GCC `13.3.0`, glibc `2.39`, GNU Binutils `2.42`).
- **Companion target:** Darwin `arm64` 3-stage self-hosting lives under `bootstrap/darwin/arm64/`.

## Build graph (zero Node and zero Rust in stages 1 -> 2 -> 3)

```text
bootstrap/compiler.runelle (historical)
   |--(stage 0: node bootstrap/seed.js, only step using JS)--> seed.bin --> stage0
   |
   |--(stage 1 native: stage0 < historical)------------------> hist
   |--(stage 1 native: stage0 < package.runelle)-------------> pack0 (Runelle ELF64 emitter)
   |--(stage 1 native: pack0  < #219 snapshot)---------------> stage1.o (NO GNU as!)
   |--(stage 1 native: hist   < #219 snapshot)---------------> stage1.bin --> stage1
   |
   |--(stage 2 self-hosted: stage1 < #219)-------------------> stage2.bin (54,047 B raw x64) --> stage2
   |--(stage 2 self-hosted: pack0  < package.runelle)--------> pack2.o    (22,536 B ELF64, NO GNU as!) --> pack2
   |
   |--(stage 3 fixed point: stage2 < #219)-------------------> stage3.bin (=== stage2.bin) --> stage3 (=== stage2)
   +--(stage 3 fixed point: pack2  < package.runelle)--------> pack3.o    (=== pack2.o)    --> pack3  (=== pack2)
```

## Exact pinned invariants

- `stage2.bin === stage3.bin`: `3b5925c8ddcf01233167feb499df7b78ef509d96f687694a0a88127901904aaf` (`54,047` B raw x86-64)
- `stage2.o === stage3.o`: `eb7ce7f18414e43c0b3c5b84884cdb00bfe281708569f1459f87e494d8d87021` (`54,736` B ELF64)
- `pack2.o === pack3.o`: `b2b5c3c5a6385e8195c808af46091874788a0eb4d3800d67510214d8c0f3880d` (`22,536` B ELF64 emitted directly by Runelle, zero GNU `as`)
- `snapshot.o` emitted by `pack0`: `05fb497d403f6314f034c596cda93721e82a810f9fdad930cb21dcf542ebc889` (`55,232` B ELF64, byte-for-byte equal to GNU `as`)
- `entry.o`: `7c7a16f2e163484614b3c3f9bea3bf6e52e8b44de0f34f983cd056ff0256afab`
- Full linked executables `stage2 === stage3` and `pack2 === pack3` match bit-for-bit within each run AND across two independent clean builds (`runA === runB`).
- Only dynamic dependency is `libc.so.6` (`GNU_STACK RW`, zero `TEXTREL`/`RPATH`/`RUNPATH`, zero `RWE` LOAD segments).

## Conformance & Provenance

- `stage3` compiles and runs a native conformance suite (arithmetic, signed `Int32` extrema, `band`/`shr`, `while`, `if/else`, `get`/`put`, `read`/`write`, recursion, `abort(2)`, `form` declaration, depth 128/129 boundary, malformed syntax rejections) plus compiles `parse.runelle`, `root.runelle`, `storageParse`, `storageRoot`, `selfhostParse` (v12), and `selfhostRoot` (v12) to their exact pinned raw x86-64 bytes.
- Pure POSIX zero-Node, zero-Rust driver `bootstrap/linux/x64/build-native.sh` is exercised under `PATH=/usr/bin:/bin` (no `node`, no `rustc`) in both `--packager pack3` (direct ELF64, zero GNU `as`) and `--stage3 stage3` modes.
- Emits and verifies a canonical `runelle.provenance.v1` ledger using `bootstrap/provenance.js`.

## Running

```sh
node bootstrap/linux/x64/repro-check.js
node --test bootstrap/linux/x64/selfhost-repro-linux-x64.test.js

# Standalone native build (zero Node, zero Rust):
PATH=/usr/bin:/bin ./bootstrap/linux/x64/build-native.sh \
  --runtime-obj runtime.o --entry-obj entry.o \
  --packager pack3 --in program.runelle --out program
```
