# Migrating to Runelle 1.2.0

This guide covers upgrading Runelle projects, manifests, and Spell/Standard sources from Runelle 1.1.x to 1.2.0.

## 1. Compiler & Runtime Changes

- **Frozen `sys64` ABI preserved:** `runtime-stage4-sys64.c` retains its exact 71-export ABI. All 50 new pure-C11 zero-libm scalar functions — including full 64-bit `u64` ↔ `f64`/`f32` conversions (`f64_from_u64`, `f64_to_u64`, `f32_from_u64`, `f32_to_u64`) — now live in `runtime-stage4-scalar.c` (`stdlib/stage4/scalar64.runelle`). If you link `scalar64` directly without `runelle-pkg`, add `runtime-stage4-scalar.c` alongside `runtime-stage4-sys64.c`.
- **New `ecosys` runtime:** Programs using `http_server`, `thread_pool`, `image_codec`, or `font_ttf` should link `runtime-stage4-ecosys.c` with `-pthread`.
- **Stage-5 hardware scalar codegen (`rc5opt_3`):** Programs targeting `r4_f32_*_bits` (13 core ops) and `r4_u32_*` (5 wrap/rotate ops) gain inline SSE2 (`x64`/`win64`) or scalar FP/NEON + ALU (`arm64`) codegen with **XMM `f32` register residency** automatically with bit-exact parity.
- **Release binaries (`linux-x64`):** Runelle 1.2.0 ships **17** zero-Node ELF binaries, adding `runellec4-front` alongside the existing 16 toolchain binaries.
- **Wrapping integer ops:** Checked `+`, `-`, `*` remain trapping. Use `+%`, `-%`, `*%` for explicit 32-bit or `u64` two's-complement wraparound.

## 2. Package Manifests (`runelle.pkg`)

Native zero-shell `runelle-pkg build` and `runelle-pkg test [--workspace]` now support all ecosystem runtimes directly:

```ini
name = my_app
version = 1.0.0
edition = 2026
min_runelle = 1.2.0
out = target/my_app
entry = src/main.runelle
stdlib mem buf vec str hashmap path io
runtime portable durable synergy
c_src runtime/my_bridge.c
cflags -I../include
ldflags -ldl -lm
```

- **`portable` replaces base `runtime-stage4`:** Listing `runtime portable` avoids duplicate `r4_*` symbols automatically.
- **`synergy-shm`:** Compiles `runtime-stage4-synergy.c` with `-DR4_SYNERGY_SHM_ONLY` to avoid `r4_proc_*` collisions when paired with `agent` (`runtime-stage4-agent-portable.c`).
- **Relative `-I` paths:** Resolved relative to the package directory, allowing multi-repo builds and test runs via `runelle-pkg build --workspace <dir>` and `runelle-pkg test --workspace <dir>`.
- **Workspace format (`runelle.workspace`):** Use `member = <relpath>` entries (optional double quotes).

## 3. Cohesive 4-Stage Spell Dialect & `runelle migrate`

Runelle 1.2 introduces strict 1-to-1 Standard ↔ Spell ergonomics (see [SPELL_THAUMATURGY.md](SPELL_THAUMATURGY.md)):

| Standard Runelle | Spell Dialect | Note |
|---|---|---|
| `module` / `import` / `export` | `domain` / `access` / `grant` | Stage 1 — Drawing the Circle |
| `const` / `struct` / `enum` / `trait` | `rune` / `form` / `aspect` / `sigil` | Stage 2 — Inscribed Blueprints (`element` also parsed for v1 Core) |
| `sealed` | `seal` | Module-encapsulated `struct`/`form` or `trait`/`sigil` |
| `impl Type` / `impl T for Type` | `attune Type` / `attune Type with T` | Checked completeness & arity |
| `fn` / `let` / `for ... in ...` | `art` / `bind` / `trace ... in ...` | `0..n`, `0..=n`, and `Vec` iteration |
| `Type { field: v, ..base }` | `project Type from base { field: v }` | Struct update / projection |
| `expr as Type` | `expr into Type` | Scalar cast (`cast \|...\|` stays exclusively for Spell closures) |
| `f"..."` | `aria"..."` | Single canonical interpolation keyword (plain `"..."` stays raw) |

### Automated Bidirectional Migration

```bash
# Convert Standard -> Spell (strict 1-to-1)
runelle migrate --to-spell path/to/file.runelle

# Convert Spell -> Standard (strict 1-to-1)
runelle migrate --to-standard path/to/file.runelle

# Format & validate
runelle fmt path/to/file.runelle
runelle check path/to/file.runelle
runelle doc path/to/file.runelle
```

> **Note:** `verse"..."` is not an active keyword (use `aria"..."`), and `crest` is reserved for future package facade semantics (keep using `domain`). `cast |...|` remains exclusively Runelle's anonymous Spell closure syntax; use `into` for scalar type conversions.

## 4. Known Scope Notes
- `f64`/`f32` ↔ `u64` conversions are now full 64-bit native conversions via `f64_from_u64`, `f64_to_u64`, `f32_from_u64`, and `f32_to_u64` in `runtime-stage4-scalar.c` / `stdlib/stage4/scalar64.runelle`.
- `runelle check` verifies local `trait`/`sigil` completeness and arity; cross-file trait checking runs in `runellec4-front`.
- `sealed`/`seal` checks `module`/`domain` boundaries within the lowered compilation unit (including recursively imported files).

## 5. Cross-OS & GPU Verification

- Run the turnkey RTX 5080 qualification kit (PTX `sm_80`/`sm_120`, Vulkan SPIR-V 1.0 `spirv-val`, C++17 host oracles, plus live CUDA dispatch when a GPU is present):
  ```bash
  ./tools/gpu/rtx5080-ecosystem-qualify.sh
  ```
- Run the ecosystem 15-trial benchmark & ASan/UBSan suite:
  ```bash
  node tools/bench/ecosystem-bench.mjs --trials 15 --out tools/bench/results-ecosystem-1.2.json
  ```
