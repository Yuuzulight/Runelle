# Runelle

**A self-hosted, capability-checked native systems programming language with dual Standard/Spell syntax, deterministic checked semantics, and zero-Node native tooling.** Developed by Mashiron Labs.

- **Current Release:** **v1.2.0** (`edition = 2026`) · Previous releases: [v1.1.0](https://github.com/Yuuzulight/Runelle/releases/tag/v1.1.0) · [v1.0.0](https://github.com/Yuuzulight/Runelle/releases/tag/v1.0.0) (`fc568f75`)
- **Zero-dependency native pipeline:** Self-hosted Runelle compilers emit ELF64 (`x86-64` & `AArch64`), PE/COFF (`win64`), Mach-O (`arm64`), zero-import `wasm32`, PTX 8.0+, and Vulkan SPIR-V 1.0 directly — **zero JavaScript, zero Rust, zero LLVM, and zero GNU `as`** in the native compiler chain.
- **Safety by construction:** Signed 32-bit overflow/division traps (plus explicit wrapping `+%`, `-%`, `*%`), bounds-checked generational heap handles, static capability/effect checking (`//@pure`, `//@needs`, `//@fails`), deterministic fuel/replay semantics, and non-executable stacks (`GNU_STACK RW`).
- **Dual syntax:** Write identically compiled code in **Standard** (`module` / `import` / `struct` / `trait` / `sealed` / `impl` / `fn` / `let` / `for` / `as` / `f"..."`) or **Spell** (`domain` / `access` / `form` / `sigil` / `seal` / `attune...with` / `art` / `geis` / `bind` / `trace...in` / `project...from` / `cast |...|` / `into` / `aria"..."`).

---

## Install Runelle v1.2.0

Download the archives and `SHA256SUMS` from the [v1.2.0 release](https://github.com/Yuuzulight/Runelle/releases/tag/v1.2.0). The `linux-x64` archive includes **17** prebuilt zero-Node native binaries (`NEEDED: [libc.so.6]`, now including `runellec4-front`); `linux-arm64`, `darwin-arm64`, and `win64` ship portable source, 16 portable C11 runtime sources, all **59** stdlib modules, LSP, VS Code extension, and installers.

### Linux & macOS

```sh
sh scripts/install-runelle.sh \
  --archive ./runelle-1.2.0-linux-x64.tar.gz \
  --checksums ./SHA256SUMS \
  --prefix "$HOME/.local/runelle"
```

### Windows (PowerShell)

```powershell
.\scripts\install-runelle.ps1 `
  -Archive .\runelle-1.2.0-win64.zip `
  -Checksums .\SHA256SUMS `
  -Prefix "$env:LOCALAPPDATA\Runelle"
```

Both installers verify SHA-256 checksums before extracting. See [`docs/DISTRIBUTION.md`](docs/DISTRIBUTION.md) for full packaging and install options.

---

## Quick Start (Zero-Node Native CLI & Workspace Builds)

```sh
runelle version
runelle init my_app my_app                 # add --spell for Spell dialect
runelle fmt my_app/src/main.runelle --check
runelle check my_app/src/main.runelle
runelle build my_app --opt -o ./my_app_bin
runelle run my_app -- arg1 arg2
runelle test my_app
runelle-pkg lock my_app && runelle-pkg verify-lock my_app
runelle-pkg build --workspace ./tools/ecosystem
runelle-pkg test --workspace ./tools/ecosystem
```

### 4-Stage Fate-Inspired Spell Showcase

Runelle 1.2 pairs **Standard** and **Spell** with strict 1-to-1 bidirectional parity (`runelle migrate --to-spell` / `--to-standard`; see [`docs/SPELL_THAUMATURGY.md`](docs/SPELL_THAUMATURGY.md)):

```runelle
// Stage 1 — Drawing the Circle (scope & lineage)
domain alchemy
access "./math_ops.runelle" as math

// Stage 2 — Carving Runes, Forms & Sigils (inscribed blueprints)
rune BASE_CHARGE: Int = 10
seal sigil Evaluable {
  art score(self) -> f64
}
seal form Relic {
  power: Int,
  boost: Int,
}
attune Relic with Evaluable {
  art score(self) -> f64 {
    return (self.power + self.boost) into f64
  }
}

// Stage 3 — Binding Oaths & Weaving Arts (logic & control flow)
grant art total_charge(r: Relic, rounds: Int) -> f64 {
  geis rounds >= 0
  bind mut acc = BASE_CHARGE
  trace i in 0..rounds {
    bind boosted = project Relic from r { boost: r.boost + i }
    bind apply = cast |v: Int| -> f64 { return v into f64 }
    acc = acc + (apply(boosted.power + boosted.boost) into Int)
  }
  // Stage 4 — Materializing, Channeling & Chanting (execution)
  bind label = aria"relic charge={acc}"
  io_println(label)
  return acc into f64
}
```

### Upgrades, Editions & Automated Migration

Projects stay safe across compiler upgrades through three layers:

1. **SemVer stability ([`MIGRATION_AND_VERSIONING.md`](MIGRATION_AND_VERSIONING.md)):** `1.x` releases are strictly additive — no breaking syntax removals until `2.0`.
2. **Manifest pinning (`runelle.pkg`):** Optional `edition = 2026` and `min_runelle = 1.2.0` fields lock syntax edition and fail fast with a clear message on older/incompatible compilers (manifests omitting them remain valid).
3. **Built-in codemod (`runelle migrate`):** Token-aware migration preserving `//` comments and `"..."` string literals, dry-run `--check` by default, `--write` to apply, strictly idempotent:

```sh
runelle migrate ./my_app --check
runelle migrate ./my_app --write --to-edition 2026
runelle migrate ./src/main.runelle --write --to-spell     # or --to-standard
```

---

## Architecture & What's Included in v1.2.0

| Layer | Highlights |
| --- | --- |
| **Native Compilers** | Fixed-point self-hosted `rc4_3`, `rc4opt_3`, and **`rc5opt_3`** (range analysis, preheader bounds versioning, unboxed SSE2 `f64`, inline hardware SSE2/NEON `f32` + XMM `f32` register residency, wrapping `+%`/`-%`/`*%`, 16-param ABI, Win64 COFF extended relocations), unified driver `runellec5-unified`, **`runellec4-front`** (generics, `Option`/`Result` + `?`, closures, 4-stage Spell lowering), and DWARF v4 `rc4-dwarf`. |
| **Cross-OS & Web Targets** | Linux `x86-64` & `AArch64` ELF64, Windows `x64` PE/COFF (MSVC + Schannel TLS 1.2/1.3), macOS Apple Silicon Mach-O (`kqueue`), C-ABI `runelle-cdylib` (trap-safe `setjmp`/`longjmp` + `.h`), and zero-import `runellec4-wasm` (`wasm-validate` & Wasmtime verified). |
| **GPU & Local AI** | **14** pure-Runelle PTX 8.0+ kernels (`runellec-ptx`, incl. `aq4_matvec_f32`, `fwht256_f32`), Vulkan **SPIR-V 1.0** compute compiler (`runellec-spirv`, verified with Khronos `spirv-val --target-env vulkan1.0` & `spirv-dis`), dynamic `dlopen` CUDA 12/13 runtime (**31** `r4_cuda_*` externs incl. async streams, pinned RAM, graphs, IPC export/import/close, D2D async, and device pointers), and pure-Runelle GGUF v3 `Q8_0` Llama engine (`apps/stage4/rllm.runelle`). |
| **59 Stdlib Modules** | **9** core pure modules + **50** Stage-4 modules: collections, strings, `regex`, `crypto`, `blake3`, `compress`, `toml_csv`, `btree_db` (4 KiB CRC32 B+Tree + WAL), `durable`, `dst`, `sys64` (frozen 71-export ABI), **`scalar64`** (`f64`, wrapping `u64`, full 64-bit `u64`↔`f64`/`f32` conversions, `f32`), **`json_raw`**, **`shm_ring`**, **`proc_ipc`**, **`http_server`**, **`thread_pool`** (parallel GEMM), **`image_codec`**, **`font_ttf`**, `event_loop` (TCP+UDP), `sandbox`, `url_policy`, `utf8`, `gui`/audio, `png`, `canvas2d`, `math3d`, `audio_dsp`, `ipc`. |
| **17 Zero-Node Tooling Binaries** | Linux x64 ships `runelle`, `rc4_3`, `rc4opt_3`, `rc5opt_3`, `runellec5-unified`, **`runellec4-front`**, `runelle-pkg` (`build`/`test --workspace`), `runelle-lsp` (stdio LSP 3.17 + 1.2 Spell diagnostics), `runelle-registry` (Ed25519), `runelle-bindgen`, `runelle-cdylib`, `runellec-ptx`, `runellec-spirv`, `runellec4-wasm`, `rc4-win64`, `rc4-arm64`, and `rc4-dwarf`, plus VS Code extension (`editors/vscode/`). |

---

## Verified Benchmarks & Quality

### Stage-5 v2 Optimizer (15 Paired Trials, Linux x64, `540/540` Parity)

Source: [`bootstrap/linux/x64/stage4/results-stage5-bench.json`](bootstrap/linux/x64/stage4/results-stage5-bench.json) (checked overflow/div0/bounds/handle traps preserved across every engine). Runelle 1.2 adds inline SSE2/NEON `f32`/`u32` codegen and XMM `f32` register residency (`1,718` bit-exact oracle checks incl. `422` NaN pairs, subnormals, `-0.0`/`+0.0`, `±Inf`).

| Workload | `rc4opt_3` (ms) | **`rc5opt_3` (ms)** | `gcc -O2` (ms) | `clang -O2` (ms) | `rustc -O3` (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `sieve_arith` | 42.420 | **29.028** | 31.977 | 30.394 | 26.273 |
| `packet_framer` | 24.781 | **14.685** | 16.016 | 12.085 | 12.681 |
| `f64_dot_norm` | 37.345 | **10.312** | 7.795 | 8.099 | 8.358 |
| `hashmap_ops` | 36.993 | **19.867** | 12.426 | 12.528 | 13.985 |

- **`sieve_arith`:** beats `gcc -O2` (**−9.2%**) and `clang -O2` (**−4.5%**).
- **`packet_framer`:** beats `gcc -O2` (**−8.3%**).
- **Cross-OS optimizing backends (CI hardware runs):** up to **`3.44×`** speedup on Linux ARM64, **`2.285×`** on Apple Silicon Mach-O, and **`1.336×` / −58.25% `.text`** on Windows x64 MSVC.

### Ecosystem 1.2 Benchmarks & ASan/UBSan Sanitizer Suite

Source: [`tools/bench/results-ecosystem-1.2.json`](tools/bench/results-ecosystem-1.2.json) via `node tools/bench/ecosystem-bench.mjs --trials 15`.

- **15-trial startup medians:** `3.40–3.71 ms` across all 6 ecosystem binaries (`Elysia`, `Arcana`, `Sylphira`, `Aether`, `Folio`, `Mana`).
- **ASan/UBSan (`-fsanitize=address,undefined -Werror`):** All 13 ecosystem runtime configurations compile cleanly, and all 6 ecosystem `unit_test` binaries plus both standalone FFI smoke tests pass `memUbClean: true` and `leakClean: true`.

### Flagship Pure-Runelle Apps vs Node.js v22 (7 Paired Trials)

Source: [`apps/stage4/results-flagship-bench.json`](apps/stage4/results-flagship-bench.json).

| App | Native Size | Startup / Cold | Compute / Burst | Peak RSS (Native vs Node) |
| --- | ---: | ---: | ---: | ---: |
| `rmcp_daemon` | **128.8 KiB** | **4.674 ms** (`20.25×` faster) | **216.02 ms** vs 272.00 ms | **972 KiB** vs 34,920 KiB (`35.93×` lower) |
| `rtensor_cli` / `_spell` | **48.6 KiB** | **2.985 ms** (`25.93×` faster) | **9.759 ms** vs 104.856 ms (`10.75×` faster) | **640 KiB** vs 25,588 cold / 31,860 compute KiB |

### Real-Silicon NVIDIA GPU Proof & Turnkey RTX 5080 Qualification Kit

Prior silicon run (`Tesla T4`, `sm_75`, CUDA 13.0) verified **8/8 checked CUDA kernels** (`0` spills, replay deterministic) and **5/5 core pure-Runelle PTX 8.0+ kernels** (`32` lane checks). Runelle 1.2 ships the turnkey ecosystem qualification kit validating Runelle core (`14` PTX entries), Aether (`9` entries), and Sylphira (`2` entries) across `sm_80`/`sm_120`, Vulkan SPIR-V 1.0 (`spirv-val`), and C++17 host oracles (`13/13` checks), plus optional live CUDA dispatch when a GPU is present:

```sh
bash tools/gpu/rtx5080-ecosystem-qualify.sh
bash compiler/cuda-kit/home-rtx5080-all.sh --mode confirm --verify-pure-ptx --verify-rllm
```

---

## Verification & Documentation

- **Cross-OS CI Matrix:** Ubuntu x64 (unified verification, ASan/UBSan, Khronos `spirv-val`/`spirv-dis`, `wasm-validate` + Wasmtime), Windows x64 MSVC (`runelle-ecosystem-cross-os.yml`), macOS Apple Silicon ARM64 (Apple Clang), Linux ARM64, macOS Intel x64, and offline cross-target emit/link verification.
- **Frozen v1.0 baseline pins:** `sha256sum --quiet -c tools/macos/SHA256SUMS` (**73/73**).
- **Guides & References:**
  - [`docs/CHANGELOG_1.2.md`](docs/CHANGELOG_1.2.md) · [`docs/MIGRATION_1.2.md`](docs/MIGRATION_1.2.md) — 1.2.0 release notes & migration guide
  - [`docs/SPELL_THAUMATURGY.md`](docs/SPELL_THAUMATURGY.md) — 4-stage Fate-inspired Spell dialect & Standard parity reference
  - [`docs/AGENT_GUIDE.md`](docs/AGENT_GUIDE.md) — complete workflow & 59-module stdlib reference
  - [`docs/DISTRIBUTION.md`](docs/DISTRIBUTION.md) — reproducible packaging, `runelle migrate`, and installers
  - [`docs/ZERO_NODE_TOOLCHAIN.md`](docs/ZERO_NODE_TOOLCHAIN.md) — native LSP & Ed25519 package registry
  - [`docs/AGENT_SYSTEMS_BLUEPRINT.md`](docs/AGENT_SYSTEMS_BLUEPRINT.md) — architecture for agent & daemon systems
  - [`MIGRATION_AND_VERSIONING.md`](MIGRATION_AND_VERSIONING.md) · [`SUPPORTED_PROFILES.md`](SUPPORTED_PROFILES.md) · [`SPEC_1_0.md`](SPEC_1_0.md) · [`COMPATIBILITY_1_0.md`](COMPATIBILITY_1_0.md)

### Host Interpreter Quick Check (Optional Node Reference Path)

```sh
node --permission --allow-fs-read=. foundation.test.js
node cli.js check example.runelle
node cli.js run example.runelle
```

## License

Developed by Mashiron Labs / Yuuzulight. See [`LICENSE`](LICENSE) and [`MIGRATION_AND_VERSIONING.md`](MIGRATION_AND_VERSIONING.md) for terms.
