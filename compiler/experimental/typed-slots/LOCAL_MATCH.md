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

The refusal gate expects 130 empty-output CLI failures including a seventeenth repeat in a dead arm. It checks 108 additional three-variant selections across constructor and arm permutations against the hosted source oracle and 2592 typed observations. These permutations are interpreter checks only.

The native and Wasm replay uses 16 fixed sources in both modes at 160 budgets per build. It checks hand-counted visits, padded hosted execution near completion, typed results, pinned CLI bytes, GNU assembly and linked function bytes, and actual Linux probe and Node V8 output including remaining fuel. Expect 5120 observations per backend. The hosted interpreter exposes only a fixed budget, so exact remaining fuel is predicted from source visits. No Apple Silicon, Rust or other Wasm engine qualification for this flag.

## Linux static image and Win64 replay

Extension of b5a6a4f7647110bc889c58a810d3d4bed7f294ec. Use the same example, d and repository root as above.

```sh
node "$d/image.js" linux-x64 --local-match < maybe.runelle > maybe.elf
node "$d/win64-source.js" windows-x64 --local-match --optimize < maybe.runelle > maybe.obj
node "$d/image-proof.js" --local-match
node "$d/win64-proof.js" --local-match
node "$d/win64-abi.js" --local-match --check-only
```

Both source commands accept an optional trailing --optimize. They retain the allocated scalar layout. Linux links the fixed driver only after checking the supplied source and independently assembled GNU bytes. The replay uses frozen source and object hashes, an independent ELF image builder and local-match-images.json. It executes only verified fixed images. Expect 32 reproducible images and 64 full-budget observations. Variable budgets are tested by the object replay above.

The Linux-hosted PE replay requires GNU ld with i386pep support. It checks independent assembly, deterministic links, section bytes, unwind tables and 5120 modeled observations. The ABI gate checks CLI objects against win64-match-pins.json and verifies each trace against both the typed evaluator and the hand-counted source schedule. For native execution from a Visual Studio 2022 x64 developer prompt on Windows with Node 24, run

```cmd
node compiler/experimental/typed-slots/win64-abi.js --local-match
```

The fixed harness verifies linked code and unwind metadata and requires identical repeated MSVC links before execution. Require 5120 calls with nonvolatile register and stack checks plus 294 controlled virtual unwinds across 42 frames. No asynchronous exception guarantee. No aggregate values cross the ABI.

## Intel macOS

Use the same example and d variable. The CLI emits a single-section x86_64 Mach-O object. Append --optimize for the folded build.

```sh
node "$d/darwin-source.js" darwin-x64 --local-match < maybe.runelle > maybe-mac.o
node "$d/mac-wide-proof.js" darwin-x64 --local-match --check-only
```

Offline replay requires all 32 CLI objects, the ordered GNU instruction digest from linux-proof.js --local-match, hand-counted source visits and the frozen Win64 traces. Digest inputs are newline-joined lowercase SHA-256 hex strings without a final newline, in raw then optimized order per fixture.

On Intel macOS with Xcode tools, omit --check-only to require genuine Intel hardware, two identical signed links per build, linked function and guard bytes, stack and nonvolatile register preservation, and 5120 observations. The hosted result must be checked separately for the revision under review. No Darwin unwind qualification. See [compatibility manifest](TYPED_COMPATIBILITY.md).
