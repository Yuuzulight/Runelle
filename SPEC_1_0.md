# Runelle 1.0 Release Candidate Specification

> **Released baseline note:** This is the historical RC specification. v1.0.0 has since been published; for the exact released source, profile-specific support and actual CI evidence, see [Supported profiles and targets](SUPPORTED_PROFILES.md). The narrower compiler/target boundaries in that document do not change the specification of the individual integrated libraries.

- **Status:** Runelle 1.0 Release Candidate (`1.0-rc`) specification.
- **Organization:** Mashiron Labs (`https://github.com/Yuuzulight/Runelle`)
- **Primary Sources:** `README.md`, `SYSTEM.md`, `MODULES.md`, `CONSTANTS.md`, `STRINGS.md`, `GENERICS.md`, `TRAITS.md`, `VERIFICATION.md`, `RESULTS.md`, `DIAGNOSTICS_SCHEMA.md`, `PRELINK_VALIDATION.md`, `PROVENANCE.md`, `bootstrap/darwin/arm64/REPRODUCIBLE.md`, and `cli.js`.
- **Evidence Policy:** Every capability below is explicitly labeled **Verified (Darwin `arm64`)**, **Integrated JS Library / Tool**, **CI-Scoped (Linux / Windows / Intel)**, or **Paused / Outside 1.0 RC**. Unverified targets and paused features are never presented as shipped guarantees.

## 1. Design Principles & Scope
Runelle is a language for **bounded, typed workflows and local applications** built on deterministic evaluation, explicit host capabilities, finite resource budgets, and checkable contracts.
- **No implicit I/O or ambient authority:** Pure programs evaluate without filesystem, network, clock, or host callbacks. Host-job programs require explicit grants and host-side authorization.
- **Bounded execution:** Logical limits cap source size, runtime fuel, collection storage, string rendering, traversal depth, and module graph size.
- **Deterministic semantics:** Signed 32-bit checked integer arithmetic with truncating division, eager left-to-right argument evaluation (lazy `if` branches), and GC-free execution restricted to generated `no_std` job code (the JS interpreter, mocks, and host may allocate).
- **Platform verification boundary:** Native execution, scalar Mach-O builds, Wasm/AOT parity, and 3-stage bit-identical self-hosting are **verified on Apple Silicon macOS (`darwin-arm64`)**. Linux (`x64`) and Windows (`x64`) verification is defined in `.github/workflows/ci.yml` (Intel macOS `x86_64` is advisory CI).
- **Paused scope:** M14 (GPU/Aether accelerator execution) remains paused and excluded from Runelle 1.0 RC.

## 2. Source Dialects & Grammar Baseline

Runelle distinguishes **host-job programs** from **pure programs/libraries**, and supports two interchangeable surface spellings for pure files (**classic** and **opt-in `system`/`domain` dialect**). Neither grammar supports comments.

### 2.1 File Headers & Units (Integrated & Verified)
- **Pure entry:** starts with `program` (classic) or `system` (themed), optionally followed by `input Bytes` (entry-only) and then `strings`, in that order, before imports.
- **Pure library:** starts with `module <name>` (classic) or `domain <name>` (themed), optionally followed by `strings` before imports, with no root expression or initializer. Libraries cannot declare `input Bytes`.
- **Host job:** uses capability declarations (`Host.Read<Snapshot>`, `Host.Read<Text>`, `Host.Transform<Compare>`, `Host.Notify<Completion>`) and a `let` or `bind` binding scope.

### 2.2 Classic vs. System Dialect Token Mapping (Integrated & Verified)
Classic and themed library units link together transparently in the same module graph. Existing classic declaration spellings remain valid inside themed files.

| Classic | System Dialect | Scope / Notes |
| --- | --- | --- |
| `program` | `system` | Pure entry header |
| `module` | `domain` | Pure library header |
| `import` | `access` | Explicit function import (`<module>.<fn>`) |
| `fn` | `art` | Function declaration |
| `struct` | `form` | Nominal record declaration |
| `enum` | `element` | Nominal sum type declaration |
| `const` | `rune` | Private compile-time scalar constant |
| `let` (jobs only) | `bind` | Opts a host job into themed dialect |
| `impl` | `grant` | Binds a trait implementation (no host privileges) |
| `P(1)`, `Kind.Point()`, `Items()` | `generate P(1)`, `generate Kind.Point()`, `generate Items()` | Optional constructor prefix; `generate` is reserved in themed pure files |
| `f(1)`, `add(1,2)` | `invoke f(1)`, `invoke add(1,2)` | Contextual pure call prefix before an identifier followed by `(` or `<`; same checked call AST, no additional fuel. |
| `requires predicate` | `geis predicate` | Contextual ghost precondition after an ordinary function result type, before optional ensures; same formal proof scope. |

- Unchanged keywords across both dialects: `trait`, `return`, `if`, `else`, `match`, and built-in type names.
- Reserved / rejected in themed files: raw `authority` and `requires` are rejected in themed pure code; themed preconditions use `geis`, and `ensures` works in both dialects. `invoke` and `geis` do not become reserved identifiers. The two contextual aliases use the shared JS pure front end, not the independent low-level bootstrap or host-job grammars.

## 3. Type System & Integrated 1.0 RC Surface

| Feature | Status | Specification Summary |
| --- | --- | --- |
| `Int` (checked signed 32-bit), `Bool` | Verified (Darwin `arm64`) | Checked `add`, `sub`, `mul`, truncating `div`, `lt`, `eq`, `not`; full signed `Int32` extrema (`-2147483648..2147483647`). |
| Nominal `struct`/`form`, `enum`/`element` + exhaustive `match` + escaping enums | Verified (Darwin `arm64`) | Distinct nominal types; `runResult` detaches structs and collections by default, and detaches escaping enums with explicit opt-in via `runResult(..., { allowEnums: true })` or `runEnumResult(...)` (`runelle/result.js`). |
| `Bytes` (bounded byte input) | Verified (Darwin `arm64`) | Opt-in via `input Bytes`; max 256 bytes per run. |
| Immutable `String` + scalar interpolation | Verified (Darwin `arm64`) | Opt-in via `strings` header. Holes allow a single `Int`/`Bool` parameter, match binding, or local constant (`${x}`). Unnormalized Unicode scalars; raw C0/DEL, unpaired surrogates, and `> U+10FFFF` rejected. |
| Bounded typed collections & folds (`any`, `all`, `filter`, `map`, `fold`) | Verified (Darwin `arm64`) | Immutable collections, deterministic single-pass folds, short-circuit predicates. |
| Bounded generic identity/selection | Verified (Darwin `arm64`) | Single type parameter; explicit specialization; no inference or generic data types. |
| Binary predicate `trait` + explicit `impl`/`grant` | Verified (Darwin `arm64`) | Exactly one method `(Self, Self) -> Bool` per trait; static resolution at specialization; no dynamic dispatch. |
| Private compile-time scalar `const`/`rune` | Verified (Darwin `arm64`) | Int/Bool initializers only; acyclic dependency order; initializers consume zero runtime fuel, while each runtime constant use charges one fuel unit. |
| Standard library modules (`stdlib/`) | Verified (Darwin `arm64`) | Pure Runelle libraries (`ascii.runelle`, `bounds.runelle`, `math.runelle`, `json.runelle`) plus JS helpers. |
| Offline package manager (`pkg/`, `cli.js pkg`) | Integrated Tool | Local manifest, deterministic lockfile, content-hash verification, offline package check/run via `cli.js pkg`. |
| Typed IR & optimization passes (`ir/`, `compiler/opt/`) | Integrated JS Library | Standalone typed IR schema, verifier, and deterministic optimization passes (not yet wired as the production codegen backend for `compiler/pure.js` or `compiler/scalar.js`). |
| Expanded numeric types, ownership verifier, ABI layout/FFI contracts (`runelle/types/`, `runelle/memory/`, `runelle/abi/`) | Integrated JS Library | Standalone checked JS modules and verifiers (not yet wired into normal `runelle/pure.js` execution or direct native C calls). |
| Structured concurrency, app replay & CPU tensor runtimes (`runtime/`) | Integrated JS Library | Deterministic task scheduler (`runtime/concurrency/`), command-buffer/replay runtime (`runtime/app/`), and CPU tensor library (`runtime/tensor/`); no native window/audio backends. |
| Profiler & offline stdio LSP (`tools/profiler/`, `tools/lsp/`, `cli.js profile`, `cli.js lsp`) | Integrated Tool | Deterministic pure-program profiler and Content-Length JSON-RPC stdio LSP with multi-module workspace resolution. |
| Pre-link object validator & provenance ledger (`bootstrap/prelink-validate.js`, `bootstrap/provenance.js`, `cli.js prelink`, `cli.js provenance`) | Verified (Darwin `arm64`) | Static COFF x64 and Mach-O `arm64` object validation plus canonical `runelle.provenance.v1` ledger generation/verification, integrated into `bootstrap/darwin/arm64/repro-check.js`. |
| Darwin `arm64` 3-stage self-hosting (`bootstrap/darwin/arm64/`) | Verified (Darwin `arm64`) | Native Apple Silicon 3-stage fixed point (`stage2 === stage3` raw A64, `__TEXT,__text`, full Mach-O, and `LC_UUID`), linking only `/usr/lib/libSystem.B.dylib`. |

## 4. Effects, Capabilities & Contracts

### 4.1 Host Capabilities (Verified)
- Host-job operations require explicit capability grants and runtime host authorization:
  - `Host.Read<Snapshot>` -> `snapshot` (legacy snapshot grant alias still requires the Folio backend marker)
  - `Host.Read<Text>` -> `read`
  - `Host.Transform<Compare>` -> `compare`
  - `Host.Notify<Completion>` -> `cue`
- Parallel scope: exactly one `snapshot` and one `read` in either order; both reservations must fit before dispatch; first observed fault stops the scope; runner lease retained until both settle.
- **No ambient permissions:** Hosts must validate targets, enforce cancellation, and await drain before reusing a runner.

### 4.2 Module Linking & Visibility (Verified)
- Explicit linking only: resolver receives caller-supplied source strings. No search paths, URLs, environment lookups, network fetches, or implicit sibling imports.
- Private by default; only `export fn` (or `export art` in themed `domain` libraries) crosses unit boundaries. Only `Int` and `Bool` cross module function signatures in the current subset (`ExportType` rejects aggregates). No implicit re-exports.
- Unused supplied libraries and cyclic graphs fail statically (`UnusedModule`, `ModuleCycle`).

### 4.3 Formal Contracts (Verified Scalar Subset)
- Ghost preconditions `requires` (classic) or `geis` (themed), followed by `ensures` in either dialect, follow the return type on scalar functions (at least one clause selects a function; `result` is bound in `ensures` only). Geis uses the same requires AST and proof/replay evidence. These clauses are erased in execution and code generation: no runtime authorization, automatic guard or call-site check.
- **Judgment:** Every `requires` clause must be total (evaluate without fault) on every declared input tuple; at least one tuple must satisfy all `requires` guards (vacuous preconditions yield `unknown`); and only tuples satisfying all `requires` guards are required to have a fault-free body and fault-free `ensures` clauses that evaluate to `true`.
- **Scope boundary:** Proof covers annotated individual scalar functions only; no whole-program, caller, or compiled-binary proof claim is made. Loop invariants, call contracts, ownership/concurrency verification, and lowering-preservation proofs remain outside the 1.0 RC proof claim.

## 5. Canonical Resource Limits Baseline

All limits below are **logical** limits enforced by the interpreter/checker, not OS process isolation:

| Boundary | Limit | Diagnostic on Exceed | Source |
| --- | --- | --- | --- |
| Unit source size (checker/interpreter) | `8,192` UTF-16 code units | `Source` | `README.md`, `MODULES.md` |
| CLI file read cap (single source) | `32,768` bytes (non-binary) | `Source` | `cli.js` |
| Module graph | `16` libraries, `32,768` UTF-16 code units total | `ModuleLimit` | `MODULES.md` |
| Runtime fuel (pure / per contract clause & body) | `10,000` units | `Limit` | `MODULES.md`, `VERIFICATION.md`, `RESULTS.md` |
| Expanded expression height across calls | `64` | `Limit` | `MODULES.md`, `TRAITS.md` |
| Copied collection slots | `4,096` | `Storage` | `RESULTS.md` |
| Byte input (`input Bytes`) | `256` bytes | `InputLimit` | `cli.js`, `RESULTS.md` |
| Host-job elapsed time / UTF-8 / calls / compare tokens | `10 s` / `2 MiB` / `16` / `512` | *(host-job limit)* | `README.md` |
| Constants per unit / total initializer nodes | `32` decls / `256` nodes | `ConstantLimit` | `CONSTANTS.md` |
| Traits / impl bindings per unit | `8` traits / `16` impls | `TraitLimit` / `ImplementationLimit` | `TRAITS.md` |
| Generics / instantiations per unit | `16` templates / `16` instances | `GenericLimit` / `InstantiationLimit` | `GENERICS.md`, `TRAITS.md` |
| Detached `runResult` depth / visits / JSON size | `8` levels / `512` visits / `4,096` bytes | `ResultDepth` / `ResultTraversal` / `ResultSize` | `RESULTS.md` |
| Evidence replay file size | `262,144` bytes (256 KiB UTF-8 JSON) | *(replay parse/limit error)* | `VERIFICATION.md`, `cli.js` |

## 6. Features Explicitly Outside 1.0 RC Scope
- **Not yet shipped in 1.0 RC:** Source formatter, interactive debugger, native GUI/window/audio backends, direct native C FFI invocation from Runelle source, production typed-IR lowering into `compiler/pure.js`/`compiler/scalar.js`, and physical hardware verification of Linux `x64`, Windows `x64`, and Intel macOS `x86_64` (covered by CI workflows only).
- **Paused:** M14 (GPU/Aether hardware acceleration) remains paused and excluded from Runelle 1.0 RC.
