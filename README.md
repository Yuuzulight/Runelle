# Runelle

**A self-hosted, memory-safe native systems programming language with dual Standard/Spell syntax, deterministic checked semantics, native 128-bit SIMD, and zero-Node native tooling.** Developed by Mashiron Labs.

- **Runelle 2.0 (Stage-6 Native Architecture):** Pure Stage-6 3-stage bit-identical self-hosted compiler (`rc6_2.o === rc6_3.o`, **~350 KiB**) with block-parameter SSA CFG, native 64-bit types (`i32`/`i64`/`u64`/`f32`/`f64`/`v2f64`/`v4f32`), large-struct `sret` ABI, exhaustive `enum`/`match`/`?`, monomorphized generics + static `trait`/`impl`/`grant`, closures, lexical `service`/`provide` (`foundation`/`channel`), escape-to-region + scope tethering (`tether`/`anchor`), refinement trap/bounds elision, and content-hashed `RMI1` separate compilation (`.rmi`).
- **Zero-dependency native 4-OS pipeline:** Directly emits relocatable native objects for **Linux `x86-64` ELF64**, **Linux `ARM64` ELF64**, **Windows `x64` MSVC PE/COFF**, and **macOS Apple Silicon `ARM64` Mach-O** (with **100% bit-identical AArch64 `.text`** between `arm64-elf` and `arm64-macho`), plus optional zero-linker static Linux ELF64 (`--emit-exe`). Compiled binaries link **only** `libc.so.6` with non-executable `GNU_STACK RW` — **zero LLVM, zero Node.js, zero Rust, and zero GNU `as`** in the native compiler chain.
- **64-Shard Multithreaded Safety by Construction:** 64-bit generational virtual heap (`67,108,864` demand-paged slots, zero `128 MiB` ceiling, OS threads/atomics/mutexes/MPMC channels, TLS scratch regions & lexical services, `libc.so.6` only — no `libpthread` `NEEDED`), deterministic `exit 2` memory/contract traps and `exit 3` checked arithmetic overflow/division traps.
- **Dual Standard ↔ Spell Syntax:** Write bit-identically compiled code in **Standard** (`program` / `module` / `fn` / `let` / `struct` / `enum` / `service` / `provide` / `tether` / `geis`) or Fate-inspired **Spell** (`spell` / `domain` / `art` / `bind` / `form` / `element` / `foundation` / `channel` / `anchor` / `ward` / `grant`).
- **Stable v1.x Line:** **v1.2.0** (`edition = 2026`) remains supported side-by-side alongside Runelle 2.0 (previous releases: [v1.1.0](https://github.com/Yuuzulight/Runelle/releases/tag/v1.1.0) · [v1.0.0](https://github.com/Yuuzulight/Runelle/releases/tag/v1.0.0) `fc568f75`).

---

## Runelle 2.0 (Stage-6) Highlights

[Install native developer tools on Linux x64](tools/stage6/NATIVE.md) from a verified Stage-6 bundle. The seven Runelle commands and the C++17 graph, migration and editor tools work without a Node installation on the command path.

### Measured Native Performance (`tools/bench/stage6-bench.mjs`)

Measured on Linux x64 comparing **Runelle 2.0 Stage-6 (`rc6_3`)** against **C (`gcc -O2`)** and **Node.js v22** (`5/5` correctness checks passed, `43.5 KiB` stripped binaries, `NEEDED: [libc.so.6]` only, `GNU_STACK RW`):

| Workload | Runelle 2.0 (ms) | C `gcc -O2` (ms) | Node.js (ms) | vs C `-O2` | vs Node.js | `rc6_3` Compile (ms) | Stripped Bin |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `simd_f32_dot` (`v4f32`) | **5.931** | 5.829 | 81.612 | **1.02× of C** | **13.76× faster** | 18.93 | 43.5 KiB |
| `simd_f64_axpy` (`v2f64`) | **5.162** | 4.692 | 9.437 | **1.10× of C** | **1.83× faster** | 11.50 | 43.5 KiB |
| `sret_vec3_transform` | **7.963** | 6.155 | 14.473 | 1.29× of C | **1.82× faster** | 15.34 | 43.5 KiB |
| `region_scratch_loop` | **10.718** | 5.760 | 142.302 | 1.86× of C | **13.28× faster** | 6.51 | 43.5 KiB |
| `tether_byte_scan` | **5.086** | 4.191 | 264.911 | **1.21× of C** | **52.09× faster** | 5.94 | 43.5 KiB |

### Dual Standard ↔ Spell Syntax (1:1 Bit-Identical `.o` & `.rmi`)

Both dialects lex to identical token IDs in `rc6_3`, guaranteeing byte-for-byte identical object files and `RMI1` interfaces:

```runelle
// Spell syntax (Fate-inspired magecraft ergonomics — compiles bit-identically to Standard!)
spell
domain ritual_demo

element Omen {
  Blessing(i64),
  Curse(i64),
}

foundation ManaBudget {
  art spend(cost: i64) -> i64
}

form Vector4 { x: f64, y: f64, z: f64, w: f64 }

art strict_budget(cost: i64) -> i64 {
  ward cost >= 0i64 && cost <= 100i64
  return 100i64 - cost
}

art cast_spell(buf: Handle, cost: i64) -> Omen {
  channel ManaBudget { spend: strict_budget } {
    anchor buf as p, n {
      bind rem: i64 = ManaBudget::spend(cost)
      bind tag: i64 = ptr_get8(p, 0u64, n)
      return Omen::Blessing(rem + tag)
    }
  }
  return Omen::Curse(1i64)
}
```

### Runelle 2.0 Architecture, Standard Library & Native Tooling

| Layer | What Ships in Runelle 2.0 (Stage-6) |
| --- | --- |
| **Self-Hosted Compiler (`rc6_3`)** | Pure Stage-6 `bootstrap/linux/x64/stage6/runellec6-selfhost.runelle` (`~350 KiB`, 3-stage bit-identical `rc6_2.o === rc6_3.o`), streaming per-function SSA arena, SSE2/NEON `v2f64`/`v4f32` SIMD, `3..8`-field `sret` ABI, escape-to-region & counted-loop refinement, 4 cross-OS object backends + static `--emit-exe`. |
| **64-Shard MT Virtual Heap** | Portable C11 `runtime-stage6-vheap.c` (`gcc` & `clang -std=c11 -Wall -Wextra -Werror -Wpedantic`, TSan + ASan/UBSan/LSan clean): 64-shard lock-striped generational handles (`67M` slots, no `128 MiB` cap), TLS bump-pointer scratch regions & lexical `service` stacks, OS threads, checked `Atomic64`, non-recursive `Mutex`, bounded MPMC `Chan64`, `libc.so.6` only. |
| **94 Native `stdlib/stage6/` Modules** | Separately compiled `.rmi` modules (`43,540` lines, `1,119` exported fns) across 11 domains: core (`mem`, `str`, `utf8`, `fmt`, `vec`, `hashmap`, `bitset`, `cache`), DSA/spatial (`sort`, `heap`, `graph`, `btree`, `geo`, `pathfind`, `trie`), numerics & ML (`math`, `math3d`, `bigint`, `decimal`, `complex`, `numeric`, `linalg`, `stats`, `fft`, `tensor`, `nn`, `optim`), concurrency (`sync`, `thread`, `ring`, `pool`, `actor`, `reactor`, `pubsub`, `retry`, `nursery`), systems (`io`, `path`, `args`, `time`, `cron`, `uuid`), formats (`json`, `jsonpath`, `toml`, `yaml`, `dotenv`, `csv`, `mime`, `encoding`, `base85`, `binpack`, `wal`, `search`, `table`), crypto & auth (`hash`, `ecc`, `crypto`, `sha512`, `aead`, `kdf`, `blake3`, `x25519`, `ed25519`, `compress`, `jwt`), web & AI agents (`ip`, `url`, `http`, `ws`, `resp`, `html`, `mcp`), text & scripting (`regex`, `template`, `diff`, `markdown`, `semver`, `lex`, `expr`, `sexpr`, `glob`), media & backends (`canvas2d`, `audio_dsp`, `wasm_emit`, `gpu_emit`, `obj_inspect`, `grimoire`), and distributed/obs (`log`, `metrics`, `crdt`, `hlc`, `merkle`, `proptest`). |
| **Zero-Node Native CLI Suite** | Pure Stage-6 compiled binaries (`NEEDED: [libc.so.6]` only, `GNU_STACK RW`, 4-target verified): **`runelle2`** (`build`/`run`/`check`/`rmi-hash`), **`runelle2-pkg`** (`init`/`hash`/`lock`/`verify`), **`runelle2-fmt`** (canonical formatter + `--to-spell`/`--to-std`), **`runelle2-test`** (TAP v13 native runner), **`runelle2-doc`** (Markdown API extractor), **`runelle2-inspect`** (ELF/COFF/Mach-O/Wasm/`.rmi` inspector), **`runelle2-eval`** (embeddable expression CLI w/ caret diagnostics), plus `tools/stage6/build-graph.js` (`.rmi`-hash incremental DAG), `tools/stage6/migrate-v2.js` (v1→v2 codemod), and `tools/verify/stage6-fuzz.js` (differential oracle, 4-target determinism prover, adversarial parser fuzzer & trap matrix). |

### Runelle 2.0 Documentation

- [`docs/RUNELLE_2.0_GUIDE.md`](docs/RUNELLE_2.0_GUIDE.md) — Complete Runelle 2.0 developer & systems programming manual
- [`docs/STDLIB_STAGE6_INDEX.md`](docs/STDLIB_STAGE6_INDEX.md) — Complete `stdlib/stage6/` catalog & `.rmi` verification matrix
- [`docs/MIGRATION_2.0.md`](docs/MIGRATION_2.0.md) — Upgrading from Runelle v1.x (Stage-4) to Runelle 2.0 (Stage-6c/d)
- [`docs/STAGE6_ARCHITECTURE.md`](docs/STAGE6_ARCHITECTURE.md) — Deep compiler IR, regalloc, `RMI1`, 64-shard vheap & 4-OS backend spec

```sh
# Quick Runelle 2.0 Stage-6 separate-compilation workflow
rc6_3 stdlib/stage6/math.runelle --lib --emit-rmi build/math.rmi -o build/math.o
rc6_3 examples/stage6/01_hello_dual_syntax.runelle -o build/hello.o
cc -no-pie build/hello.o runtime-stage6-vheap.o -Wl,-z,noexecstack -o build/hello
./build/hello

# Run the native Stage-6 benchmark suite & hardening fuzzer
node tools/bench/stage6-bench.mjs --quick
node tools/verify/stage6-fuzz.js --quick
```

---

## Install Runelle v1.2.0 (Stable v1.x Toolchain)

Download the archives and `SHA256SUMS` from the [v1.2.0 release](https://github.com/Yuuzulight/Runelle/releases/tag/v1.2.0). The `linux-x64` archive includes **17** prebuilt zero-Node native binaries (`NEEDED: [libc.so.6]`, including `runellec4-front`); `linux-arm64`, `darwin-arm64`, and `win64` ship portable source, 16 portable C11 runtime sources, all **59** v1.x stdlib modules, LSP, VS Code extension, and installers.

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

## Quick Start (v1.x Native CLI & Workspace Builds)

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

### 4-Stage Fate-Inspired Spell Showcase (v1.2)

Runelle pairs **Standard** and **Spell** with strict 1-to-1 bidirectional parity (`runelle migrate --to-spell` / `--to-standard` and `runelle2-fmt --to-spell` / `--to-std`; see [`docs/SPELL_THAUMATURGY.md`](docs/SPELL_THAUMATURGY.md)):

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

1. **SemVer stability ([`MIGRATION_AND_VERSIONING.md`](MIGRATION_AND_VERSIONING.md)):** `1.x` releases are strictly additive, and Stage-6 / Runelle 2.0 lives additively alongside frozen Stage-4/5 contracts.
2. **Manifest pinning (`runelle.pkg`):** Optional `edition = 2026` and `min_runelle = 1.2.0` fields lock syntax edition and fail fast with a clear message on older/incompatible compilers (manifests omitting them remain valid).
3. **Built-in codemods (`runelle migrate` & `tools/stage6/migrate-v2.js`):** Token-aware migration preserving `//` comments and `"..."` string literals, dry-run `--check` by default, `--write` to apply, strictly idempotent:

```sh
runelle migrate ./my_app --check
runelle migrate ./my_app --write --to-edition 2026
runelle migrate ./src/main.runelle --write --to-spell     # or --to-standard
node tools/stage6/migrate-v2.js --dry-run ./src/main.runelle
```

---

## Architecture & What's Included in v1.2.0

| Layer | Highlights |
| --- | --- |
| **Native Compilers** | Fixed-point self-hosted `rc4_3`, `rc4opt_3`, and **`rc5opt_3`** (range analysis, preheader bounds versioning, unboxed SSE2 `f64`, inline hardware SSE2/NEON `f32` + XMM `f32` register residency, wrapping `+%`/`-%`/`*%`, 16-param ABI, Win64 COFF extended relocations), unified driver `runellec5-unified`, **`runellec4-front`** (generics, `Option`/`Result` + `?`, closures, 4-stage Spell lowering), and DWARF v4 `rc4-dwarf`. |
| **Cross-OS & Web Targets** | Linux `x86-64` & `AArch64` ELF64, Windows `x64` PE/COFF (MSVC + Schannel TLS 1.2/1.3), macOS Apple Silicon Mach-O (`kqueue`), C-ABI `runelle-cdylib` (trap-safe `setjmp`/`longjmp` + `.h`), and zero-import `runellec4-wasm` (`wasm-validate` & Wasmtime verified). |
| **GPU & Local AI** | **14** pure-Runelle PTX 8.0+ kernels (`runellec-ptx`, incl. `aq4_matvec_f32`, `fwht256_f32`), Vulkan **SPIR-V 1.0** compute compiler (`runellec-spirv`, verified with Khronos `spirv-val --target-env vulkan1.0` & `spirv-dis`), dynamic `dlopen` CUDA 12/13 runtime (**31** `r4_cuda_*` externs incl. async streams, pinned RAM, graphs, IPC export/import/close, D2D async, and device pointers), and pure-Runelle GGUF v3 `Q8_0` Llama engine (`apps/stage4/rllm.runelle`). |
| **59 v1.x Stdlib Modules** | **9** core pure modules + **50** Stage-4 modules: collections, strings, `regex`, `crypto`, `blake3`, `compress`, `toml_csv`, `btree_db` (4 KiB CRC32 B+Tree + WAL), `durable`, `dst`, `sys64` (frozen 71-export ABI), **`scalar64`** (`f64`, wrapping `u64`, full 64-bit `u64`↔`f64`/`f32` conversions, `f32`), **`json_raw`**, **`shm_ring`**, **`proc_ipc`**, **`http_server`**, **`thread_pool`** (parallel GEMM), **`image_codec`**, **`font_ttf`**, `event_loop` (TCP+UDP), `sandbox`, `url_policy`, `utf8`, `gui`/audio, `png`, `canvas2d`, `math3d`, `audio_dsp`, `ipc`. |
| **17 Zero-Node v1.x Tooling Binaries** | Linux x64 ships `runelle`, `rc4_3`, `rc4opt_3`, `rc5opt_3`, `runellec5-unified`, **`runellec4-front`**, `runelle-pkg` (`build`/`test --workspace`), `runelle-lsp` (stdio LSP 3.17 + Stage-6 & 1.2 Spell diagnostics), `runelle-registry` (Ed25519), `runelle-bindgen`, `runelle-cdylib`, `runellec-ptx`, `runellec-spirv`, `runellec4-wasm`, `rc4-win64`, `rc4-arm64`, and `rc4-dwarf`, plus VS Code extension (`editors/vscode/`). |

---

## Verified v1.x Benchmarks, Ecosystem & GPU Qualification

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

Prior silicon run (`Tesla T4`, `sm_75`, CUDA 13.0) verified **8/8 checked CUDA kernels** (`0` spills, replay deterministic) and **5/5 core pure-Runelle PTX 8.0+ kernels** (`32` lane checks). Runelle ships the turnkey ecosystem qualification kit validating Runelle core (`14` PTX entries), Aether (`9` entries), and Sylphira (`2` entries) across `sm_80`/`sm_120`, Vulkan SPIR-V 1.0 (`spirv-val`), and C++17 host oracles (`13/13` checks), plus optional live CUDA dispatch when a GPU is present:

```sh
bash tools/gpu/rtx5080-ecosystem-qualify.sh
bash compiler/cuda-kit/home-rtx5080-all.sh --mode confirm --verify-pure-ptx --verify-rllm
```

---

## Verification & Documentation

- **Cross-OS CI Matrix:** Ubuntu x64 (unified verification, Stage-6 3-stage self-hosting, MT 64-shard vheap, ASan/UBSan, Khronos `spirv-val`/`spirv-dis`, `wasm-validate` + Wasmtime), Windows x64 MSVC, macOS Apple Silicon ARM64 (Apple Clang), Linux ARM64, macOS Intel x64, and offline cross-target emit/link verification.
- **Frozen v1.0 baseline pins:** `sha256sum --quiet -c tools/macos/SHA256SUMS` (**73/73**).
- **Guides & References:**
  - [`docs/RUNELLE_2.0_GUIDE.md`](docs/RUNELLE_2.0_GUIDE.md) · [`docs/STDLIB_STAGE6_INDEX.md`](docs/STDLIB_STAGE6_INDEX.md) · [`docs/MIGRATION_2.0.md`](docs/MIGRATION_2.0.md) · [`docs/STAGE6_ARCHITECTURE.md`](docs/STAGE6_ARCHITECTURE.md) — Runelle 2.0 (Stage-6) manual, stdlib index, migration & architecture spec
  - [`docs/CHANGELOG_1.2.md`](docs/CHANGELOG_1.2.md) · [`docs/MIGRATION_1.2.md`](docs/MIGRATION_1.2.md) — v1.2.0 release notes & migration guide
  - [`docs/SPELL_THAUMATURGY.md`](docs/SPELL_THAUMATURGY.md) — 4-stage Fate-inspired Spell dialect & Standard parity reference
  - [`docs/AGENT_GUIDE.md`](docs/AGENT_GUIDE.md) — complete workflow & v1.x stdlib reference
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
