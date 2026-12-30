# Private module constants on direct Wasm

This separate development entry connects [#323's checked scalar linker](../module-runes/README.md)
at c187119061669a4826905eca9b43e874027f073e to the original
[typed Wasm emitter](../typed-wasm/README.md). Only exported scalar functions
cross unit boundaries. Each Int or Bool constant stays private to its unit.
The classic spelling is `const` in a module and the spell spelling is
`rune` in a domain. No resolver, source rewriting or new syntax.

Run from the checkout root with Node 24.

```sh
p=compiler/experimental/module-runes
node cli.js check-modules "$p/entry.runelle" "$p/pricing.runelle" "$p/rates.runelle"
node cli.js run-modules "$p/entry.runelle" "$p/rates.runelle" "$p/pricing.runelle"
node --test compiler/experimental/module-runes-wasm/proof.test.js
```

Expect OK, 47 and seven passing tests. On Linux x64, stock
`node cli.js native "$p/entry.runelle"` and
`node cli.js build "$p/entry.runelle" NEW_OUTPUT` still reject the entry
with UnsupportedModules. Use a fresh destination for that negative check.

For trusted in-process source strings, the build-only API returns
`{type, bytes}`. For example, run this from the root.

```sh
node - <<'JS'
const {compileModulesWithConstants} = require('./compiler/experimental/module-runes-wasm');
const {entry,libs} = require('./compiler/experimental/module-runes/cases')[0];
const {type,bytes} = compileModulesWithConstants(entry,libs,'wasm32-unknown-unknown');
console.log(type,bytes.length,WebAssembly.validate(bytes));
JS
```

Expected output is `Int 633 true`. Pass 1–16 explicitly supplied libraries.
The original scalar limits and the direct emitter's tighter limits both
apply, including eight functions counting the entry. No optimization,
aggregate data, contracts, host calls or changes to production routing.

## Evidence and scope

The fixed test compares interpreter outcomes, reversed library order and
exact Wasm bytes against hand-written single-unit controls compiled with
the same emitter. Before instantiation it checks validation, all function
signatures and indices, the execute and observe exports, absence of imports,
and the exact type/function/export/code section layout. No start or memory
section is accepted. Only the five fixed cases are executed.

| Case | Expected result or first fault | Expression visits |
| --- | --- | ---: |
| #323 pricing | 47 | 9 |
| #323 policy | true | 7 |
| #323 bump | Overflow | 5 |
| A.left then B.right | Division | 6 |
| B.right then A.left | Overflow | 6 |

Both new libraries use private names f and n. The outer add, two calls,
inner arithmetic and two operands spend six visits before the first
fault. The other operand is never evaluated. For each case the independent
fuel expectation is Limit with zero remaining below the visit count,
then the listed outcome with the unused budget. The proof checks all
10,001 budgets plus two invalid budgets and repeats execute on the same
instance. Runtime evidence covers Node V8 only. No Rust or browser required.
