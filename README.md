# Runelle

**A self-hosted, capability-checked native systems programming language with dual Standard/Spell syntax, deterministic checked semantics, and zero-Node native tooling.** Developed by Mashiron Labs.

- **Current Release:** **v1.1.0** (`edition = 2026`) · Previous baseline: [v1.0.0](https://github.com/Yuuzulight/Runelle/releases/tag/v1.0.0) (`fc568f75`)
- **Zero-dependency native pipeline:** Self-hosted Runelle compilers emit ELF64 (`x86-64` & `AArch64`), PE/COFF (`win64`), Mach-O (`arm64`), zero-import `wasm32`, PTX 8.0+, and Vulkan SPIR-V 1.0 directly — **zero JavaScript, zero Rust, zero LLVM, and zero GNU `as`** in the native compiler chain.
- **Safety by construction:** Signed 32-bit overflow/division traps, bounds-checked generational heap handles, static capability/effect checking (`//@pure`, `//@needs`, `//@fails`), deterministic fuel/replay semantics, and non-executable stacks (`GNU_STACK RW`).
- **Dual syntax:** Write identically compiled code in **Standard** (`program` / `fn` / `struct` / `enum` / `import` / `kernel`) or **Spell** (`system` / `art` / `form` / `aspect` / `access` / `incantation` / `geis`).

---

## Install Runelle v1.1.0

Download the archives and `SHA256SUMS` from the [v1.1.0 release](https://github.com/Yuuzulight/Runelle/releases/tag/v1.1.0). The `linux-x64` archive includes prebuilt zero-Node native binaries (`NEEDED: [libc.so.6]`); `linux-arm64`, `darwin-arm64`, and `win64` ship portable source, all 13 C11 runtime sources, all 51 stdlib modules, LSP, VS Code extension, and installers.

### Linux & macOS

```sh
sh scripts/install-runelle.sh \
  --archive ./runelle-1.1.0-linux-x64.tar.gz \
  --checksums ./SHA256SUMS \
  --prefix "$HOME/.local/runelle"
```

### Windows (PowerShell)

```powershell
.\scripts\install-runelle.ps1 `
  -Archive .\runelle-1.1.0-win64.zip `
  -Checksums .\SHA256SUMS `
  -Prefix "$env:LOCALAPPDATA\Runelle"
```

Both installers verify SHA-256 checksums before extracting. See [`docs/DISTRIBUTION.md`](docs/DISTRIBUTION.md) for full packaging and install options.

---

## Quick Start (Zero-Node Native CLI)

```sh
runelle version
runelle init my_app my_app          # add --spell for Spell dialect
runelle fmt my_app/src/main.runelle --check
runelle check my_app/src/main.runelle
runelle build my_app --opt -o ./my_app_bin
runelle run my_app -- arg1 arg2
runelle test my_app
runelle pkg lock my_app && runelle pkg verify-lock my_app
```

### Spell & Standard Side by Side

```runelle
// Standard syntax
program
//@needs heap, io
fn main() -> Int {
  let x = 40 + 2
  geis x == 42
  io_println("hello runelle")
  return 0
}
```

```runelle
// Spell syntax (compiles to identical native code)
system
//@needs heap, io
art main() -> Int {
  let x = 40 + 2
  geis x == 42
  io_println("hello runelle")
  return 0
}
```

### Upgrades, Editions & Automated Migration

Projects stay safe across compiler upgrades through three layers:

1. **SemVer stability ([`MIGRATION_AND_VERSIONING.md`](MIGRATION_AND_VERSIONING.md)):** `1.x` releases are strictly additive — no breaking syntax removals until `2.0`.
2. **Manifest pinning (`runelle.pkg`):** Optional `edition = 2026` and `min_runelle = 1.1.0` fields lock syntax edition and fail fast with a clear message on older/incompatible compilers (manifests omitting them remain valid).
3. **Built-in codemod (`runelle migrate`):** Token-aware migration preserving `//` comments and `"..."` string literals, dry-run `--check` by default, `--write` to apply, strictly idempotent:

```sh
runelle migrate ./my_app --check
runelle migrate ./my_app --write --to-edition 2026
runelle migrate ./src/main.runelle --write --to-spell     # or --to-standard
```

---

## Architecture & What's Included

| Layer | Highlights |
| --- | --- |
| **Native Compilers** | Fixed-point self-hosted `rc4_3`, `rc4opt_3`, **`rc5opt_3` v2** (range analysis, preheader bounds versioning, unboxed SSE2 `f64`), unified multi-backend driver `runellec5-unified`, Stage-4.5 front-end (monomorphized generics, `Option`/`Result` + `?`, closures), and DWARF v4 `rc4-dwarf`. |
| **Cross-OS & Web Targets** | Linux `x86-64` & `AArch64` ELF64, Windows `x64` PE/COFF (MSVC + Schannel TLS 1.2/1.3), macOS Apple Silicon Mach-O (`kqueue`), C-ABI `runelle-cdylib` (trap-safe `setjmp`/`longjmp` + `.h`), and zero-import `runellec4-wasm` (`wasm-validate` & Wasmtime verified). |
| **GPU & Local AI** | **14** pure-Runelle PTX 8.0+ kernels (`runellec-ptx`, incl. `aq4_matvec_f32`, `fwht256_f32`), Vulkan **SPIR-V 1.0** compute compiler (`runellec-spirv`, verified with Khronos `spirv-val --target-env vulkan1.0` & `spirv-dis`), dynamic `dlopen` CUDA 12/13 runtime (`25` async/pinned/graph externs), and pure-Runelle GGUF v3 `Q8_0` Llama engine (`apps/stage4/rllm.runelle`). |
| **51 Stdlib Modules** | **9** core pure modules + **42** Stage-4 modules: collections, strings, `regex`, `crypto` (RFC 4231/6070/8439), `blake3`, `compress` (RFC 1951/1952), `toml_csv`, `btree_db` (4 KiB CRC32 B+Tree + WAL), `durable` (`fsync`/flock/CSPRNG), `dst` (HLC/Bloom/deterministic sim), `sys64` (`i64`/`u64`, `f32`/`f16`/`bf16`/FWHT256, `mmap`, 1 GiB arena), `event_loop` (`epoll`/`kqueue`/`WSAPoll` TCP+UDP), `sandbox` (pgid/Job Object isolation), `url_policy` (SSRF firewall), `utf8`, `gui`/audio (X11/Win32/BGRA/WAV), `png`, `canvas2d`, `math3d`, `audio_dsp`, `ipc` (OSC/VMC). |
| **Zero-Node Tooling** | Native `runelle` CLI (`init`, `fmt`, `doc`, `check`, `migrate`, `build`, `run`, `test`, `pkg`), `runelle-pkg` (SHA-256 lockfiles), `runelle-lsp` (stdio LSP 3.17 + Quick Fixes), `runelle-registry` (RFC 8032 Ed25519 package registry), `runelle-bindgen` (C `.h` -> safe Runelle/C shim), and VS Code extension (`editors/vscode/`). |

---

## Verified Benchmarks

### Stage-5 v2 Optimizer (15 Paired Trials, Linux x64, `540/540` Parity)

Source: [`bootstrap/linux/x64/stage4/results-stage5-bench.json`](bootstrap/linux/x64/stage4/results-stage5-bench.json) (`rc5opt_3` fixed-point object `sha256: 4ee865cf...`, checked overflow/div0/bounds/handle traps preserved across every engine).

| Workload | `rc4opt_3` (ms) | **`rc5opt_3` (ms)** | `gcc -O2` (ms) | `clang -O2` (ms) | `rustc -O3` (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `sieve_arith` | 42.420 | **29.028** | 31.977 | 30.394 | 26.273 |
| `packet_framer` | 24.781 | **14.685** | 16.016 | 12.085 | 12.681 |
| `f64_dot_norm` | 37.345 | **10.312** | 7.795 | 8.099 | 8.358 |
| `hashmap_ops` | 36.993 | **19.867** | 12.426 | 12.528 | 13.985 |

- **`sieve_arith`:** beats `gcc -O2` (**−9.2%**) and `clang -O2` (**−4.5%**).
- **`packet_framer`:** beats `gcc -O2` (**−8.3%**).
- **Cross-OS optimizing backends (CI hardware runs):** up to **`3.44×`** speedup on Linux ARM64, **`2.285×`** on Apple Silicon Mach-O, and **`1.336×` / −58.25% `.text`** on Windows x64 MSVC.

### Flagship Pure-Runelle Apps vs Node.js v22 (7 Paired Trials)

Source: [`apps/stage4/results-flagship-bench.json`](apps/stage4/results-flagship-bench.json).

| App | Native Size | Startup / Cold | Compute / Burst | Peak RSS (Native vs Node) |
| --- | ---: | ---: | ---: | ---: |
| `rmcp_daemon` | **128.8 KiB** | **4.674 ms** (`20.25×` faster) | **216.02 ms** vs 272.00 ms | **972 KiB** vs 34,920 KiB (`35.93×` lower) |
| `rtensor_cli` / `_spell` | **48.6 KiB** | **2.985 ms** (`25.93×` faster) | **9.759 ms** vs 104.856 ms (`10.75×` faster) | **640 KiB** vs 25,588 cold / 31,860 compute KiB |

### Real-Silicon NVIDIA GPU Proof (`Tesla T4`, `sm_75`, CUDA 13.0)

Prior silicon run verified **8/8 checked CUDA kernels** (`0` spills, replay deterministic; `add_i32_vec4` **0.0119 ms / 131.95 GB/s** = `13.49×` C++ / `18.93×` Rust; `matmul_f32_tiled` **0.0266 ms / 19.692 GFLOP/s** = `141.02×` C++ / `146.76×` Rust) and **5/5 core pure-Runelle PTX 8.0+ kernels** (`32` lane checks). The expanded **14** PTX kernels and `rllm --backend gpu` are offline-verified; re-run on Colab T4 or RTX 5080 (`sm_120`) with:

```sh
bash compiler/cuda-kit/home-rtx5080-all.sh --mode confirm --verify-pure-ptx --verify-rllm
```

---

## Verification & Documentation

- **Cross-OS CI Matrix (9/9 jobs):** Linux x64 (unified 51-subsystem check + Khronos `spirv-val`/`spirv-dis` + `wasm-validate` + Wasmtime), Windows x64 MSVC, Linux ARM64, macOS Apple Silicon ARM64, macOS Intel x64, and offline cross-target checks.
- **Frozen v1.0 baseline pins:** `sha256sum --quiet -c tools/macos/SHA256SUMS` (**73/73**).
- **Guides & References:**
  - [`docs/AGENT_GUIDE.md`](docs/AGENT_GUIDE.md) — complete workflow & 51-module stdlib reference
  - [`docs/DISTRIBUTION.md`](docs/DISTRIBUTION.md) — reproducible packaging, `runelle migrate`, and installers
  - [`docs/ZERO_NODE_TOOLCHAIN.md`](docs/ZERO_NODE_TOOLCHAIN.md) — native LSP & Ed25519 package registry
  - [`docs/AGENT_SYSTEMS_BLUEPRINT.md`](docs/AGENT_SYSTEMS_BLUEPRINT.md) — architecture for agent & daemon systems
  - [`MIGRATION_AND_VERSIONING.md`](MIGRATION_AND_VERSIONING.md) — SemVer, edition, and compatibility policy
  - [`SUPPORTED_PROFILES.md`](SUPPORTED_PROFILES.md) · [`SPEC_1_0.md`](SPEC_1_0.md) · [`COMPATIBILITY_1_0.md`](COMPATIBILITY_1_0.md)

### Host Interpreter Quick Check (Optional Node Reference Path)

```sh
node --permission --allow-fs-read=. foundation.test.js
node cli.js check example.runelle
node cli.js run example.runelle
```

## License

Developed by Mashiron Labs / Yuuzulight. See [`LICENSE`](LICENSE) and [`MIGRATION_AND_VERSIONING.md`](MIGRATION_AND_VERSIONING.md) for terms.
