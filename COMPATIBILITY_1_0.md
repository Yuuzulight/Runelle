# Runelle 1.0 Release Candidate Compatibility Contract

> **Released baseline note:** This records the RC compatibility contract. The public v1.0.0 tag now exists. Use [Supported profiles and targets](SUPPORTED_PROFILES.md) for the exact current released support matrix and qualification, rather than reading older CI-scoped or aggregate-support labels below as full-language backend guarantees. The compatibility policy remains separate.

- **Status:** Runelle 1.0 Release Candidate (`1.0-rc`) compatibility contract.
- **Primary Sources:** `README.md`, `SYSTEM.md`, `MODULES.md`, `CONSTANTS.md`, `STRINGS.md`, `GENERICS.md`, `TRAITS.md`, `VERIFICATION.md`, `RESULTS.md`, `DIAGNOSTICS_SCHEMA.md`, `PRELINK_VALIDATION.md`, `PROVENANCE.md`, `bootstrap/darwin/arm64/REPRODUCIBLE.md`, and `cli.js`.

## 1. Semantic Versioning Contract (Applies at 1.0.0)
Runelle adopts **Semantic Versioning 2.0.0** (`MAJOR.MINOR.PATCH`) starting at `1.0.0`:
- **Pre-GA (`1.0-rc`):** Release-candidate fixes preserve documented CLI, diagnostic, and interpreter contracts while stabilizing platform CI and final licensing sign-off.
- **MAJOR (`X.0.0`):** Breaking changes to accepted syntax, static typing rules, runtime semantics, fault/error codes, exit codes, CLI flags, detached API shapes, proof-evidence schema, or declared resource-limit minimums.
- **MINOR (`1.Y.0`):** Backwards-compatible additions (new opt-in headers, new stdlib functions, new backends, relaxed limits that preserve prior acceptance, new diagnostic fields that do not remove existing fields).
- **PATCH (`1.Y.Z`):** Backwards-compatible bug fixes, soundness fixes, performance improvements preserving exact semantics, and documentation clarifications. Soundness fixes that reject previously unsound/malformed programs must be explicitly flagged in release notes.

## 2. Backend & Platform Support Matrix (1.0 RC Reality)

| Feature | Pure Interpreter (`runelle/pure.js`) | Verify / Replay (`verify`/`replay`) | Scalar Rust / Wasm (`compiler/`) | Darwin `arm64` Self-Host (`bootstrap/darwin/arm64/`) | Windows `x64` Bootstrap (`bootstrap/`) |
| --- | --- | --- | --- | --- | --- |
| Classic scalar `Int` / `Bool` functions & loops | Supported (verified) | Annotated fns without reachable calls or `repeat` | Supported (verified on Darwin `arm64`; Linux/Windows CI) | Supported (verified 3-stage fixed point) | CI-scoped (`windows-x64` workflow) |
| Host jobs (`Host.Read`, `Host.Transform`, `Host.Notify`) | Host runner (`runelle/index.js` `createRunner`) | Rejected (`UnsupportedJob`) | Supported (Rust/Wasm, verified) | N/A | N/A |
| `system` / `domain` dialect | Supported (verified) | Scalar `system` supported (`domain` -> `UnsupportedModules`) | Scalar `system` accepted by `emitPure` (`domain` -> `UnsupportedModules`) | Supported (classic & themed headers) | CI-scoped (classic & themed headers) |
| Contextual `invoke` call / `geis` precondition | Themed pure ordinary calls and ghost clauses via existing parser | Same scalar proof/replay scope and existing unsupported diagnostics | Same scalar IR and Rust emission; clauses erased | Not extended; existing syntax rejection | Not extended; existing syntax rejection |
| Pure modules (`module` / `domain`, `import` / `access`) | Supported (verified) | Rejected (`UnsupportedModules`) | Rejected (`UnsupportedModules`) | Not supported | Not supported |
| Private scalar `const` / `rune` | Supported (verified) | Rejected (`UnsupportedConstants`) | Rejected (`UnsupportedConstants`) | Not supported | Not supported |
| Immutable `String` & interpolation | Supported (verified) | Rejected (`UnsupportedStrings`) | Rejected (`UnsupportedStrings`) | Not supported | Not supported |
| Generics & predicate traits (`trait` / `impl` / `grant`) | Supported (verified) | Rejected (`UnsupportedGenerics` / `UnsupportedTraits`) | Rejected (`UnsupportedGenerics` / `UnsupportedTraits`) | Not supported | Not supported |
| Detached aggregate `runResult` (structs, collections, opt-in escaping enums) | Supported (verified, `runelle/result.js`; enums require `{ allowEnums: true }` / `runEnumResult`) | Rejected (`ScalarRoot`) | Rejected (`ScalarRoot`) | Nominal native calls/returns (`form`) | Nominal native calls/returns |
| Native scalar binaries (`build` / `native`) | N/A | N/A | macOS `arm64` verified (`tools/macos/app.js`); Windows `x64` (`compiler/native.js`) & Intel macOS CI-scoped | Native Mach-O `arm64` (`libSystem.B.dylib` only) | Windows `x64` COFF (CI-scoped) |
| M14 (GPU / Aether acceleration) | Paused / Excluded | Paused / Excluded | Paused / Excluded | Paused / Excluded | Paused / Excluded |

## 3. CLI Compatibility Contract (`cli.js`)

### 3.1 Active Commands & Aliases
All commands support optional `--format text` (default) or `--format json` / `--format=json` (except `lsp`, which speaks Content-Length JSON-RPC over stdio). See `DIAGNOSTICS_SCHEMA.md` for the exact JSON envelope.

| Command | Alias | Arguments | Exit `0` Condition | Exit `1` Condition |
| --- | --- | --- | --- | --- |
| `node cli.js check FILE` | `inspect` | 1 source file | Valid syntax/types; prints `OK` | Parse/type/limit/UTF-8/IO error |
| `node cli.js run FILE [INPUT]` | `invoke` | 1 source file + optional binary input (`<= 256` bytes, only when `hasInput`) | Execution succeeds; prints result value | Any check/input/runtime fault |
| `node cli.js check-modules ENTRY LIB ...` | — | Entry + `1..16` libraries | Valid linked graph; prints `OK` | Module/type/limit/IO error |
| `node cli.js run-modules ENTRY [--input INPUT] LIB ...` | — | Entry + optional `--input` in first arg position + `1..16` libraries | Execution succeeds; prints result value | Graph checked before opening `--input`; any fault exits `1` |
| `node cli.js verify FILE` | — | 1 scalar `program`/`system` file (no `module`/`domain`) | Nonempty proof report where **every** item has `status === 'proved'`; prints JSON | `refuted`, `unknown`, absent contracts, parse error, `UnsupportedJob`, `UnsupportedModules` |
| `node cli.js replay FILE EVIDENCE` | — | 1 scalar `program`/`system` source + 1 UTF-8 JSON file (`<= 262,144` bytes) | Independently rebuilt report where **every** item has `status === 'proved'`; prints JSON | Invalid/tampered evidence, extra fields in refutation witness (`InvalidCertificate`), `refuted`, `unknown`, size/parse error |
| `node cli.js build FILE NEW_OUTPUT` | — | 1 closed scalar file + new output path | Compiles macOS scalar Mach-O via `tools/macos/app.js` | Existing target (`EEXIST`), unsupported features, toolchain/runtime error |
| `node cli.js native FILE` | — | 1 closed scalar file | Compiles and runs native scalar binary (Darwin via `tools/macos/app.js`, Windows via `compiler/native.js`); respects `--format json` on all platforms | Unsupported features, runtime fault, toolchain error |
| `node cli.js pkg lock\|check\|run ROOT_DIR ...` | — | Offline package subcommand (`pkg/runner.js`) | Generates lockfile, validates, or executes verified package offline | Manifest/lockfile/digest/graph/runtime fault |
| `node cli.js profile FILE ...` | — | Pure source + optional `--input`, `--max-fuel`, `--max-trace`, libraries (`tools/profiler`) | Emits deterministic profile JSON (`status === 'ok'`) | Program fault (`status === 'fault'`) or usage/IO error |
| `node cli.js provenance verify\|hash ...` | — | Ledger verification or relative-POSIX file hashing (`bootstrap/provenance.js`) | Valid canonical ledger/hash | Tamper, schema, digest, or path error |
| `node cli.js prelink OBJECT_FILE [--target auto\|coff-x64\|macho-arm64]` | — | COFF x64 or Mach-O `arm64` object file (`bootstrap/prelink-validate.js`) | Object passes all structural/relocation/overlap invariants | Any pre-link validation error |
| `node cli.js lsp` | — | None (stdio JSON-RPC server via `tools/lsp`) | Clean `shutdown` followed by `exit` | `exit` without `shutdown` or invalid CLI args |

- **Disabled verbs:** `generate`, `enhance`, and `release` remain disabled (`Usage`).
- **Stream & sanitization contract:** Normal text output writes to `stdout`; text errors write a single sanitized diagnostic line to `stderr`. Under `--format json`, all output (success and error) writes a single JSON line to `stdout` with empty `stderr`, scrubbing absolute host paths and raw evidence excerpts from error diagnostics.

## 4. API & Embedding Compatibility Contracts

### 4.1 Detached Pure Result API (`runelle/pure.js` — `runResult` / `runEnumResult`, `runelle/result.js`)
- Signatures: `runResult(source, input, expectedType, options?)` and `runEnumResult(source, input, expectedType)` (shorthand for `runResult(source, input, expectedType, { allowEnums: true })`).
- `input`: required non-shared `Uint8Array`/`Buffer` up to `256` bytes when the program declares `input Bytes` (`MissingInput` if omitted), and `undefined` otherwise (`UnexpectedInput` if provided).
- `expectedType`: exact nominal struct, collection, or (when opted in) enum name in `source` (rejects scalar roots with `ResultType`). Structs and collections are detached by default; escaping enums require `{ allowEnums: true }` (or `runEnumResult`) and otherwise fail with `UnsupportedResult`.
- Return shape: frozen null-prototype records for structs, frozen detached enum payloads for escaping enums, and frozen ordinary arrays (`Array.prototype`) for collections, containing only numeric `Int`, boolean `Bool`, and nested supported structs/enums/collections. `Bytes` are forbidden even inside empty collections (`UnsupportedResult`).
- No internal storage, record prototype chain, input view, or interpreter array leaks to callers; shared values become distinct frozen copies. Failure returns no partial result.

### 4.2 Host-Job Runner API (`runelle/index.js` — `createRunner`, `runelle/check.js` — `check`)
- Embedders bind trusted callbacks and explicitly authorize each operation (`authorize(op)`).
- `check(source)` returns checked steps, the returned slot key (`result`), required operations, budget fields, and `legacyPage`.
- Hosts must honor cancellation and await drain before reusing a runner.

### 4.3 IR, Wasm, and Native ABI Compatibility
- **Current 1.0 RC status:** `ir/` and `compiler/opt/` provide a versioned typed IR schema and optimization library, and `runelle/abi/` provides layout and JS-callback contract validation. `compiler/` scalar/job Rust/Wasm emitters remain separate from `ir/`.
- **Post-RC / 1.0 GA target:** Freeze cross-backend IR lowering, Wasm host-import ABI, and multi-target native ABI once Linux and Windows CI runners complete full qualification.

## 5. Stable Diagnostic & Fault Code Taxonomy (1.0 RC Baseline)
Codes grouped by contract domain; 1.0 freezes existing names and only adds new codes:
- **IO / Input / Runtime Limits:** `File`, `Source`, `InvalidUtf8`, `InputLimit`, `UnexpectedInput`, `MissingInput`, `InputType`, `Limit`, `Storage`
- **Syntax / Types:** `Syntax`, `Type`, `Range`, `Duplicate`, `Unknown`
- **Modules:** `ModuleLimit`, `ModuleHeader`, `DuplicateModule`, `UnusedModule`, `MissingModule`, `MissingExport`, `PrivateExport`, `ModuleCycle`, `DuplicateImport`, `ExportType`
- **Constants:** `ConstantLimit`, `ConstantCycle`, `ConstantType`, `ConstantEffect`, `ConstantOverflow`, `ConstantDivision`
- **Strings:** `StringLimit`, `StringControl`, `StringUnicode`, `StringEscape`, `StringEnd`, `Interpolation`, `InterpolationType`
- **Generics & Traits:** `GenericLimit`, `InstantiationLimit`, `GenericExport`, `GenericCallback`, `GenericSignature`, `GenericBody`, `TraitLimit`, `ImplementationLimit`, `UnknownTrait`, `DuplicateTrait`, `TraitSignature`, `UnknownImplementation`, `ImplementationType`, `DuplicateImplementation`, `MissingImplementation`, `TraitMethod`
- **Detached Results:** `ResultType`, `UnsupportedResult`, `ResultDepth`, `ResultTraversal`, `ResultSize`, `ScalarRoot`
- **Unsupported Target / Feature Gates:** `UnsupportedJob`, `UnsupportedModules`, `UnsupportedConstants`, `UnsupportedStrings`, `UnsupportedGenerics`, `UnsupportedTraits`
- **Provenance & Pre-Link:** `InvalidSchema`, `InvalidPath`, `InvalidDigest`, `InvalidStatus`, `StageReference`, `DigestMismatch`, `FileDigestMismatch`, `OverlappingRegion`, `InvalidRelocationType`, `RelocationOutOfBounds`, `InvalidSymbolSection`, `MissingSymbolTable`, `TruncatedSymbolTable`

## 6. Deprecation Policy (Applies at 1.0.0)
- No stable feature is removed without at least one full minor release cycle of deprecation warning (or major version bump with a documented migration path).
- Deprecated aliases (`inspect`, `invoke`, legacy grant names) remain accepted through the full 1.x line unless a security/soundness defect forces earlier removal.
- Security or soundness fixes that narrow previously accepted unsound inputs take precedence and require explicit release-note callouts plus negative regression tests.
