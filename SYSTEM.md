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

Keep trait, return, if, else, match and type names. Generate is an optional
constructor prefix and a reserved identifier in themed pure files.
Grant binds a trait implementation. It gives no host privileges.
Themed files reject authority and requires in code. Use classic syntax
for existing requires contracts. Permission enforcement is deferred.
String contents remain literal under the existing interpolation rules.
Neither grammar supports comments. Source limits count the original text.
Interpreter-only features retain their existing target restrictions.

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
