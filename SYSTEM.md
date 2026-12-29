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
Released themed pure files reject authority and requires in code. Use classic
syntax for requires contracts; host-job grants and host-side authorization are
separate from this dialect mapping. Post-1.0 spell draft PRs are not part of
this released grammar.

In this post-1.0 candidate, the table above includes invoke and geis.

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

### Cast an incantation and select a catalyst

    node cli.js inspect examples/system/incantation.runelle
    node cli.js invoke examples/system/incantation.runelle
    node cli.js invoke examples/system/choose.runelle
    node cli.js invoke examples/system/strongest.runelle

Inspection prints `OK`. Each invocation prints `250`. Try changing one
part of each spell to see how the result is formed.

- **Cast an incantation.** `generate Incantation(25, 100, 50)` sets the
  tier, mana and duration. The `cast` art reads `spell.tier` and multiplies
  it by ten. With tier `7`, the same art returns `70`.
- **Choose a catalyst.** Each `Catalyst` has potency and stability.
  `choose<Catalyst>` takes the second catalyst when its flag is `true`.
  Change the flag to `false` to select the first catalyst, with potency `120`.
- **Compare potency.** The `Stronger` grant for `Catalyst` compares potency.
  Swap the two catalysts and `strongest<Catalyst>` still picks potency `250`.
  When potencies tie, the second catalyst wins. Read `.stability` to see
  which one was selected. The same art compares integers using the `Int` grant.

The previous path `examples/system/hero.runelle` runs the same incantation
for existing CLI commands. PRs #46 and #47 preserve the original examples.

### A scalar spell with geis

Try a scalar spell with a static precondition (the call returns 4):

    node cli.js inspect examples/system/geis-invoke.runelle
    node cli.js invoke examples/system/geis-invoke.runelle
    node cli.js verify examples/system/geis-invoke.runelle

The last command checks the same scalar proof obligations as a classic
requires contract. It does not certify call-site preconditions or the
compiled binary.

### Signed decimal input

The signed decimal example reads a file containing `-00042` without a
trailing newline. It should print `value=-42 width=3`.

    node cli.js run-modules examples/system/decimal.runelle --input examples/system/decimal.txt stdlib/signed.runelle stdlib/decimal.runelle stdlib/scalar.runelle stdlib/ascii.runelle stdlib/bounds.runelle

See [signed decimal helpers](stdlib/SIGNED.md) for input rules. The
combined regression in `decimal.test.js` parses the tier, casts the
incantation and formats the result. It also checks malformed input and
overflow.

### Backend coverage

Run `node --permission --allow-fs-read=. example-backends.test.js` under
the serial guard. The four example programs run in the interpreter.
Direct x64 lowering, pure Rust emission for native and Wasm, proof and
replay reject incantation with `UnsupportedData`, choose with `UnsupportedGenerics`,
strongest with `UnsupportedTraits` and decimal with `UnsupportedModules`.
The separate job emitter rejects their headers with `Syntax`.

Nine scalar controls isolate tier arithmetic, both selection branches,
potency comparison and checked accumulation of already decoded digits.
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
their scalar scope. The released `build FILE NEW_OUTPUT` command is active
on macOS arm64/x64 only: it compiles the closed scalar subset via Rust into
a Mach-O executable. `native FILE` runs that macOS path or a separate direct
Windows x64 COFF/MSVC path. Linux has no direct `native` or `build` CLI in this
revision; the Rust/Wasm parity harnesses still run on Linux. These commands do
not compile the aggregate/generic/module examples above.

`generate` is a themed constructor prefix, not a CLI command. `generate`,
`enhance` and `release` remain disabled as CLI verbs in the release. No unified
native/Wasm target selector, release/publishing CLI or production Typed IR
optimizer is provided here. See [supported profiles](SUPPORTED_PROFILES.md).

After clearance, run node system.test.js, then the existing root test
files serially and check the examples above before compiler verification.

The themed statistics entry reuses both classic libraries. Expected sample
output is bytes=10 digits=4 digitSum=12.

    node cli.js run-modules examples/system/digits.runelle --input examples/statistics/sample.txt stdlib/ascii.runelle stdlib/bounds.runelle

The parity test compares exit status and both streams for empty, mixed, valid multibyte UTF-8,
raw binary, 256-byte and rejected 257-byte inputs against the original CLI
entry and independent expected results.
