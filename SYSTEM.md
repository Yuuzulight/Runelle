# Optional system dialect

Choose the header per pure source file. Classic and themed libraries can
link together. Existing declaration spellings still work inside themed
files. In host jobs, using art or bind in keyword position opts in.

| Classic | Themed |
| --- | --- |
| program | system |
| module | domain |
| import | access |
| fn | art |
| struct | form |
| enum | element |
| const | rune |
| let (jobs only) | bind |
| impl | grant |
| P(1), Kind.Point(), Items() | generate P(1), generate Kind.Point(), generate Items() |
| f(1), add(1,2) | invoke f(1), invoke add(1,2) |
| requires predicate | geis predicate |

Keep trait, return, if, else, match and type names. Generate is an optional
constructor prefix and a reserved identifier in themed pure files.
Grant binds a trait implementation. It gives no host privileges.

Invoke is an optional contextual prefix for an ordinary pure function call
(including explicit generic specialization) or scalar built-in operation.
It is recognized in themed expressions only before a name followed by
`(` or `<`. It does not add an evaluation step or change checking,
argument order, fuel or faults. It is not a constructor, repeat,
collection method, byte primitive or host-job call prefix. The identifier
`invoke` itself is still legal: `invoke(1)` and `invoke invoke(1)` can
both call a function named invoke.

Geis is the themed spelling of requires at the contract-clause position
after an ordinary function's return type. It maps to the same ghost
precondition, followed by optional ensures clauses, and is erased by
execution and code generation. It does not check callers at runtime,
authorize host operations or turn a failed condition into a runtime fault.
Formal proof and replay remain limited to the existing scalar subset;
unsupported constructs retain their existing backend diagnostics.
The identifiers `geis` and `invoke` otherwise keep their ordinary meaning.
Themed files continue rejecting raw authority and requires tokens in code;
classic files keep requires. Neither alias changes host-job syntax.

String contents remain literal under the existing interpolation rules.
Neither grammar supports comments. Source limits count the original text.
Interpreter-only features retain their existing target restrictions.
The independent low-level bootstrap compilers are not extended by these
aliases.

## Experimental ward profile

The standalone interpreter-only `system wards` profile adds a checked runtime
expression `ward [BoolExpression] { ScalarExpression }`. This is not part of
stable 1.0 or a compiled/proof target. See [EXPERIMENTAL_WARDS.md](EXPERIMENTAL_WARDS.md)
for its opt-in, diagnostic, resource and compatibility rules.

## Experimental weave profile

The separately opted-in `system weaves` profile adds a constrained named
composition of already-declared ordinary unary scalar arts.
`weave combined(x:Int)->Int = first -> second;` lowers to the existing
nested checked call expression. See [EXPERIMENTAL_WEAVES.md](EXPERIMENTAL_WEAVES.md)
for exact stage, type, resource and target rules. No new runtime/IR effect
or ABI is introduced.

## Examples and CLI

From the repository root, expect OK, 42, 41 and the greeting respectively.

    node cli.js inspect examples/system/earliest.runelle
    node cli.js invoke examples/system/earliest.runelle
    node cli.js run-modules examples/system/main.runelle examples/system/math.runelle
    node cli.js invoke examples/system/greet.runelle

Inspect the Hero program, then run three standalone examples.

    node cli.js inspect examples/system/hero.runelle
    node cli.js invoke examples/system/hero.runelle
    node cli.js invoke examples/system/choose.runelle
    node cli.js invoke examples/system/strongest.runelle

Inspection prints `OK`. Each invocation prints `250` for a different reason.
Hero multiplies level 25 by 10. The generic chooser takes the second weapon
because its flag is true. Changing the flag to false selects attack 120.
The constrained selector uses the Weapon grant to compare attacks, choosing
250 even if the weapons are swapped. Equal attacks select the second weapon.
The Int grant lets the same selector compare integers directly.

Try a scalar spell with a static precondition (the call returns 4):

    node cli.js inspect examples/system/geis-invoke.runelle
    node cli.js invoke examples/system/geis-invoke.runelle
    node cli.js verify examples/system/geis-invoke.runelle

The last command checks the same scalar proof obligations as a classic
requires contract. It does not certify call-site preconditions or the
compiled binary.

The signed decimal example reads a file containing `-00042` without a
trailing newline. It should print `value=-42 width=3`.

    node cli.js run-modules examples/system/decimal.runelle --input examples/system/decimal.txt stdlib/signed.runelle stdlib/decimal.runelle stdlib/scalar.runelle stdlib/ascii.runelle stdlib/bounds.runelle

See [signed decimal helpers](stdlib/SIGNED.md) for input rules. The
standalone examples from PRs 46 and 47 retain their original sources.
The combined regression in `decimal.test.js` feeds a parsed level to
Hero power before formatting, including malformed input and overflow.

### Backend coverage

Run `node --permission --allow-fs-read=. example-backends.test.js` under
the serial guard. The four original programs run in the interpreter.
Direct x64 lowering, pure Rust emission for native and Wasm, proof and
replay reject Hero with `UnsupportedData`, choose with `UnsupportedGenerics`,
strongest with `UnsupportedTraits` and decimal with `UnsupportedModules`.
The separate job emitter rejects their headers with `Syntax`.

Nine scalar controls isolate level arithmetic, both selection branches,
attack comparison and checked accumulation of already decoded digits.
The lightweight check stops at IR validation and Rust source emission.
The existing verify-native and verify-pure harnesses also consume those
controls for later executable checks. They do not compile the original
examples. These fixtures are independent of the bootstrap cross-profile
manifest at `b22f1b9`, which compares a different compiler and exit protocol.
The two spell-alias controls in `examples/system/spell-scalar-cases.js`
run separately in the existing native and pure/Wasm verifiers. They do not
change the frozen 27-case scalar parity corpus.

Inspect aliases check and invoke aliases run, with the same arguments.
Use check-modules and run-modules for graphs. Verify and replay retain
their scalar scope. CLI generate and build are deferred because Rust
emission and Wasm compilation have distinct inputs and outputs with no
unified target selection. Enhance has no optimizer command. Release has
no packaging or publishing command. None of those four verbs is enabled.

After clearance, run node system.test.js, then the existing root test
files serially and check the examples above before compiler verification.

The themed statistics entry reuses both classic libraries. Expected sample
output is bytes=10 digits=4 digitSum=12.

    node cli.js run-modules examples/system/digits.runelle --input examples/statistics/sample.txt stdlib/ascii.runelle stdlib/bounds.runelle

The parity test compares exit status and both streams for empty, mixed, valid multibyte UTF-8,
raw binary, 256-byte and rejected 257-byte inputs against the original CLI
entry and independent expected results.
