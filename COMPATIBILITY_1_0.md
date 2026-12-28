# Runelle 1.0 Compatibility Contract

- **Status:** Pre-1.0 compatibility policy draft (Area 10 of Issue #1). No 1.0 release exists yet.
- **Primary Baseline Sources:** `README.md`, `SYSTEM.md`, `MODULES.md`, `CONSTANTS.md`, `STRINGS.md`, `GENERICS.md`, `TRAITS.md`, `VERIFICATION.md`, `RESULTS.md`, and `cli.js` across open PR stacks (`private/system-dialect` @ `09ab49c2`, `Yuuzulight/bootstrap-nominal-loop` @ `f8228236`).

## 1. Semantic Versioning Contract (Applies at 1.0.0)
Runelle adopts **Semantic Versioning 2.0.0** (`MAJOR.MINOR.PATCH`) starting at `1.0.0`:
- **Pre-1.0 (`0.x.y`):** Breaking changes are permitted between minor versions with documented migration notes. No stable ABI or cross-backend parity claim applies yet (`README.md`).
- **MAJOR (`X.0.0`):** Breaking changes to accepted syntax, static typing rules, runtime semantics, fault/error codes, exit codes, CLI flags, detached API shapes, proof-evidence schema, or declared resource-limit minimums.
- **MINOR (`1.Y.0`):** Backwards-compatible additions (new opt-in headers, new stdlib functions, new backends, relaxed limits that preserve prior acceptance, new diagnostic fields that do not remove existing fields).
- **PATCH (`1.Y.Z`):** Backwards-compatible bug fixes, soundness fixes, performance improvements preserving exact semantics, and documentation clarifications. Soundness fixes that reject previously unsound/malformed programs must be explicitly flagged in release notes.

## 2. Backend & Feature Support Matrix (Current Open PR Reality)

| Feature | Pure Interpreter (`runelle/pure.js`) | Scalar Verify / Replay (`verify`/`replay`) | Scalar Emitter / Wasm / Rust (`compiler/`) | Windows x64 Bootstrap (`#38`–`#49`) |
| --- | --- | --- | --- | --- |
| Classic scalar `Int` / `Bool` functions & loops | Supported | Annotated fns without reachable calls or `repeat` (calls/`repeat` yield `unknown` unless concretely refuted) | Supported (`#5`, `#9`) | Supported (profile subset) |
| Host jobs (`Host.Read`, `Host.Transform`, `Host.Notify`) | Host runner (`runelle/index.js` `createRunner`; not `runelle/pure.js`) | Rejected (`UnsupportedJob`) | Supported (`#5` Rust/Wasm) | N/A |
| `system` / `domain` dialect | Supported on `09ab49c2` (`#37`); rejected on `f8228236` (`program`-only) | Scalar `system` only on `09ab49c2` (`domain` -> `UnsupportedModules`); rejected on `f8228236` | Scalar `system` accepted by `emitPure` on `09ab49c2` (`domain` -> `UnsupportedModules`); rejected on `f8228236` | Classic & themed headers (`#41`, `#48`) |
| Pure modules (`module` / `domain`, `import` / `access`) | Supported (`#15`) | Rejected (`UnsupportedModules`) | Rejected (`UnsupportedModules`) | Not supported |
| Private scalar `const` / `rune` | Supported (`#18`) | Rejected (`UnsupportedConstants`) | Rejected (`UnsupportedConstants`) | Not supported |
| Immutable `String` & interpolation | Supported (`#23`) | Rejected (`UnsupportedStrings`) | Rejected (`UnsupportedStrings`) | Not supported |
| Generics & predicate traits (`trait` / `impl` / `grant`) | Supported (`#27`, `#29`) | Rejected (`UnsupportedGenerics` / `UnsupportedTraits`) | Rejected (`UnsupportedGenerics` / `UnsupportedTraits`) | Not supported |
| Detached aggregate `runResult` | Supported (`#20`, `RESULTS.md`) | Rejected (`ScalarRoot`) | Rejected (`ScalarRoot`) | Nominal native calls/returns (`#40`, `#45`, `#49`) |
| General C ABI / Linux / macOS native binaries | N/A | N/A | Planned / Unstarted (M11) on the two pinned stacks; closed scalar previews exist on `Yuuzulight/mac-validation-c176c10` (macOS `arm64`/`x64` `build` and `native` plus Windows `x64` `native`, `tools/macos/README.md`) | Windows x64 COFF only (`#38`) |
| GPU / SIMD / CUDA / Aether | Paused (M14) | Paused (M14) | Paused (M14) | Paused (M14) |

## 3. CLI Compatibility Contract (`cli.js`)

### 3.1 Active Commands & Aliases
| Command | Alias | Arguments | Exit `0` Condition | Exit `1` Condition |
| --- | --- | --- | --- | --- |
| `node cli.js check FILE` | `inspect` (`09ab49c2`; rejected on `f8228236`) | 1 source file | Valid syntax/types; prints `OK` | Parse/type/limit/UTF-8/IO error |
| `node cli.js run FILE [INPUT]` | `invoke` (`09ab49c2`; rejected on `f8228236`) | 1 source file + optional binary input (`<= 256` bytes, only when `hasInput`) | Execution succeeds; prints result value | Any check/input/runtime fault |
| `node cli.js check-modules ENTRY LIB ...` (`09ab49c2`; rejected on `f8228236`) | — | Entry + `1..16` libraries | Valid linked graph; prints `OK` | Module/type/limit/IO error |
| `node cli.js run-modules ENTRY [--input INPUT] LIB ...` (`09ab49c2`; rejected on `f8228236`) | — | Entry + optional `--input` in first arg position + `1..16` libraries | Execution succeeds; prints result value | Graph checked before opening `--input`; any fault exits `1` |
| `node cli.js verify FILE` | — | 1 scalar `program`/`system` file on `09ab49c2` (`program`-only on `f8228236`; no `module`/`domain`) | Nonempty proof report where **every** item has `status === 'proved'`; prints JSON | `refuted`, `unknown`, absent contracts, parse error, `UnsupportedJob`, `UnsupportedModules` |
| `node cli.js replay FILE EVIDENCE` | — | 1 scalar `program`/`system` source on `09ab49c2` (`program`-only on `f8228236`) + 1 UTF-8 JSON file (`<= 262,144` bytes) | Independently rebuilt report (extra top-level report fields discarded) where **every** item has `status === 'proved'`; prints JSON | Invalid/tampered evidence, extra fields in a refutation witness (`InvalidCertificate`), `refuted`, `unknown`, size/parse error |

- **Explicitly deferred verbs (must NOT be relied on until specified):** On the two pinned stacks (`private/system-dialect`, `Yuuzulight/bootstrap-nominal-loop`), `generate`, `build`, `enhance`, and `release` are disabled (`SYSTEM.md`). Separately, `Yuuzulight/mac-validation-c176c10` enables `build` (macOS `arm64`/`x64` Mach-O via `tools/macos/app.js`) and platform-dispatched `native` (macOS `arm64`/`x64` via `tools/macos/app.js` on `darwin`, Windows `x64` via `compiler/native.js` on `win32`) in `cli.js` for closed scalar previews (`tools/macos/README.md`), while `generate`, `enhance`, and `release` remain disabled everywhere.
- **Stream contract:** Normal output (`OK`, result value, or verification JSON) writes to `stdout`. Errors write a single diagnostic line to `stderr` (`<code> <module|'<entry>'> line <line> [<ref>]` for module/reference errors, `<code> line <line>` for `Constant*` errors, otherwise `error.code || error.message`).

## 4. API & Embedding Compatibility Contracts

### 4.1 Detached Pure Result API (`runelle/pure.js` — `runResult`, `f8228236` stack only; absent on `09ab49c2`)
- Signature: `runResult(source, input, expectedType)`.
- `input`: required non-shared `Uint8Array`/`Buffer` up to `256` bytes when the program declares `input Bytes` (`MissingInput` if omitted), and `undefined` otherwise (`UnexpectedInput` if provided).
- `expectedType`: exact nominal struct or collection name in `source` (rejects scalar roots with `ResultType`).
- Return shape: frozen null-prototype records for structs and frozen ordinary arrays (`Array.prototype`) for collections, containing only numeric `Int`, boolean `Bool`, and nested supported structs/collections. Bytes and enums are forbidden even inside empty collections (`UnsupportedResult`).
- No internal storage, record prototype chain, input view, or interpreter array leaks to callers; shared values become distinct frozen copies.
- Failure returns no partial result.

### 4.2 Host-Job Runner API (`runelle/index.js` — `createRunner`, `runelle/check.js` — `check`)
- Embedders bind trusted callbacks and explicitly authorize each operation (`authorize(op)`).
- `check(source)` returns checked steps, the returned slot key (`result`, not a result type), required operations, budget fields, and `legacyPage`.
- Hosts must honor cancellation and await drain before reusing a runner.

### 4.3 IR, Wasm, and Native ABI Compatibility
- **Current status:** **No stable IR, Wasm ABI, or native ABI guarantee yet.** `compiler/` backends remain separate and experimental (`README.md`).
- **1.0 requirement:** Before declaring 1.0, freeze:
  1. Versioned typed IR schema with deterministic validation rules and lowering-preservation tests.
  2. Wasm linear-memory / host-import signature contract.
  3. Calling convention, signed integer width/overflow behavior, aggregate layout, and ownership rules for every supported native target (beyond Windows x64 COFF).
  4. Independent proof-evidence JSON format (`VERIFICATION.md`): replay discards extra top-level report fields when rebuilding reports, rejects extra fields in refutation witnesses (`InvalidCertificate`), and loads no search code.

## 5. Stable Diagnostic & Fault Code Taxonomy (Preview Baseline)
Codes grouped by contract domain; 1.0 will freeze existing names and only add new codes:
- **IO / Input / Runtime Limits:** `File`, `Source`, `InvalidUtf8`, `InputLimit`, `UnexpectedInput`, `Limit`, `Storage`
- **Syntax / Types:** `Syntax`, `Type`, `Range`, `Duplicate`, `Unknown`
- **Modules:** `ModuleLimit`, `ModuleHeader`, `DuplicateModule`, `UnusedModule`, `MissingModule`, `MissingExport`, `PrivateExport`, `ModuleCycle`, `DuplicateImport`, `ExportType`
- **Constants:** `ConstantLimit`, `ConstantCycle`, `ConstantType`, `ConstantEffect`, `ConstantOverflow`, `ConstantDivision`
- **Strings:** `StringLimit`, `StringControl`, `StringUnicode`, `StringEscape`, `StringEnd`, `Interpolation`, `InterpolationType`
- **Generics & Traits:** `GenericLimit`, `InstantiationLimit`, `GenericExport`, `GenericCallback`, `GenericSignature`, `GenericBody`, `TraitLimit`, `ImplementationLimit`, `UnknownTrait`, `DuplicateTrait`, `TraitSignature`, `UnknownImplementation`, `ImplementationType`, `DuplicateImplementation`, `MissingImplementation`, `TraitMethod`
- **Detached Results:** `ResultType`, `UnsupportedResult`, `ResultDepth`, `ResultTraversal`, `ResultSize`, `ScalarRoot`
- **Unsupported Target / Feature Gates:** `UnsupportedJob`, `UnsupportedModules`, `UnsupportedConstants`, `UnsupportedStrings`, `UnsupportedGenerics`, `UnsupportedTraits`

## 6. Deprecation Policy (Applies at 1.0.0)
- No stable feature is removed without at least one full minor release cycle of deprecation warning (or major version bump with a documented migration path).
- Deprecated aliases (`inspect`, `invoke`, legacy grant names) remain accepted through the full 1.x line unless a security/soundness defect forces earlier removal.
- Security or soundness fixes that narrow previously accepted unsound inputs take precedence and require explicit release-note callouts plus negative regression tests.
