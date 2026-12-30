# Local enum matches in checked scalar code

Isolated extension of 4e16b16fe17c3c83e4660552003ec29c306c5b0f. Use Node 24 from the repository root. Linux x64 replay requires cc and GNU binutils.

```sh
d=compiler/experimental/typed-slots
printf '%s\n' 'system element Maybe(None,Some:Int) return match(if true {Maybe.Some(5)} else {Maybe.None()}){Some(x)->add(x,x),None()->0}' > maybe.runelle
node "$d/source.js" linux-x64 --local-match < maybe.runelle > maybe.o
node "$d/../typed-wasm/source.js" wasm32-unknown-unknown --local-match --optimize < maybe.runelle > maybe.wasm
node "$d/local-match-check.js"
node "$d/linux-proof.js" --local-match
```

Both experimental compilers accept optional trailing --optimize. They emit an ELF object and an import-free Wasm module. The ordinary CLI and --local-forms retain their original profiles.

## Admission and lowering

SPEC_1_0.md describes nominal enum/element declarations and exhaustive match. README.md documents payload scope and evaluation. runelle/pure.js checks both sides of conditionals, nominal identity, exhaustiveness, unique arms, binding scope, arity and common result type. Its evaluator visits the subject once, then extends the environment only for the selected arm.

This profile admits one to four local enums with two to four variants each. Payloads are absent, Int or Bool. Each subject is a tree of if expressions whose constructor leaves cover each tag exactly once. This restriction preserves one checked copy of each arm and repeat site, including dead code. Direct constructor subjects, duplicate leaves, nested data payloads, mixed forms and enums, aggregate parameters and aggregate results are refused. Scalar nested matches, calls and repeat steps may capture payloads in their expressions. No escaping enum, new syntax, external ABI, module imports or host features.

local-form.js charges the match before its subject, then each visited if and constructor before its children. The chosen constructor computes its payload once even if unused. Its nominal tag selects the parser-ordered arm at lowering time. A payload binding aliases an immutable scalar definition in that branch. Each reference charges one visit. Binding and tag selection cost zero. No aggregate reaches the typed IR. The existing validator and allocated planner check the original schedule before optimization and the final module before encoding. Bounds include 8192 source bytes, eight functions including entry, 16 parameters, 64 instructions and 32 values per frame, four lowered branch levels, 16 static repeats and 10000 fuel.

## Evidence

The refusal gate expects 52 empty-output CLI failures including a seventeenth repeat in a dead arm. It checks 108 additional three-variant selections across constructor and arm permutations against the hosted source oracle and 2592 typed observations. These permutations are interpreter checks only.

The native and Wasm replay uses 16 fixed sources in both modes at 160 budgets per build. It checks hand-counted visits, padded hosted execution near completion, typed results, pinned CLI bytes, GNU assembly and linked function bytes, and actual Linux probe and Node V8 output including remaining fuel. Expect 5120 observations per backend. The hosted interpreter exposes only a fixed budget, so exact remaining fuel is predicted from source visits. No static executable, Windows, macOS, Rust or other Wasm engine qualification for this flag.
