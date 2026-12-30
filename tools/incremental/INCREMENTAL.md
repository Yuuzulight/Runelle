# Runelle Definition-Addressed Incremental Store & Affected-Test-Only Runner

`tools/incremental/` provides a pure-add, zero-dependency, definition-addressed content store (`.runelle/store/`) and sub-100ms incremental check & affected-test-only CLI for Runelle workspaces.

It supports both **Standard** and **Spell** syntax (`program`/`system`, `module`/`domain`, `fn`/`art`, `struct`/`form`, `enum`/`aspect`/`element`, `const`/`rune`, `let`/`bind`, `export`/`grant`, `import`/`access`, `requires`/`geis`, `invoke`, `generate`, `extern fn`/`extern art`) across Mode A (`job`), Mode B (pure modules/programs), and Stage-4 Runelle.

## Files

- `tools/incremental/store.js` — Unified lexer, per-definition normalizer, dependency extractor, Tarjan SCC fixed-point transitive hasher, precise invalidator (`computeAffected`), and atomic `.runelle/store/` persistence.
- `tools/incremental/checker.js` — Real per-definition checker and test executor:
  - Mode A (`job`): delegates to `runelle/check.js`.
  - Mode B (`program`/`system`/`module`/`domain`): builds minimal closed dependency slices and delegates to `runelle/pure.js` (`parse` and `run`).
  - Stage-4: full recursive-descent parser + static semantic checker (symbol resolution, arity checks, field/variant validation, `geis` clauses, constant validation, immutability and loop-control checks) + bounded interpreter with managed-heap `r4_*` intrinsics.
- `tools/incremental/runelle-fast.js` — CLI & programmatic API (`check`, `test`, `status`, `bench`).
- `tools/incremental/incremental.test.js` — 12-test verification suite covering all 20 real stdlib modules, Stage-4 & Mode B execution, zero-false-skip mutation matrix, Tarjan SCC determinism, concurrent atomic writes, 500-def sub-100ms benchmark, and repository guardrails.

## How Definition-Addressed Hashing Works

### 1. Canonical Per-Definition Normalization (`bodyHash`)

Each `.runelle` file is scanned once per raw file SHA-256 change. Unchanged files reuse their parsed definitions directly from `.runelle/store/index.json` without re-lexing.

For every top-level definition (`fn`/`art`, `struct`/`form`, `enum`/`aspect`/`element`, `const`/`rune`, `extern fn`/`extern art`, `collection`, `trait`, `impl`/`grant`, `weave`, `job`, and Mode B entry `return`):

1. All line comments (`// ...`), block comments (`/* ... */`), blank lines, indentation, line numbers, and byte offsets are stripped from the canonical token sequence.
2. String literal contents (including `${ident}` interpolations), visibility modifiers (`export`/`grant`), parameter lists, return types, `geis`/`requires`/`ensures` clauses, dialect/mode metadata, and every semantic token are preserved.
3. `bodyHash` is computed as SHA-256 over the normalized definition header + token stream.

**Consequence:** Comment-only and whitespace-only edits produce the exact same `bodyHash` and `transitiveHash` for every definition, invalidating **0 definitions** and **0 tests**.

### 2. Dependency Graph & Tarjan SCC Fixed-Point Hashing (`transitiveHash`)

Every definition's references (calls, higher-order callbacks such as `repeat`/collection callbacks, type annotations, struct/form constructors, enum/aspect variants, const/rune uses, `geis`/`requires`/`ensures` references, string interpolations, and trait `impl`/`grant` bindings) are resolved into a directed dependency graph. Unresolved symbols are retained as explicit `unresolved::<name>` sentinels so deleting a callee or fixing a missing symbol always flips `transitiveHash`.

1. **Tarjan's SCC algorithm** partitions the definition graph into strongly connected components in reverse topological order (callees before callers) with deterministic sorted traversal.
2. **Acyclic singletons:**
   ```
   transitiveHash(u) = SHA-256("tx:v1|" + bodyHash(u) + "|" + sorted(v => v + "=" + transitiveHash(v)))
   ```
3. **Cyclic SCCs (self-recursion and mutual recursion):**
   - Compute a canonical `sccDigest` over all sorted members of component `C`, including each member's `bodyHash`, sorted internal edges, and sorted external `(w, transitiveHash(w))` pairs (all external callees are already finalized by Tarjan's reverse topological order).
   - Seed round 0 per member from `(sccDigest, u, bodyHash(u))`, then compute each member's fixed-point `transitiveHash(u)` over `(sccDigest, bodyHash(u), all neighbor hashes)`.
   - Editing any single member (or any external callee of any member) in a mutually recursive group immediately changes `sccDigest`, invalidating **every** member of the SCC and **every** transitive caller and test.

### 3. Atomic Store Persistence (`.runelle/store/`)

The store persists two compact JSON files inside `<project>/.runelle/store/`:

- `index.json` — file SHA-256 content hashes, parsed imports, per-definition metadata, `bodyHash`, `transitiveHash`, dependency lists, and SCC records.
- `verdicts.json` — content-addressed check verdicts (`<defId>@<transitiveHash>`) and test verdicts (`<testId>@<transitiveHash>`).

Every write uses atomic temp-file creation (`.<name>.<pid>.<rand>.tmp`) followed by `rename()`, guaranteeing concurrent readers never observe torn JSON and leaving no temporary files behind.

### 4. Zero-False-Skip Guarantees

- Passing check verdicts (`ok: true`) are cached **only** after a definition passes real verification in a file with zero parse/lex errors.
- Failing checks and failing tests are never treated as cache hits; re-running without fixing always re-checks/re-runs and fails again.
- Explicit `import`/`access` directives across the workspace are validated on every check so even an unused broken import fails immediately.
- User-defined functions whose names overlap with Mode A limit labels (`max`) or soft Stage-4 builtins (`at`, `rem`) resolve to workspace definitions first before falling back to builtins, preventing missed edges (for example `bounds::inRange` -> `bounds::validIndex` -> `signed::at` -> `signed::decimalByte`).
- Any semantic edit to a function body, `const`/`rune` value, `struct`/`form` field, `enum`/`aspect`/`element` variant, `geis`/`requires`/`ensures` clause, `extern` signature, visibility modifier, or mutually recursive SCC invalidates the definition and every transitive caller and test.
- Reverting an edit restores a previously verified `transitiveHash`, yielding an instant content-addressed cache hit.

## CLI Usage

```sh
# Incremental check (defaults store to <dir>/.runelle/store)
node tools/incremental/runelle-fast.js check <dir-or-files...> [--store <dir>] [--json]

# Incremental check + affected-test-only execution
node tools/incremental/runelle-fast.js test <dir> [--store <dir>] [--json]

# Inspect store size, cached verdict counts, and dependency/SCC graph stats
node tools/incremental/runelle-fast.js status [dir] [--store <dir>] [--json]

# Reproducible 500-def synthetic + 20-module real stdlib benchmark
node tools/incremental/runelle-fast.js bench [--defs 500] [--json]
```

### Test Entry Discovery

`runelle-fast.js test` recognizes:
- Zero-parameter `fn`/`art` definitions named `test`, `test_*`, or `test[A-Z]*`.
- `main()` (zero-parameter) or top-level Mode B `return <expr>` inside test files (`tests/*.runelle`, `test_*.runelle`, `*_test.runelle`, `*.test.runelle`).

Pass/fail rules:
- `Bool` tests pass on `true` and fail on `false`.
- `Int` tests pass on `0` and fail on non-zero return values.
- Any `geis` trap, `abort`, bounds error, division by zero, overflow, or check diagnostic fails the test immediately.

## Measured Benchmark Results

Captured via `node tools/incremental/runelle-fast.js bench --defs 500 --json` (in-process incremental engine latency including disk discovery, SHA-256 hashing, parsing, dependency resolution, Tarjan SCC, real verification/execution, and atomic `.runelle/store/` persistence):

### Synthetic 500-Definition Multi-File Workspace (25 modules, Standard + Spell, 10 test suites)

| Scenario | Elapsed (ms) | Defs Checked | Defs Cached | Tests Run | Tests Skipped |
|---|---:|---:|---:|---:|---:|
| Cold full check | 105.66 | 500 | 0 | — | — |
| Warm no-op check | 7.81 | 0 | 500 | — | — |
| Comment + whitespace edit (`check`) | 24.53 | 0 | 500 | — | — |
| Comment + whitespace edit (`test`) | 7.59 | 0 | 500 | 0 | 10 |
| 1-line body edit in leaf (`mod_00::leaf_0`, `check`) | **25.24** | 4 | 496 | — | — |
| Cold full test run | 13.86 | 0 | 500 | 10 | 0 |
| 1-line edit in spell leaf (`mod_01::leaf_1`, `test`) | **28.03** | 4 | 496 | 1 | 9 |

### Real Runelle Standard Library (20 modules: all 9 `stdlib/*.runelle` + all 11 `stdlib/stage4/*.runelle`, 373 definitions)

| Scenario | Elapsed (ms) | Defs Checked | Defs Cached |
|---|---:|---:|---:|
| Cold full check (all 20 stdlib modules) | 127.72 | 373 | 0 |
| Comment-only edit (`bounds.runelle`) | 12.76 | 0 | 373 |
| 1-line edit in Mode B leaf (`bounds::inRange`) | **18.61** | 12 | 361 |
| 1-line edit in Stage-4 3-way SCC (`json_dom::jdom_i_parse_object`) | **23.04** | 4 | 369 |

*Honest timing note:* Numbers above report exact incremental engine `elapsedMs` inside the runtime process (matching the CLI's reported `elapsedMs` field). When invoked as a cold one-shot subprocess via `node tools/incremental/runelle-fast.js`, host process startup adds ~75–85 ms on top of engine `elapsedMs`.

## Verification

```sh
node --test tools/incremental/incremental.test.js
node tools/incremental/runelle-fast.js bench --defs 500
sha256sum --quiet -c tools/macos/SHA256SUMS
```
