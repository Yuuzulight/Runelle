# Runelle Migration, Versioning & 1.0 Release Qualification

- **Status:** Pre-1.0 process and migration draft (Area 10 of Issue #1). No 1.0 release exists yet.
- **Primary Baseline Sources:** Issue #1, Issue #2, Issue #7, `README.md`, `SYSTEM.md`, `MODULES.md`, `VERIFICATION.md`, `RESULTS.md`, and `cli.js`.

## 1. Current Pre-1.0 Integration & Versioning State
- `main` holds only the initial commit (`017ec2c8`, `README.md`). All **46** active PRs (`#3`–`#49`) are currently open and unmerged as of `2026-12-28`.
- **Two parallel open PR stacks exist:**
  1. **Language / Stdlib / System-Dialect stack:** `#3 -> #5 -> #6 -> #8 -> #10 -> #11 -> #13 -> #15 -> #18 -> #21/#22/#23 -> #25 -> #27 -> #29 -> #31 -> #32 -> #33 -> #35 -> #37 (private/system-dialect)` plus `#46` (Hero examples) and `#47` (decimal codec).
  2. **Self-hosting / Lexer-Parser-Lowering-Bootstrap stack:** `#12 -> #14 -> #16 -> #17 -> #19 -> #20 -> #24/#26 -> #30 -> #34 -> #36 -> #38 (Windows x64 self-build) -> ... -> #49 (bootstrap-nominal-loop)`.
- **No license decision has been made yet** (`README.md`: source files carried no license/copyright headers; a formal license must be chosen before any external/1.0 release).

## 2. Dialect & Alias Migration Rules
Existing classic Runelle files remain supported alongside the opt-in `system`/`domain` dialect.

### 2.1 File-by-File Dialect Opt-In (No Forced Rewrite)
- Migrate incrementally per file by changing the header (`program -> system`, `module -> domain`). Classic and themed libraries link transparently in the same module graph (`SYSTEM.md`), and both `export fn` and `export art` work in themed `domain` libraries.
- **Exception (contracts):** Themed files reject `requires` and `authority` in code, so scalar functions using `requires` must remain in classic syntax (`program` / `fn`), whereas themed functions using `ensures` alone already work.
- **Identifier reservation check:** Before opting a file into `system`/`domain`, verify no local identifier uses `generate`, `authority`, or `requires`.
- **Optional `input Bytes` / `strings` headers:** `input Bytes` is entry-only (`program`/`system`, forbidden in `module`/`domain` libraries) and must appear **before** `strings` when both are present, immediately after the header and before imports. Libraries may opt into `strings` alone before imports. Without `strings`, identifiers named `String` keep their prior meaning.

### 2.2 CLI Alias Policy
- `node cli.js inspect` is an exact alias for `node cli.js check` on the `09ab49c2` (`private/system-dialect`) stack (rejected on `f8228236`, which also rejects module commands and themed scalar input).
- `node cli.js invoke` is an exact alias for `node cli.js run` on the `09ab49c2` (`private/system-dialect`) stack (rejected on `f8228236`).
- On the two pinned stacks (`private/system-dialect`, `Yuuzulight/bootstrap-nominal-loop`), `generate`, `build`, `enhance`, and `release` remain disabled (`SYSTEM.md`). Separately, `Yuuzulight/mac-validation-c176c10` provides preview `build` (macOS `arm64`/`x64` Mach-O via `tools/macos/app.js`) and platform-dispatched `native` (macOS `arm64`/`x64` via `tools/macos/app.js` on `darwin`, Windows `x64` via `compiler/native.js` on `win32`) verbs for closed scalar previews (`tools/macos/README.md`). Do **not** script against `generate`, `enhance`, `release`, or unstabilized `build`/`native` interfaces until unified target/optimizer/packaging specs are approved.

### 2.3 Legacy Host-Job Grant Names
- Canonical forms: `Host.Read<Snapshot>`, `Host.Read<Text>`, `Host.Transform<Compare>`, `Host.Notify<Completion>`.
- Legacy grant names remain syntax aliases; legacy `snapshot` retains the Folio backend marker requirement. Hosts must validate targets and consent explicitly.

## 3. Change-Classification Matrix for Spec & Compat PRs

| Change Type | Minimum Bump (post-1.0) | Required Evidence |
| --- | --- | --- |
| Docs clarification only (no semantic change) | None / Patch | Source cross-check against repo files |
| New opt-in header, stdlib fn, or alias preserving existing behavior | Minor | Unit + negative tests; zero regressions in prior suite |
| New diagnostic code on previously rejected input | Minor | Negative test asserting code + line/module format |
| Changed error/exit code on previously valid or specified input | Major | Migration note + compatibility test update |
| Tightened resource limit or removed syntax/CLI verb | Major | Deprecation notice (1 minor cycle) + migration guide |
| Soundness / security fix rejecting unsound input | Patch (with callout) | Reproducible counterexample + negative regression test |
| IR / Wasm / Native ABI layout change | Major (post-1.0) | Cross-target parity suite + versioned ABI doc update |

## 4. 1.0 Release Qualification Gates (Checklist from Issue #1, #2, #7)

Runelle MUST NOT be tagged `1.0.0` until every gate below has reproducible, independently reviewed evidence:

- [ ] **Core Integration (Phases 1–3):** Foundation interpreter (`#3`), Rust/Wasm job core (`#5`), and core pure language/modules/contracts/data/collections/strings/generics/traits merged onto `main` with clean serial test suite.
- [ ] **IR & Native Backends (Phases 4–5):** Frozen typed IR specification, validation, optimization rules, reference semantics, and native ABI/ownership/interoperability spec across declared 1.0 targets (not Windows x64 COFF alone).
- [ ] **Self-Hosted Reproducible Bootstrap (Phases 6–7):** Runelle compiler built with itself twice, byte-comparable reproducible artifacts, and conformance tests passing without Node or Rust in the normal build path.
- [ ] **Formal Verification Evidence (Issue #7):** Clear separation of `proved` / `refuted` / `unknown` / test-only; small trusted replay checker; explicit trust boundary covering frontend, toolchain, host assumptions, foreign calls, and unsupported paths; negative/tampered-evidence tests.
- [ ] **Benchmark & Reliability Discipline (Issue #2):** Existing Blood comparisons (`benchmarks/blood/`) and local workflow harnesses (`benchmarks/workflows/`, correctness-only) are **private** internal engineering tracks (private comparison timing disabled; publication requires separate approval). Any public performance claim requires frozen inputs/outputs, cold vs warm timings, median/p95/peak memory, interleaved runs with uncertainty, deterministic replay, cancellation/resource-exhaustion/cleanup parity, and comparisons against mainstream baselines (Python, Node.js, jq, ripgrep, Rust, C++).
- [ ] **Spec, Compat & Licensing (Area 10):** Stable `SPEC_1_0.md`, `COMPATIBILITY_1_0.md`, `MIGRATION_AND_VERSIONING.md`, frozen diagnostic/exit-code contract, documented LTS/support policy (M18), and an explicit license/copyright decision (`README.md`).
- [ ] **Paused Scope Boundary:** GPU/acceleration (M14) and Aether explicitly remain excluded/paused unless separately qualified and approved.
