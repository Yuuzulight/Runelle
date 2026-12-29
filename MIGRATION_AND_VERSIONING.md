# Runelle Migration, Versioning & 1.0 RC Support Policy

> **Released baseline note:** Historical RC policy: the v1.0.0 tag and release are now published. See [Supported profiles and targets](SUPPORTED_PROFILES.md) for the exact release support evidence and source/asset boundary. The release tag is not a new license grant; a root `LICENSE` file is absent in the pinned release source. This note does not amend licensing or versioning policy.

- **Status:** Runelle 1.0 Release Candidate (`1.0-rc`) migration, versioning, and support policy.
- **Primary Sources:** `README.md`, `SPEC_1_0.md`, `COMPATIBILITY_1_0.md`, `DIAGNOSTICS_SCHEMA.md`, `PRELINK_VALIDATION.md`, `PROVENANCE.md`, `bootstrap/darwin/arm64/REPRODUCIBLE.md`, and `cli.js`.

## 1. Integrated 1.0 RC State, Support & Licensing Policy
- **Integrated repository surface:** The Runelle 1.0 RC integration tree unifies the core host-job and pure interpreters (`runelle/`), `system`/`domain` dialect, escaping enums and `runResult`, scalar verification and replay, Rust/Wasm parity harnesses (`compiler/`), pure standard library (`stdlib/`), offline package manager (`pkg/`), typed IR and optimizer (`ir/`, `compiler/opt/`), memory/ownership and ABI libraries (`runelle/memory/`, `runelle/abi/`), structured concurrency/app/CPU-tensor runtimes (`runtime/`), profiler (`tools/profiler/`), multi-module stdio LSP (`tools/lsp/`), pre-link object validator (`bootstrap/prelink-validate.js`), deterministic provenance ledger (`bootstrap/provenance.js`), and 3-stage Darwin `arm64` self-hosting (`bootstrap/darwin/arm64/`).
- **Support policy:** Semantic Versioning 2.0.0 guarantees begin at `1.0.0` GA. During `1.0-rc`, regressions, soundness defects, and cross-platform CI issues are fixed on the RC line with regression tests. Long-term support (LTS) windows begin once `1.0.0` GA is tagged.
- **Licensing policy:** All repository files are copyright Mashiron Labs / Yuuzulight (All Rights Reserved during pre-GA `1.0-rc`). A repository-wide `LICENSE` file will be published alongside the `1.0.0` GA release before external distribution.

## 2. Dialect & Alias Migration Rules
Existing classic Runelle files remain supported alongside the opt-in `system`/`domain` dialect.

### 2.1 File-by-File Dialect Opt-In (No Forced Rewrite)
- Migrate incrementally per file by changing the header (`program -> system`, `module -> domain`). Classic and themed libraries link transparently in the same module graph (`SYSTEM.md`), and both `export fn` and `export art` work in themed `domain` libraries.
- **Contracts:** Themed files continue rejecting raw `requires` and `authority` in code; change classic precondition clauses to contextual `geis` when opting a file into the themed dialect. Both dialects keep `ensures`. Geis has the same static ghost-clause meaning; it does not enforce preconditions at runtime.
- **Optional calls:** `invoke f(args)` in a themed pure expression is the same checked ordinary function or scalar built-in call as `f(args)`. Do not rewrite constructors, collection/byte operations or host calls. Invoking the separate low-level bootstrap compilers does not admit the new aliases.
- **Identifier reservation check:** Before opting a file into `system`/`domain`, verify no local identifier uses `generate`, `authority`, or `requires`. The contextual spellings `invoke` and `geis` remain legal identifiers.
- **Optional `input Bytes` / `strings` headers:** `input Bytes` is entry-only (`program`/`system`, forbidden in `module`/`domain` libraries) and must appear **before** `strings` when both are present, immediately after the header and before imports. Libraries may opt into `strings` alone before imports. Without `strings`, identifiers named `String` keep their prior meaning.

- **Experimental `system wards`:** Separately opted-in standalone scalar interpreter/profile support only. Existing `program`, `system`, modules and identifier meanings remain unchanged; all scalar compiler/proof/replay paths reject with `UnsupportedWard`. A future stable opt-in requires the minor feature gate below; an ABI or IR layout change requires the separate major gate. See [EXPERIMENTAL_WARDS.md](EXPERIMENTAL_WARDS.md).

- **Experimental `system weaves`:** Standalone scalar explicit typed composition with ordinary nested-call lowering, no ABI/IR change or hidden effects. Old grammar and identifiers remain unchanged; the ordinary compiled source paths are eligible only under existing scalar limitations (not an independent native bootstrap feature). See [EXPERIMENTAL_WEAVES.md](EXPERIMENTAL_WEAVES.md).

### 2.2 CLI Alias & Subcommand Policy
- `node cli.js inspect` is a supported alias for `node cli.js check`.
- `node cli.js invoke` is a supported alias for `node cli.js run`.
- `build` (macOS scalar Mach-O via `tools/macos/app.js`), `native` (Darwin via `tools/macos/app.js`, Windows via `compiler/native.js`), `pkg`, `profile`, `provenance`, `prelink`, and `lsp` are active CLI subcommands on 1.0 RC.
- `generate`, `enhance`, and `release` remain disabled. Do not script against disabled verbs.

### 2.3 Legacy Host-Job Grant Names
- Canonical forms: `Host.Read<Snapshot>`, `Host.Read<Text>`, `Host.Transform<Compare>`, `Host.Notify<Completion>`.
- Legacy grant names remain syntax aliases; legacy `snapshot` retains the Folio backend marker requirement. Hosts must validate targets and consent explicitly.

## 3. Change-Classification Matrix

| Change Type | Minimum Bump (post-1.0) | Required Evidence |
| --- | --- | --- |
| Docs clarification only (no semantic change) | None / Patch | Source cross-check against repo files |
| New opt-in header, stdlib fn, or alias preserving existing behavior | Minor | Unit + negative tests; zero regressions in prior suite |
| New diagnostic code on previously rejected input | Minor | Negative test asserting code + line/module format |
| Changed error/exit code on previously valid or specified input | Major | Migration note + compatibility test update |
| Tightened resource limit or removed syntax/CLI verb | Major | Deprecation notice (1 minor cycle) + migration guide |
| Soundness / security fix rejecting unsound input | Patch (with callout) | Reproducible counterexample + negative regression test |
| IR / Wasm / Native ABI layout change | Major (post-1.0) | Cross-target parity suite + versioned ABI doc update |

## 4. Platform Verification & Scope Boundaries (1.0 RC)

| Area | 1.0 RC Status | Evidence & Boundary |
| --- | --- | --- |
| **Apple Silicon macOS (`darwin-arm64`)** | **Verified** | Full serial `node --test --test-concurrency=1` suite (0 failures, 0 skips), `shasum -a 256 -c tools/macos/SHA256SUMS`, `tools/macos/smoke.js`, contract `verify`/`replay`, pure/AOT/Wasm/Wasmtime parity (`tools/verify-m1-m2-parity.js`), and 3-stage bit-identical Darwin `arm64` self-hosting (`bootstrap/darwin/arm64/repro-check.js`) with Mach-O pre-link validation and verified provenance ledger. |
| **Linux (`x64`) & Windows (`x64`) CI** | **CI-Defined** | Configured in `.github/workflows/ci.yml` with `--test-concurrency=1` and platform-scoped filtering of Darwin `arm64`-only tests; requires live Linux/Windows runner execution before `1.0.0` GA tagging. |
| **Intel macOS (`x86_64`)** | **Advisory CI** | Configured as advisory (`continue-on-error: true`) in `.github/workflows/ci.yml`; Darwin `arm64` self-hosting does not qualify Intel `x86_64` hardware. |
| **Benchmark Discipline** | **Policy Enforced** | Private internal benchmark comparisons remain excluded from public release claims. Public performance claims require frozen inputs/outputs, cold vs warm timings, median/p95/peak memory, deterministic replay, and comparisons against mainstream baselines. |
| **Paused Scope (M14)** | **Paused / Excluded** | M14 (GPU/Aether hardware acceleration) remains paused and explicitly excluded from Runelle 1.0 RC. |
