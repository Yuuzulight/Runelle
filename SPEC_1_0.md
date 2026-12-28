# Runelle 1.0 Language Specification Baseline

- **Status:** Pre-1.0 specification draft (Area 10 of Issue #1, *"Runelle roadmap to 1.0"*). No 1.0 release exists yet.
- **Organization:** Mashiron Labs (`https://github.com/Yuuzulight/Runelle`)
- **Primary Baseline Sources:** Issue #1, Issue #7, `README.md`, `SYSTEM.md`, `MODULES.md`, `CONSTANTS.md`, `STRINGS.md`, `GENERICS.md`, `TRAITS.md`, `VERIFICATION.md`, `RESULTS.md`, and `cli.js` across open PR stacks (`private/system-dialect` @ `09ab49c2`, `Yuuzulight/bootstrap-nominal-loop` @ `f8228236`; `main` currently holds only `README.md` at `017ec2c8`).
- **Evidence Policy:** Every capability below is explicitly labeled **Implemented (open PR)**, **Planned / Unstarted**, or **Paused**. Unverified claims and unimplemented targets are never presented as shipped guarantees.

## 1. Design Principles & Scope
Runelle is a language for **bounded, typed workflows and local applications** built on deterministic evaluation, explicit host capabilities, finite resource budgets, and checkable contracts.
- **No implicit I/O or ambient authority:** Pure programs evaluate without filesystem, network, clock, or host callbacks. Host-job programs require explicit grants and host-side authorization.
- **Bounded execution:** Logical limits cap source size, runtime fuel, collection storage, string rendering, traversal depth, and module graph size.
- **Deterministic semantics:** Signed 32-bit checked integer arithmetic with truncating division, eager left-to-right argument evaluation (lazy `if` branches), and GC-free execution restricted to generated `no_std` job code (the JS interpreter, mocks, and host may allocate).
- **Paused areas:** GPU/accelerator execution (M14) and Aether remain paused until core CPU milestones stabilize.

## 2. Source Dialects & Grammar Baseline

Runelle distinguishes **host-job programs** from **pure programs/libraries**, and supports two interchangeable surface spellings for pure files (**classic** and **opt-in `system`/`domain` dialect**). Neither grammar supports comments.

### 2.1 File Headers & Units (Implemented — open PRs `#3`, `#6`, `#15`, `#37`)
- **Pure entry:** starts with `program` (classic) or `system` (themed), optionally followed by `input Bytes` (entry-only) and then `strings`, in that order, before imports.
- **Pure library:** starts with `module <name>` (classic) or `domain <name>` (themed), optionally followed by `strings` before imports, with no root expression or initializer. Libraries cannot declare `input Bytes`.
- **Host job:** uses capability declarations (`Host.Read<Snapshot>`, `Host.Read<Text>`, `Host.Transform<Compare>`, `Host.Notify<Completion>`) and a `let` or `bind` binding scope.

### 2.2 Classic vs. System Dialect Token Mapping (Implemented — open PR `#37`)
Classic and themed library units may link together in the same module graph. Existing classic declaration spellings remain valid inside themed files.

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

- Unchanged keywords across both dialects: `trait`, `return`, `if`, `else`, `match`, and built-in type names.
- Reserved / rejected in themed files: `authority` and `requires` are rejected in themed pure code; scalar contracts using `requires` must use classic syntax (`program` / `fn`), while themed functions with `ensures` alone work.

## 3. Type System Baseline

| Feature | Status | Specification Summary |
| --- | --- | --- |
| `Int` (checked signed 32-bit), `Bool` | Implemented (open PRs `#3`, `#6`, `#34`, `#36`) | Checked `add`, `sub`, `mul`, truncating `div`, `lt`, `eq`, `not`; signed `Int32` extrema supported in frontend/bootstrap (`#34`, `#36`). |
| Nominal `struct`/`form` and `enum`/`element` + exhaustive `match` | Implemented (open PR `#10`) | Distinct nominal types even with identical fields. |
| `Bytes` (bounded byte input) | Implemented (open PR `#11`) | Opt-in via `input Bytes`; max 256 bytes per run. |
| Immutable `String` + scalar interpolation | Implemented (open PR `#23`) | Opt-in via `strings` header. Holes allow a single `Int`/`Bool` parameter, match binding, or local constant (`${x}`). Unnormalized Unicode scalars; raw C0/DEL, unpaired surrogates, and `> U+10FFFF` rejected. |
| Bounded typed collections & folds (`any`, `all`, `filter`, `map`) | Implemented (open PRs `#13`, `#31`–`#33`) | Immutable collections, deterministic single-pass folds, short-circuit predicates. |
| Bounded generic identity/selection | Implemented (open PR `#27`) | Single type parameter; explicit specialization; no inference or generic data types. |
| Binary predicate `trait` + explicit `impl`/`grant` | Implemented (open PR `#29`) | Exactly one method `(Self, Self) -> Bool` per trait; static resolution at specialization; no dynamic dispatch. |
| Private compile-time scalar `const`/`rune` | Implemented (open PR `#18`) | Int/Bool initializers only; acyclic dependency order; initializers consume zero runtime fuel, while each runtime constant use charges one fuel unit (literal visit). |
| Fixed-width ints, floats, richer ADTs, multi-param generics, inference | Planned / Unstarted (Issue #1 M8) | Not part of current preview semantics. |
| Dynamic allocation, borrowing, ownership/lifetime checker | Planned / Unstarted (Issue #1 M9) | Current job preview has unary `Owned<PrivateText>` identity move only (`README.md`). |

## 4. Effects, Capabilities & Contracts

### 4.1 Host Capabilities (Implemented — open PRs `#3`, `#5`)
- Host-job operations require explicit capability grants and runtime host authorization:
  - `Host.Read<Snapshot>` -> `snapshot` (legacy snapshot grant alias still requires the Folio backend marker)
  - `Host.Read<Text>` -> `read`
  - `Host.Transform<Compare>` -> `compare`
  - `Host.Notify<Completion>` -> `cue`
- Parallel scope (Phase 2 preview, PR `#5`): exactly one `snapshot` and one `read` in either order; both reservations must fit before dispatch; first observed fault stops the scope; runner lease retained until both settle.
- **No ambient permissions:** Hosts must validate targets, enforce cancellation, and await drain before reusing a runner.

### 4.2 Module Linking & Visibility (Implemented — open PR `#15`)
- Explicit linking only: resolver receives caller-supplied source strings. No search paths, URLs, environment lookups, network fetches, or implicit sibling imports.
- Private by default; only `export fn` (or `export art` in themed `domain` libraries) crosses unit boundaries. Only `Int` and `Bool` cross module function signatures in the current subset (`ExportType` rejects aggregates). No implicit re-exports.
- Unused supplied libraries and cyclic graphs fail statically (`UnusedModule`, `ModuleCycle`).

### 4.3 Formal Contracts (Implemented scalar subset — open PR `#8`; Issue #7)
- Ghost clauses `requires` and `ensures` follow the return type on scalar functions (at least one clause selects a function; `result` is bound in `ensures` only; `requires` is classic-only because themed files reject `requires`, while `ensures` alone works in themed files too).
- **Judgment:** Every `requires` clause must be total (evaluate without fault) on every declared input tuple; at least one tuple must satisfy all `requires` guards (vacuous preconditions yield `unknown`); and only tuples satisfying all `requires` guards are required to have a fault-free body and fault-free `ensures` clauses that evaluate to `true`.
- **Scope boundary:** Proof covers annotated individual scalar functions only; no whole-program, caller, or compiled-binary proof claim exists yet. Loop invariants, call contracts, ownership/concurrency verification, and lowering-preservation proofs remain **Planned / Unstarted** (Issue #7).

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

## 6. Features Explicitly Outside 1.0 Baseline Today
- **Planned / Unstarted (Issue #1 M10–M13, M15–M18):** Concurrency (threads/async/channels), general C/Linux/macOS native ABI (beyond Windows x64 COFF on the bootstrap stack and the closed scalar previews on `Yuuzulight/mac-validation-c176c10` covering macOS `arm64`/`x64` `build`/`native` and Windows `x64` `native`), full stdlib (FS/network/math/serialization/compression), package manager & lockfile, GUI/graphics/audio/windowing, tensor/AI-native tooling, optimizing passes (inlining/CSE/DCE/vectorization), debugger/profiler/LSP/LTS policy.
- **Paused:** GPU/SIMD/CUDA execution (M14) and Aether.
