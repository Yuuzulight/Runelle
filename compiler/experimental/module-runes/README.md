# Private scalar constants in closed native modules

This opt-in Linux x64 proof is based on standalone draft #294 at
4fb301f7854ebf3d5f6bf354700a9497cd1a757b. It combines the existing
[scalar module](../../../COMPILED_MODULES_EXPERIMENT.md) and
[constant](../../../CONSTANTS.md) checks for one explicit compiler path.
No source rewriting, new keywords or filesystem resolver.

## Reproduce

From the checkout root with Node, run the ordinary interpreter on the
three checked sources. Both library orders work. Omitting rates must
fail with MissingModule even when the file is adjacent.

```sh
p=compiler/experimental/module-runes
node cli.js check-modules "$p/entry.runelle" "$p/pricing.runelle" "$p/rates.runelle"
node cli.js run-modules "$p/entry.runelle" "$p/rates.runelle" "$p/pricing.runelle"
node --test "$p/profile.test.js" modules.test.js constants.test.js system.test.js compiler/scalar.test.js compiler/module-profile.test.js
```

Expect OK and 47. The [entry](entry.runelle) supplies seven units.
[Pricing](pricing.runelle) calls the explicitly imported scale function
from [rates](rates.runelle). Each module defines its own offset. Rates
multiplies by six and Pricing adds five. A forward Boolean reference
selects the safe branch of the latter initializer.

On a trusted Linux x64 checkout with GNU binutils and cc, run the
fixed-corpus native proof and the existing scalar regression suite.

```sh
node compiler/experimental/module-runes/proof.js --linux-x64
node compiler/experimental/linux-x64.test.js
```

The proof checks Int 47, Bool true and runtime Overflow. Each case has
a hand-substituted single-unit scalar control and a separate expected
value. The proof compares checked IR and ELF bytes, assembles the control
with the existing independent GNU assembly oracle and checks the object
layout. It verifies the linked execute symbol and bytes using readelf
and objdump before calling the fixed eight-byte result harness. Temporary
files are private and removed on exit. No caller-supplied source paths
or programs are accepted by this harness.

## Compatibility boundary

The stock interpreter already resolves exported scalar art/fn functions.
The existing closed compiler rejects local rune/const with
UnsupportedConstants. Stock Linux build and native take one source and
reject the entry with UnsupportedModules before Rust compiler discovery.
Those paths are unchanged. The new development API is
`compileModulesWithConstants(entryText, libraryTexts, 'linux-x64')`
in [linux-x64.js](../linux-x64.js). It returns a relocatable object and
root type. Only explicitly supplied source strings participate.

The new parser profile admits the existing constant declaration pass
inside otherwise closed scalar units. Unit-local bindings resolve to
checked literals before the unchanged linker remaps function identities.
A runtime use still costs one literal visit. Each unit retains its
32-declaration and 256-initializer-node bounds. The 16-library, 8192
units per source, 32768 total UTF-16 code units and 10000 runtime fuel
limits remain. Cycles, private or missing exports, duplicate names,
unused libraries, wrong types and invalid dead initializers fail before
object emission.

Only functions cross units. Constants stay private, and imported calls
remain forbidden inside constant initializers. A private form can be
used behind a scalar art in the interpreter. The scalar compiler still
rejects that form with UnsupportedData, and the interpreter rejects a
form in an export signature with ExportType. Contracted art using geis
remains outside this compiler profile. There are no changes to aggregate
ABI, repeat lowering, host grants, ordinary CLI or verification defaults.
Rust, Wasm and non-Linux execution are outside this proof.
