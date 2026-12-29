# Experimental enhance report (source checkout only)

This is an opt-in, report-only developer experiment, not a change to the
Runelle 1.0 language contract. From a complete checkout:

    node cli.js enhance sum.runelle --report
    node cli.js --format=json enhance sum.runelle --report

Bare `enhance FILE` retains its existing Usage failure. The minimal offline
macOS installation does not package this experimental tool and explicitly
reports `UnsupportedEnhance`. This experiment accepts no other flags except
the existing global `--format` option. It does not emit, execute or benchmark
a native/Wasm artifact, change a source file, perform host operations, or
enable a source keyword.

## Scope and evidence

The input is a single UTF-8 pure scalar program with a closed zero-argument
Int or Bool entry. Existing source limits and scalar subset restrictions
apply. Modules, byte input, aggregate types, constants, strings, generics,
traits and host jobs remain unsupported. The report uses the existing
`compiler/scalar.js` lowerer/verifier, `ir/schema.js` Scalar-to-Typed-IR
conversion, `ir/validator.js` closed-schema validation, and
`ir/optimizer.js` Typed IR optimizer and checked reference evaluator. There
is no raw IR upload or external invocation. Existing ghost contracts do not
become executable checks or receive a proof result through this tool.

The default Typed IR transform set has a fixed maximum of eight rounds.
Both versions are validated. The tool compares the original and transformed
closed entry at 10,000 fuel units, a fixed bounded set of smaller fuel
budgets, and near the original default outcome's fuel boundary. Every
checked value, first fault and remaining fuel must match, or the command
fails closed with `EnhanceMismatch`. It does not test every possible
budget or parameter, and is **not a formal equivalence proof**; no source
lowering or emitted executable proof is implied. A report about a matching
fault still exits successfully (the report operation, not program execution,
succeeded). Source validation failures retain the existing diagnostics.

Output is one deterministic JSON object on stdout, or the same object in
the existing `--format=json` result envelope. It includes the SHA-256 of
the input UTF-8 source, schema and preset, actual transformation counters,
sorted checked fuel budgets, matching default outcome, and explicit flags
`formalProof:false`, `emittedArtifact:false` and
`measuredPerformance:false`. Fewer IR instructions do not establish
lower latency. Ordinary run, proof, native and Wasm paths remain unchanged.
