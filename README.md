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
