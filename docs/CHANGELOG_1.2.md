# Runelle 1.2.0 Changelog (Draft)

> **Status:** Draft release documentation for `draft/runelle-1.2-synergy`. Do not tag or publish until final review and PR sign-off.

## Highlights

Runelle 1.2.0 completes full ecosystem synergy across `Elysia`, `Arcana`, `Sylphira`, `Aether`, `Folio`, and `Mana`, adds native SSE2/NEON scalar codegen in `rc5opt`, introduces the cohesive 4-stage Spell-Carving dialect with strict 1-to-1 Standard ↔ Spell parity, and ships zero-shell native workspace builds.

### Compiler & Code Generation
- **Stage-4 Backends (`rc4opt`, `rc4-win64`, `rc4-arm64`, `runellec4-wasm`):**
  - Wrapping 32-bit integer arithmetic (`+%`, `-%`, `*%`).
  - Function and extern ABI expanded from `8` to `16` parameters (SysV AMD64, Win64, AAPCS64).
  - Cross-module qualified forward-call symbol preservation (`msym`).
  - Win64 COFF extended relocations (`IMAGE_SCN_LNK_NRELOC_OVFL`, `131072` cap).
  - Deterministic self-host fixed point preserved (`rc4opt_2.o === rc4opt_3.o`).
- **Stage-5 Optimizer (`rc5opt`, `rc5win64`, `rc5arm64`):**
  - Ported all Runelle 1.2 upgrades (`+%`/`-%`/`*%`, 16-param ABI, qualified forward calls, Win64 COFF extended relocations).
  - Inline hardware codegen for 13 `r4_f32_*_bits` and 5 `r4_u32_*` ops via SSE2 (x64 SysV & Win64) and scalar FP/NEON + 32-bit ALU (ARM64 ELF64 & Mach-O):
    - `1,718` bit-exact parity checks vs C11 runtime oracle (incl. `422` NaN pairs, subnormals, `-0.0`/`+0.0`, `±Inf`, `cmp_bits` NaN→`-2`, `to_i32_bits` bounds/saturation).
    - Zero undefined `r4_f32_*_bits` / `r4_u32_*` relocations in emitted `x64`, `win64`, `arm64` ELF, and `arm64` Mach-O objects.
    - Verified `1.30x` (`f32+u32` loop) and `2.82x` (`u32` loop) speedup vs `rc4opt_3` + C runtime calls.
    - Deterministic fixed point: `rc5opt_2.o === rc5opt_3.o` (`7b0349aae009024a6239ec4a4ac2c4124f8a6243182fe83d5f93858d434d81ba`).

### Front-End (`runellec4-front`) & Cohesive 4-Stage Spell Dialect
- First-class `u64`, `f32`, and `f64` scalar types with automatic non-duplicate extern emission.
- **Strict 1-to-1 Standard ↔ Spell ergonomics** (see [SPELL_THAUMATURGY.md](SPELL_THAUMATURGY.md)):
  - Loops: `for i in 0..n` / `0..=n` / `for x in items` ↔ `trace i in 0..n` / `0..=n` / `trace x in items`.
  - Traits & methods: `trait` / `impl Type` / `impl T for Type` ↔ `sigil` / `attune Type` / `attune Type with T` (completeness, arity, receiver checks, `self`/`Self`, `T::assoc`, `x.method`).
  - String interpolation: `f"..."` ↔ `aria"..."` (single canonical Spell interpolation keyword; `{{`/`}}` escapes; plain `"..."` stays raw).
  - Multi-file imports: `import` ↔ `access` supporting both dot-paths (`std.io`, `math::{dot, Vec2}`) and relative quoted paths (`"./util.runelle"`, `as util`) with deduplication and cycle detection.
  - Projection (struct update): `Type { field: val, ..base }` ↔ `project Type from base { field: val }` (and inferred `project base { ... }`).
  - Scalar conversion: `<expr> as <Type>` ↔ `<expr> into <Type>` (keeping `cast |...|` exclusively for Spell closures).
  - Module encapsulation: `sealed struct` / `sealed trait` ↔ `seal form` / `seal sigil`.
  - Contextual `element` accepted alongside `aspect` for v1 Pure Core enum compatibility.

### Runtimes & Standard Library
- **`runtime-stage4-scalar.c` + `stdlib/stage4/scalar64.runelle`:** 46 pure-C11 zero-libm scalar exports extracted cleanly without altering the frozen 71-export `runtime-stage4-sys64.c` ABI.
- **`runtime-stage4-ecosys.c` + stdlib (`http_server`, `thread_pool`, `image_codec`, `font_ttf`):** Portable HTTP server, pthread thread pool & parallel GEMM, PNG/image decode-encode, and TTF rasterizer. Fixed MSVC C4267 `recv()` casts on Windows x64.
- **Cross-OS portability:** Zero-error compilation under GCC, Apple Clang (`-Wall -Wextra -Werror`), and MSVC (`cl.exe /std:c11 /O2 /W3`) across all 13 C11 runtimes.

### Tooling, Package Manager & Editor Support
- **`runelle-pkg`:** Added `portable`, `durable`, `eventloop`, `sandbox`, `gui`, `cuda`, and `synergy-shm` (`-DR4_SYNERGY_SHM_ONLY`) runtime targets, automatic base-runtime selection (avoiding duplicate `r4_*` symbols), relative `-I` resolution, and zero-shell native `runelle-pkg build --workspace`.
- **`tools/ecosystem/runelle.workspace`:** Builds all 6 sibling ecosystem apps (`elysia`, `arcana`, `sylphira`, `aether`, `folio`, `mana`) natively without shell scripts.
- **`runelle-lsp`:** Completions, hover docs, `documentSymbol`, and diagnostics for all Runelle 1.2 Standard & Spell constructs (`cast` closures vs `as`/`into` casts, `geis` vs `ward`).
- **`runelle-cli`:** Updated `fmt`, `check` (local trait completeness/arity, import cycle DFS, interpolation validation), `doc`, and strict 1-to-1 idempotent bidirectional `migrate` (`--to-spell` / `--to-standard`).
- **VS Code Grammar (`editors/vscode/syntaxes/runelle.tmLanguage.json`):** Updated syntax highlighting for `aria"..."`/`f"..."`, `trace`, `sigil`, `attune`/`with`, `project`/`from`, `into`, `cast`, `seal`/`sealed`, `..`, and `..=`.

### Quality, Security & GPU Verification
- **Ecosystem Benchmarks & ASan/UBSan (`tools/bench/ecosystem-bench.mjs` → `tools/bench/results-ecosystem-1.2.json`):**
  - 15-trial startup medians: `3.40–3.71 ms` across all 6 ecosystem binaries.
  - All 13 C11 runtimes compile `-Werror` under `-fsanitize=address,undefined`.
  - All 6 ecosystem `unit_test` binaries (including full `elysia_unit_test`) and both standalone FFI smoke tests pass `memUb=true` and `leakClean=true`.
- **RTX 5080 Qualification Kit (`tools/gpu/rtx5080-ecosystem-qualify.sh`):**
  - Validates Runelle core (`14` PTX entries), Aether `gpu_kernels.runelle` (`9` entries), and Sylphira `gpu_mtoon.runelle` (`2` entries) across `sm_80` and `sm_120`, Vulkan SPIR-V 1.0 (`spirv-val` OK), and C++17 host oracle self-test (`13/13` checks), plus optional `ptxas`/live CUDA dispatch when a GPU is present.
- **Cross-OS Ecosystem CI (`.github/workflows/runelle-ecosystem-cross-os.yml`):** Automated Ubuntu emit + real Windows x64 MSVC + real macOS ARM64 Apple Clang linking and execution across `r12_verify` and all 6 ecosystem apps.
