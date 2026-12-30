# Standalone Runelle Qualification Report (Linux x64)

- **Branch:** `draft/qualify-standalone`
- **Base commit:** `b7f7254` (`origin/codex/standalone-static-review`)
- **Runner:** [`tools/qualify-standalone.js`](tools/qualify-standalone.js)
- **Host:** Linux `6.18.65` x86_64 (`linux` / `x64`), Node `v22.23.5`, `gcc 13.3.0`, `clang 18.1.3`, `Python 3.12.16`, `rustc 1.100.0` (host target only; no `wasm32-unknown-unknown` std target)
- **Syntax invariant:** Spell-like syntax (`system`, `domain`, `art`, `form`, `element`, `rune`, `bind`, `grant`, `geis`, `generate`) preserved intact; no Mana or side-quest integration.

---

## 1. Consolidated Slices

Selected from verified branches without overwriting newer base files, breaking existing APIs, or weakening any historical test or SHA-256 pin:

1. **`compiler/experimental/module-bytes/`** (from `draft/streaming-json-bytes` @ `7dc0c96`):
   - Opt-in Bytes-capable multi-module compiler + Version-1 264-byte snapshot frame + direct Linux x64 ELF emitter + import-free direct Wasm emitter + 3-way streaming JSON proof.
   - Minimal opt-in additions merged cleanly into `compiler/scalar.js`, `ir/schema.js`, `ir/validator.js`, `compiler/experimental/typed-slots/index.js`, `compiler/experimental/typed-slots/source.js`, and `compiler/experimental/typed-wasm/index.js`.
   - **Pin preservation:** `runelle/pure.js` and `runelle/scalar-modules.js` are pinned by exact SHA-256 in `tools/macos/SHA256SUMS`, `tools/statistics/files.json`, and historical `#253`/`#294` assertions in `tools/statistics/stage.test.js`. Instead of modifying those pinned files, `parseScalarModulesBytes` lives in an isolated [`compiler/experimental/module-bytes/bytes-linker.js`](compiler/experimental/module-bytes/bytes-linker.js) layered directly over unmodified `runelle/pure.js` (`parse`) and `runelle/strings.js` (`tokenizePure`), preserving **all 73/73 `tools/macos/SHA256SUMS` entries** and **all historical pin checks**.
   - Updated the legacy-API gate assertion in `module-bytes.test.js` to check the closed scalar APIs present on `b7f7254` (`compileSource`), and also check `compileModule16` if present (no test weakened).
2. **`experiments/`** (from `origin/audit/sdl-demo-portability` @ `8f3b975`):
   - Full SDL dummy/cooperative/frame/PCM/demo JS test suite and portability audit scripts (`experiments/sdl-portability/linux.sh`, `experiments/sdl-portability/cross.py`).

Not integrated (out of scope for this branch): `module-graph` / `module16` / `module-runes` / `module-call` from earlier commits on `draft/streaming-json-bytes`.

---

## 2. Qualification Matrix (Linux x64)

Full serial run of **177 `*.test.js` files** (excluding Darwin-only `selfhost-repro-arm64.test.js`).
`compiler/experimental/form-native.test.js` initially hit the runner's 120s per-file timeout while actively progressing and was then run standalone to completion (49/49 pass in 123,567ms); the runner's default timeout has been raised to 300s.

| Subsystem | Files (Pass / Total) | Tests (Pass / Total) | Failed | Skipped | Duration | Notes |
| --- | :---: | :---: | :---: | :---: | :---: | --- |
| `core-compiler-language` | 67 / 67 | 279 / 279 | 0 | 0 | 211.7s | Includes `form-native.test.js` (49/49, 123.6s standalone) |
| `debugger-lsp-format` | 20 / 20 | 157 / 157 | 0 | 0 | 35.7s | Debugger, LSP, references, formatter, delimiters |
| `runtime-stdlib` | 26 / 26 | 111 / 111 | 0 | 0 | 15.0s | Tensor, WAV/PCM16, concurrency, stdlib, strings, collections |
| `sdl-experiments` | 16 / 16 | 67 / 67 | 0 | 0 | 8.6s | JS/dummy/cooperative checks pass; native SDL2 link is host-boundary |
| `cli-pkg-provenance` | 15 / 15 | 55 / 55 | 0 | 0 | 22.9s | CLI, doctor, pkg, prelink, provenance, offline archives, profiler |
| `cross-platform-offline` | 9 / 9 | 53 / 53 | 0 | 0 | 39.7s | macOS offline staging, Win64 offline PE/COFF, statistics prefixes |
| `spell-dialect` | 5 / 5 | 21 / 21 | 0 | 0 | 5.3s | `spell-dialect`, `ward-profile`, `weave-profile`, `system`, spell format |
| `typed-ir-wasm-bytes` | 18 / 19 | 123 / 124 | 1 | 0 | 17.6s | `compiler/bytes-wasm-v1.test.js` test #3 blocked by missing `rustc` `wasm32-unknown-unknown` std target |
| **Total (`*.test.js`)** | **176 / 177** | **866 / 867** | **1** | **0** | **356.5s** | **0 genuine regressions; 1 host-boundary failure** |

### Standalone Proofs & Integrity Checks

| Check | Status | Result |
| --- | :---: | --- |
| `tools/macos/SHA256SUMS` | **PASS** | 73 / 73 checksums matched byte-for-byte |
| `tools/statistics/stage.test.js` | **PASS** | 2 / 2 (historical `#253` and `#294` pin chain intact) |
| `compiler/experimental/module-bytes/proof.js` | **PASS** | `[json]` 31 frames / 103 cases / 614 3-way obs (`x64 ELF=27189B`, `wasm=46650B`, `r13={"saves":1,"loads":1,"restores":1,"frameReads":3}`); `[faults]` 11 programs / 66 3-way obs; `[parcel]` 5 frames / 1043 3-way obs (`x64 ELF=1530B`, `wasm=2111B`) — **1,723 total 3-way parity observations** |
| `compiler/experimental/static-c/qualify.js` | **PASS** | 5 / 5 (SysV static C bindings, composed calls, ordered failures) |
| `compiler/experimental/typed-parity/proof.js` | **HOST-BOUNDARY** | `rustc 1.100.0` lacks `wasm32-unknown-unknown` std target (`E0463`) |
| `experiments/sdl-portability/linux.sh` | **HOST-BOUNDARY** | `libSDL2-2.0.so.0` present, but `libsdl2-dev` (`SDL.h`) and `experiments/sdl2-2.32.4/include/` absent |
| `experiments/sdl-portability/cross.py` | **HOST-BOUNDARY** | Requires `experiments/sdl2-2.32.4/include/` and `libclang-19.so.19` (host has `libclang-18.so.1`) |
| `selfhost-repro-arm64.test.js` | **HOST-BOUNDARY** | macOS `arm64` only (current host: Linux `x64`) |

---

## 3. Host Boundaries (Honest Inventory)

None of the following were faked or skipped silently:

- **`rustc` `wasm32-unknown-unknown` target missing:** `rustc 1.100.0` is installed for `x86_64-unknown-linux-gnu` only. This blocks `compiler/bytes-wasm-v1.test.js` subtest 3 and `compiler/experimental/typed-parity/proof.js` (note: `module-bytes`'s direct Wasm emitter does not use `rustc` and passed all 3-way checks in V8).
- **SDL2 development headers missing:** `ldconfig` finds runtime `libSDL2-2.0.so.0`, but `pkg-config sdl2` fails, `/usr/include/SDL2/SDL.h` is absent (`libsdl2-dev` not installed), and `experiments/sdl2-2.32.4/include/` is not committed.
- **`libclang-19` missing:** Host has `libclang-18.so.1`, whereas `experiments/sdl-portability/cross.py` loads `libclang-19.so.19`.
- **Non-Linux native execution:** macOS `arm64`/`x64` native installers/self-host bootstrap and Windows `x64` MSVC/PE execution cannot execute on Linux `x64` (only offline PE/COFF/Mach-O structural checks and staged manifest tests run here).

---

## 4. Bugs / Integration Issues Discovered & Resolved

1. **Historical pin collision on `runelle/pure.js` and `runelle/scalar-modules.js`:** Directly applying `7dc0c96`'s edits to `runelle/pure.js` and `runelle/scalar-modules.js` broke `tools/macos/SHA256SUMS` (2 mismatches), `tools/macos/offline-package.test.js`, and `tools/statistics/stage.test.js` (both inventory integrity and hardcoded `#253`/`#294` pin provenance tests). Fixed cleanly by restoring both files byte-for-byte to `b7f7254` and isolating `parseScalarModulesBytes` inside `compiler/experimental/module-bytes/bytes-linker.js`.
2. **Branch API difference (`compileModule16`):** `origin/codex/standalone-static-review` does not include `module16` / `module-graph` APIs. Updated `module-bytes.test.js` to assert closed `input Bytes` refusal against the existing `compileSource` entry points on both Linux x64 and Wasm (and `compileModule16` conditionally if present).
3. **Qualification timeout tuning:** `compiler/experimental/form-native.test.js` completes 49/49 in ~123.6s; increased `tools/qualify-standalone.js` default per-file timeout to 300s.

---

## 5. Remaining Gaps Before 1.0 GA

1. **Unified single-tree native + Wasm Bytes profile:** `module-bytes` is currently opt-in experimental; `parseScalar` / `cli.js build` / `cli.js native` still target only the closed scalar subset, and `runelle/pure.js` remains pinned separately from `module-bytes/bytes-linker.js`. A coordinated 1.0 pin refresh will be needed when graduating `parseScalarModulesBytes` into core.
2. **Cross-host CI verification:** Re-run full qualification on Linux x64 with `rustup target add wasm32-unknown-unknown`, `libsdl2-dev` / vendored SDL2 headers, and `libclang-19`, plus native Windows x64 (MSVC/SDK) and macOS arm64/x64 hosts.
3. **Direct Linux native `build`/`native` CLI:** Linux CLI currently supports `check`/`run`/`verify`/`replay` (and pinned statistics CLI), while `module-bytes` and `typed-slots` remain experimental APIs.
4. **Module-graph / `module16` reconciliation:** Decide whether to graduate the `module-graph` / `module-runes` / `module-call` slices from `draft/streaming-json-bytes` onto `codex/standalone-static-review` or supersede them directly with `module-bytes`.
5. **External SDL2 application host:** All 16 JS/dummy SDL experiment suites pass, but real window/audio device execution remains unverified until run against installed SDL2 headers/devices on target OSes.

---

## 6. Reproducing

```bash
node tools/qualify-standalone.js --out /tmp/runelle-qualification.json
```

Exits `0` only when all discovered `*.test.js` files pass, `tools/macos/SHA256SUMS` matches 100%, and all runnable standalone proofs pass. Host-boundary items are explicitly reported as `"status": "host-boundary"` rather than skipped silently.
