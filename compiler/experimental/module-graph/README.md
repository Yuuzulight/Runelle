# Closed scalar module graphs on Linux x64 and Wasm

See [the separate 16-function replay](MODULE16.md) for larger graphs.

This opt-in proof uses the private constant linker from #323 and the
[Wasm entry](../module-runes-wasm/index.js) from #327. It adds a Linux
ELF build API to the existing experimental [typed slot emitter](../typed-slots/source.js).
The function takes an entry string, an explicit nonempty array of library
strings and the target. It has no file lookup, execution or optimizer option.

## Replay

Use a trusted Linux x64 checkout with Node 24, GNU binutils and cc.
From the repository root run

```sh
node compiler/experimental/module-graph/proof.js --linux-x64
node --test compiler/experimental/module-runes/profile.test.js compiler/experimental/module-runes-wasm/proof.test.js compiler/module-profile.test.js compiler/experimental/typed-slots/*.test.js
```

The proof accepts no other arguments. It writes only generated sources
and test artifacts in a private temporary directory. It invokes the stock
run-modules CLI with explicit numbered paths for all 40 programs and
checks check-modules, native and build on the first. The latter two must
refuse with UnsupportedModules and leave no build artifact.

For a build-only example, inspect one generated set of actual sources
and compile it in memory.

```sh
node - <<'JS'
const {graph} = require('./compiler/experimental/module-graph/graphs');
const {entry,libs} = graph(1,1,0,'int');
console.log(entry,...libs);
const linux = require('./compiler/experimental/typed-slots/source');
const wasm = require('./compiler/experimental/module-runes-wasm');
const a = linux.compileModulesWithConstants(entry,libs,'linux-x64');
const b = wasm.compileModulesWithConstants(entry,libs,'wasm32-unknown-unknown');
console.log(a.type,a.object.length,b.type,b.bytes.length);
JS
```

## What varies

The entry imports Left.west and Right.east. Left imports Tax.rate while
Right imports tax.rate. These exports have identical spelling and local
function indices. Both paths ultimately call Seed.seed. The generator
inserts zero to two additional functions split across the shared chain
and the two private branches. Ten shapes cover five to seven libraries
and three to five dependency edges from entry to Seed. Each shape runs
an Int difference, a Bool comparison and two opposing first faults.

For shared, left and right extension counts S, L and R the base value is
6 + 2S. West divides base + 3L by two with truncation. East adds 5R + 1
to base. The example therefore returns -4 at a cost of 30. In fault mode
West divides by zero and East overflows. Reversing only the operand order
changes the first fault. A seed call takes four expression visits. Each
extension, rate and wrapper adds three. Including the root operation, a
success costs 21 + 3(2S + L + R). A first fault costs 11 + 3(S + D),
where D counts extensions on the first branch.

The check compares linked call indices with the expected dependency
edges, including a single shared definition. It compares IR, ELF and
Wasm bytes for the original supply order and all rotations of its reverse.
That gives 300 order checks across the corpus, a sample of permutations.
The compiler still follows import declaration order.

Before Linux execution the proof validates the ELF against independent
GNU assembly from typed IR and compares the linked function's exact bounds
and bytes. Before Wasm execution it checks signatures, exports, code bounds
and absence of imports or start sections. Each backend must match the
arithmetic and visit model for every budget from 0 through 10000, including
Limit with zero fuel left before a result or first fault is reachable.
Expect 400040 observations per backend.

## Boundaries

Only exported scalar functions cross units. The negative checks include
case-sensitive missing imports, duplicate local import names, cycles,
implicit re-export, private constants, type mismatches and unused units.
No nominal aggregate identity is exported. The interpreter rejects a Box
export with ExportType and both closed compilers reject the form itself
with UnsupportedData. The linker accepts up to 16 libraries. The typed
backends still allow only eight functions including entry. A ninth function
runs in the interpreter and is explicitly refused by both emitters.
No changes to stock CLI, grammar, host access or other platforms.
