# Runelle
A programming language for bounded, typed workflows and local applications. Developed by Mashiron Labs.

## Standalone preview

With Node 22.23.4, from this directory, no install or application required:

    node --permission --allow-fs-read=. foundation.test.js
    node cli.js check example.runelle
    node cli.js run example.runelle

Expect OK and Hello, Runelle! The demo grants only read against a fixed string.
For embedding see runelle/index.d.ts. Bind trusted callbacks and explicitly
authorize each operation. Host.Read<Snapshot>, Host.Read<Text>,
Host.Transform<Compare> and Host.Notify<Completion> grant snapshot, read,
compare and cue respectively. Legacy grant names remain syntax aliases;
the legacy snapshot still requires the Folio backend marker. Hosts must
validate targets and consent themselves. There are no bundled integrations.

Source is capped at 8192 UTF-16 units. The interpreter caps elapsed time
at 10 seconds, live UTF-8 reservations at 2 MiB, calls at 16 and comparison
tokens at 512. These are logical limits, not process isolation. Hosts must
honor cancellation and report usage honestly. Await drained after cancellation
before reuse. A stuck host can hold the runner indefinitely.

## Provenance and compiler boundary

Adapted from Yuuzulight's Runelle sources in Mana revision
dff0a1458a3fa89458016d2f6925e26d66f49031, specifically
node-bot/runelle/{check.js,index.js,index.d.ts}. Those files carried no
license or copyright headers. No license decision is made here.
Tests and demonstration are standalone. Only local modules and Node
built-ins are required.

Phase 2 should import check(source) and Fault from runelle/check.js.
The checked steps, result, required operations and budget fields retain
their original meanings. The additional legacyPage flag identifies the
backend check. Compare against createRunner from runelle/index.js.
Keep backends separate under compiler/. No stable ABI or parity claim yet.

## Roadmap

See [issue 1](https://github.com/Yuuzulight/Runelle/issues/1).
Targets are provisional. Phase 1 has local evidence only.
- Phase 1 (0.1) Extract the typed interpreter, grants, budgets and cleanup. Run examples without Mana.
- Phase 2 (0.2) Verify deterministic code generation, GC-free native execution, structured concurrency and WebAssembly against interpreter results.
- Phase 3 (0.3) Add functions, modules, collections, generics and bounded control flow.
- Phase 4 (0.4) Build CLI, formatter, language server, tests and package tooling.
- Phase 5 (0.5) Specify native ABI, ownership, interoperability and portability.
- Phase 6 (0.6) Research tensors and GPU scheduling under measured memory budgets. Aether remains paused.
- Phase 7 (0.7) Validate opt-in integrations across the five Mana engines.
- Phase 8 (0.8) Support machine-readable diagnostics, isolated generated programs and reproducible evaluations.
- Phase 9 (0.9) Bootstrap the compiler and establish reproducible builds.

1.0 requires a stable specification and compatibility policy. No release yet.

### Phase 3 experiment

Prefix a job with this typed identity function:

    fn pass(x: Owned<PrivateText>) -> Owned<PrivateText> { return move x }

Inside the job use `let next = pass(move greeting)` and return
`Ok(move next)`. The old binding becomes unusable. The checker retains
the original slot and operation type, so there is no new opcode, allocation
of text, call charge or runtime recursion. Only unary identity bodies are
accepted. Captures, effects, composition inside bodies and other types are
unsupported. All other phase 3 work remains open.

## Phase 2 preview

The standalone checker now accepts a parallel block containing exactly
one snapshot and one read in either order. Both reservations must fit
before dispatch. A plain invalid result prevents the next dispatch.
A promise counts as pending even when already fulfilled. The first
observed fault stops the scope. Outstanding reads retain their reservations
and the runner lease until both settle. Typed moves outside the block
still lower to existing slots.

With installed Node 22.23.4, rustc 1.99.0, the native MSVC toolchain and
wasm32-unknown-unknown, run from the root on Windows:

    powershell -NoProfile -File compiler/verify.ps1
    node cli.js check compiler/parallel.runelle
    node compiler/aot.js compiler/compare.runelle

The last command prints Rust. The CLI demo host only grants read. The
verifier supplies synthetic hosts, uses temporary build directories and
runs stages serially with strict rejection handling, one codegen unit and
offline toolchain settings. Each stage requires at least 4 GiB free RAM
and at most 80 percent sampled CPU load. No dependencies are installed.

Local evidence covers 18 Node tests and 60 three-way comparisons of
operation order and fault code or delivered text. The four programs are
serial (14), paired (23), reversed paired (9) and serial with reuse after
compaction (14). Each rebuild compares Rust library and Wasm bytes twice
on the same toolchain. This does not establish cross-toolchain or native
executable reproducibility. The examples exercise typed moves before
drop and return. The verifier checks arena cleanup and fixed 5 MiB Wasm
memory. The generated no_std job forbids unsafe code and uses a caller
arena and 16 fixed slots. The mock, JS runtime and host may allocate.
The separate Wasm bridge uses unsafe foreign calls in the runelle namespace.
Hosts must enforce target consent and legacy snapshot attestation when
requested, respect borrowed buffers, avoid reentry and acknowledge stops.

Parity assumes matching readiness and authority observations. Rust polls
synchronously through drain. JavaScript can deliver a fault before drain.
A pending host that never cooperates can block native or Wasm execution.
The invalid-result fixtures use wrong JS types versus malformed UTF-8.
Oversized static jobs can fail during emission instead of execution.
Real adapters, arbitrary schedules, trap recovery and stable ABI guarantees
remain unverified.

Ported from Yuuzulight's committed Runelle files at
6c75eb82144767e7efac40b88473a0d01ee718df under node-bot/runelle and
node-bot/test/runelle-lifecycle.test.js. The imported files carried no
license or copyright headers. No application adapters or history included.
