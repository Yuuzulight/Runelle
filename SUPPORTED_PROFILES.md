# Supported Runelle profiles and targets

**Released baseline:** [Runelle v1.0.0](https://github.com/Yuuzulight/Runelle/releases/tag/v1.0.0),
[commit `fc568f752a98d31c1ed78c643219c28623324f89`](https://github.com/Yuuzulight/Runelle/tree/fc568f752a98d31c1ed78c643219c28623324f89), published 28 December 2026.
The annotated tag resolves to this commit. This document describes that source
and its recorded qualification, not the contents of an open draft PR.
The release exposes source archives and a `SHA256SUMS` asset; it does not
supply a universal prebuilt compiler executable. No root `LICENSE` file
exists in the pinned tree; this document does not change licensing policy.

Runelle has several separate execution profiles. A passing test for one is
not a guarantee that another accepts the same grammar, uses the same ABI,
or runs on the same target. Classic and spell-themed source spellings preserve
their documented meanings within each profile.

## Profile matrix

| Profile | Supported input and result | How to use | Qualification and boundary |
| --- | --- | --- | --- |
| Pure JS interpreter | Checked Int32 and Bool; opt-in bounded Bytes (256 bytes), immutable String, nominal records/enums, collections, restricted generic/trait selection, constants and explicit modules. Detached aggregates through `runResult` / `runEnumResult` with their separate caps. | `node cli.js check FILE`, `node cli.js run FILE [INPUT]`, `check-modules` / `run-modules`. | Node tests on all four release lanes; 8,192 source UTF-16 units and 10,000 expression units in ordinary pure evaluation. No native binary is generated. No ambient I/O or host callbacks. [Source](https://github.com/Yuuzulight/Runelle/blob/fc568f752a98d31c1ed78c643219c28623324f89/runelle/pure.js) |
| Host-job JS runner | Checked private-text workflows using explicit grants; scoped move/drop, bounded parallel snapshot/read and host cancellation/drain. Outputs the delivered result or fault. | `runelle/check.js`, `createRunner` in `runelle/index.js`; the CLI demonstration grants read only. | Node tests and synthetic-host fixtures. Host authorization and honest cancellation/resource reporting are required; a noncooperating host can retain the runner indefinitely. Logical limits are not OS sandboxing. [Source](https://github.com/Yuuzulight/Runelle/blob/fc568f752a98d31c1ed78c643219c28623324f89/runelle/index.js) |
| Verify / replay | Closed pure Int/Bool scalar subset, annotated scalar contracts; bounded proof search and checked replay. Not whole-language verification; reachable calls/repeat inside contract obligations are unsupported. A result may be proved, refuted or unknown. | `node cli.js verify FILE`, `node cli.js replay FILE EVIDENCE`. | All four release CI lanes run verification and replay. Ghost contracts do not enforce runtime preconditions. [Source](https://github.com/Yuuzulight/Runelle/blob/fc568f752a98d31c1ed78c643219c28623324f89/runelle/verify.js) and [guide](https://github.com/Yuuzulight/Runelle/blob/fc568f752a98d31c1ed78c643219c28623324f89/VERIFICATION.md) |
| Scalar Rust AOT / Wasm emitter | Closed pure Int32/Bool functions, lazy if and repeat, checked arithmetic and shared expression fuel. No modules, input Bytes, data declarations, collections, String, generics/traits or constants. Internal success/fault i64 envelope; not a full-language compiler. | JS `emitPure(source)` in `compiler/pure.js`; `node compiler/verify-pure.js` builds/runs Rust and import-free Wasm; add `--wasmtime` where installed. | Rust-hosted native and Wasm parity verified on all four CI lanes; Rust compiler and wasm32 target required. This is not the direct `native` CLI on Linux. [Source](https://github.com/Yuuzulight/Runelle/blob/fc568f752a98d31c1ed78c643219c28623324f89/compiler/pure.js) |
| macOS native CLI | Same closed scalar subset; Rust-backed Mach-O app, prints typed text output. | `node cli.js build FILE NEW_OUTPUT` persists a new executable; `node cli.js native FILE` builds/runs temporarily. | Source supports native Darwin arm64 and x64; release arm64 smoke runs and checksums passed. Intel job is advisory and passed its scoped tests. Requires local `rustc` (or an absolute `RUNELLE_RUSTC`) and native target/toolchain. Not the self-host bootstrap. [Source](https://github.com/Yuuzulight/Runelle/blob/fc568f752a98d31c1ed78c643219c28623324f89/tools/macos/app.js) |
| Windows direct scalar native CLI | Closed pure Int32/Bool scalar IR, checked direct x64 COFF generation, temporary PE; 8-byte little-endian internal result/fault envelope decoded by JS. | `node cli.js native FILE` on Windows x64 with MSVC linker + SDK. | Release CI executed `compiler/verify-native.js` successfully with explicit linker and SDK. Default discovery on main searches an older BuildTools location: supply `RUNELLE_LINK` and `RUNELLE_KERNEL32` for other Visual Studio layouts. No public persisted Windows `build` command on this revision. [Source](https://github.com/Yuuzulight/Runelle/blob/fc568f752a98d31c1ed78c643219c28623324f89/compiler/native.js) |
| Host-job Rust AOT / Wasm | Checked host-job subset, separate generated `no_std` Rust library and caller-supplied arena; Wasm bridge imports host operations. Not the scalar emitter. | `node compiler/aot.js compiler/compare.runelle` prints Rust; `node compiler/verify-aot.js --wasm` tests synthetic host parity with Rust/Wasm. | Release lanes pass synthetic-host parity; actual adapters must enforce grants/targets, cancellation, borrowing and drain. No bundled application integration or general external ABI. [Source](https://github.com/Yuuzulight/Runelle/blob/fc568f752a98d31c1ed78c643219c28623324f89/compiler/aot.js) |
| Windows x64 native bootstrap | Private compiler profile: `system/art` or `program/fn`, Int32, statement conditions/loops, capped parameters and immutable `bind` in system, limited nominal `form` arguments, raw stdin/stdout/cells/status. Optional `limit N` counts true while entries; depth guard is separate. | Trusted bootstrap scripts and native toolchain in `bootstrap/`; not `cli.js build/native`. | Historical staged compiler/packer raw, COFF and PE equivalence is recorded in the bootstrap guide. **Release Windows job skipped the optional bootstrap replay** because the BuildTools directory was absent; do not present it as a release CI pass. Default loops unlimited, external guards required. [Source/guide](https://github.com/Yuuzulight/Runelle/blob/fc568f752a98d31c1ed78c643219c28623324f89/bootstrap/README.md) |
| Darwin Intel bootstrap packaging | Pinned older private x64 compiler copy, Mach-O packaging and native fixture execution; private service-table ABI. | `node bootstrap/darwin/verify.js x86_64` on native Intel Mac. | 14 runtime cases passed in the advisory Intel release job. This is not the arm64 provenance ledger or the current Windows bootstrap toolchain. POSIX exposes low eight status bits. [Guide](https://github.com/Yuuzulight/Runelle/blob/fc568f752a98d31c1ed78c643219c28623324f89/bootstrap/darwin/README.md) |
| Darwin arm64 self-host bootstrap | Separate arm64 seed and native compiler, private raw byte I/O/status profile. Checked Int32, limited forms/bind and loop budgets. | Native arm64 Node + Xcode tools: `node bootstrap/darwin/arm64/verify.js`, `node bootstrap/darwin/arm64/repro-check.js`. | Native self-host stage2 = stage3 on release CI, raw A64, `__TEXT,__text`, full signed Mach-O and UUID equality under pinned toolchain; provenance scoped to this target. No Node/Rust runtime dependency in packaged bootstrap executable; initial seed/packaging tools still required. Not a full pure/host-job frontend or cross-toolchain reproducibility. [Guide](https://github.com/Yuuzulight/Runelle/blob/fc568f752a98d31c1ed78c643219c28623324f89/bootstrap/darwin/arm64/REPRODUCIBLE.md) |

The ordinary pure scalar emitter's rejection boundary is implemented by
[`parseScalar`](https://github.com/Yuuzulight/Runelle/blob/fc568f752a98d31c1ed78c643219c28623324f89/runelle/pure.js): `UnsupportedModules`,
`UnsupportedTraits`, `UnsupportedGenerics`, `UnsupportedStrings`,
`UnsupportedConstants`, `UnsupportedCollection`, `UnsupportedBytes` and
`UnsupportedData`. These features may be valid in the interpreter but not in
the closed scalar compiler. A bootstrap `form` argument is not a detached
aggregate result or proof of full nominal-layout interoperability.

## Platform qualification at the released commit

Source of record: [CI run 52369448350](https://github.com/Yuuzulight/Runelle/actions/runs/52369448350), **exact release commit**
`fc568f752a98d31c1ed78c643219c28623324f89`, completed 28 December 2026.
These are scoped results, not guarantees that every combination of OS,
architecture and language feature is supported.

| Host | Actual recorded qualification | Direct CLI |
| --- | --- | --- |
| Linux x64 | [Job 161981542610](https://github.com/Yuuzulight/Runelle/actions/runs/52369448350/job/161981542610): Node suite (Darwin-only test excluded), contracts/replay, pure Rust and host-job AOT/Wasm, Wasmtime execution, optional parity verifier passed. | `check/run/verify/replay` supported; **no direct Linux native emitter or build/native CLI** in this revision. Rust-produced ELF in a parity harness is not a direct Linux backend. |
| Windows x64 | [Job 161981542618](https://github.com/Yuuzulight/Runelle/actions/runs/52369448350/job/161981542618): Node suite, pure/Rust/AOT/Wasm parity, direct native MSVC CLI, Wasmtime and optional PowerShell scalar verifier passed. Log explicitly says `Skipping bootstrap/verify.ps1: MSVC BuildTools layout not present under ProgramFiles(x86)`. | `native FILE` for closed scalar only, explicit MSVC/SDK paths may be required. No direct persisted Windows build command. |
| macOS arm64 | [Job 161981542872](https://github.com/Yuuzulight/Runelle/actions/runs/52369448350/job/161981542872): scoped Node suite, macOS source-manifest checks, smoke, native Darwin bootstrap and arm64 self-host reproducibility, Rust/AOT/Wasm/Wasmtime parity passed. | Rust-backed scalar `build/native`; separate native bootstrap also qualified. |
| macOS x64 Intel | [Job 161981542270](https://github.com/Yuuzulight/Runelle/actions/runs/52369448350/job/161981542270): advisory job actually succeeded, scoped Node suite, Intel bootstrap verifier (14 runtime cases) and Rust/AOT/Wasm/Wasmtime parity passed. | Rust-backed macOS scalar CLI source supports x64; release smoke and arm64 provenance harness are not Intel-wide guarantees. |

The release CI definition is [`.github/workflows/ci.yml`](https://github.com/Yuuzulight/Runelle/blob/fc568f752a98d31c1ed78c643219c28623324f89/.github/workflows/ci.yml).
The older RC documents and some historical bootstrap guides preserve their
original evidence language; read their scoped claims together with the
release job results above.

## Working commands (from source checkout)

Node for interpreter and offline tools; native/Rust/Wasm requires a separately
installed appropriate toolchain. Use a trusted local program, especially the
native bootstrap profile.

```sh
node cli.js inspect examples/system/earliest.runelle
node cli.js invoke examples/system/earliest.runelle
node cli.js verify contract.runelle
node cli.js run-modules examples/system/main.runelle examples/system/math.runelle
```

On macOS arm64 or x64 only, with Rust available:

```sh
node cli.js build sum.runelle ./sum-app
./sum-app
node cli.js native sum.runelle
```

The destination must be new and its parent writable on a hard-link capable
filesystem. On Windows x64, `node cli.js native sum.runelle` links a temporary
PE; set the environment variables `RUNELLE_LINK` and
`RUNELLE_KERNEL32` to the actual x64 MSVC linker and SDK import-library paths
if the default BuildTools lookup does not find the installed edition.
There is no Windows `build FILE OUTPUT` equivalent on released main.

On any release qualification host with Rust, wasm32 target and Wasmtime
installed, the existing verification commands are explicit:

```sh
node compiler/verify-pure.js --wasmtime
node compiler/verify-aot.js --wasm
```

`generate` is a constructor prefix in themed pure code, not a CLI verb.
`inspect` / `invoke` are active CLI aliases for `check` / `run`.
`pkg`, `profile`, `provenance`, `prelink`, `lsp`, `build` and `native`
are active within their respective scopes. No `generate`, `enhance`, or
`release` CLI command is available on this released revision. There is no
single CLI target-selector for all native/Wasm outputs.

## Integrated libraries versus integrated compiler functionality

These are valuable tested components, but not claims of full implementation
in the production source-to-binary path:

- [`runelle/types/`](https://github.com/Yuuzulight/Runelle/tree/fc568f752a98d31c1ed78c643219c28623324f89/runelle/types) includes signed/unsigned-width
  and floating-point descriptors and BigInt-based arithmetic. Normal language
  scalar `Int` remains **signed 32-bit**, `Bool` distinct. The i64 result
  transport is not 64-bit language arithmetic; `Int64`, `UInt64` and
  floating-point JS library types are not integrated normal source types.
- [`runelle/abi/`](https://github.com/Yuuzulight/Runelle/tree/fc568f752a98d31c1ed78c643219c28623324f89/runelle/abi), [`runelle/memory/`](https://github.com/Yuuzulight/Runelle/tree/fc568f752a98d31c1ed78c643219c28623324f89/runelle/memory)
  implement standalone JS layout, marshaling, lifetime/ownership and contract
  tooling. The [ABI proposal](https://github.com/Yuuzulight/Runelle/blob/fc568f752a98d31c1ed78c643219c28623324f89/ABI_AND_INTEROP.md) describes additional
  native interop rules; it does not establish a general callable C FFI or
  full nominal aggregate code generation on every target.
- [`ir/`](https://github.com/Yuuzulight/Runelle/tree/fc568f752a98d31c1ed78c643219c28623324f89/ir) and [`compiler/opt/`](https://github.com/Yuuzulight/Runelle/tree/fc568f752a98d31c1ed78c643219c28623324f89/compiler/opt) validate,
  evaluate and optimize a closed typed scalar IR. Production
  `compiler/pure.js` and `compiler/scalar.js` remain separate paths; an
  independently tested optimizer is not an automatically optimized native
  pipeline. No `enhance` CLI in the release.
- [`wide/bridge.js`](https://github.com/Yuuzulight/Runelle/blob/fc568f752a98d31c1ed78c643219c28623324f89/wide/bridge.js) and `lexer/`, `parser/`,
  `lowering/` contain bounded frontend subsets. The wide path's 43-byte
  input limit and verified IR handoff are not a general native frontend.
  [`host-io/`](https://github.com/Yuuzulight/Runelle/blob/fc568f752a98d31c1ed78c643219c28623324f89/host-io/README.md) is a caller-controlled opt-in local
  file adapter, not ambient filesystem authority for pure programs.
- [`runtime/`](https://github.com/Yuuzulight/Runelle/tree/fc568f752a98d31c1ed78c643219c28623324f89/runtime) contains independently tested deterministic
  concurrency, application replay and CPU tensor libraries. They do not
  create a native Windows/macOS window/audio engine or GPU/Aether backend.

## Performance and post-1.0 work

Do not treat stable, isolated draft and user-hosted benchmark runs as one
product or one machine. Draft PRs and integration dependencies are listed in
[Integration staging](INTEGRATION_STAGING.md). The mutable-local,
register-cache, range-proof, themed alias, report-only optimizer,
application-feasibility and model-evaluation experiments are not released
functionality. Benchmark results require the same target, exact source,
compiler, flags, inputs, oracle and host; code-size/latency/working-set
findings do not imply universal superiority. No cross-host benchmark numbers
or competitive performance promises are made here.
