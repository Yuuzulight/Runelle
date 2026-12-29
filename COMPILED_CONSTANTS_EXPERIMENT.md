# Experimental compiled scalar constants (API-only)

This draft profile is based on the existing scalar constant semantics in
[CONSTANTS.md](CONSTANTS.md). It is not a new grammar, proof feature, shipped
CLI option, bootstrap profile, or extension to native C interop.

For trusted standalone scalar source, explicitly choose the experimental
compiler entry point:

```js
const { parseScalarConstants } = require('./runelle/pure');
const { emitPureConstants } = require('./compiler/pure');
const { lowerConstants, verify } = require('./compiler/scalar');
const { object } = require('./compiler/x64');
const source = 'system rune spark:Int=mul(6,7); return spark';
const program = parseScalarConstants(source); // checked AST
const rust = emitPureConstants(source);       // scalar Rust source
const ir = lowerConstants(source);            // scalar IR
verify(ir);
const coff = object(ir);                      // Windows x64 scalar COFF
```

On Windows x64 with the existing MSVC link toolchain, the separate
`nativeConstants(source, observe?)` export in `compiler/native.js` executes
through the existing native scalar path. The normal native wrapper and
all existing CLI commands retain their original profile and checks.

## Exact semantics

The existing parser checks all constant declarations, even unused ones,
before code generation. It schedules acyclic dependencies in order,
rejects cycles including unselected branches, checks both branch types,
and evaluates only the selected branch of an initializer. Declarations
are limited to 32 and initializers collectively to 256 expression nodes.
The checked parser supplies the already evaluated typed literal at each
runtime reference. No repeated initializer code is emitted; no general
constant folding, optimization, extra opcode, implicit effect, or new
arithmetic behavior is added. Each runtime use costs the same fuel as
one inline scalar literal. Unused declarations still must validate
and evaluate successfully; compile-time failures preserve their original
diagnostic and line and occur before artifact emission/linking.

The experimental APIs admit only the previously supported scalar profile
plus constants in standalone classic `program const` or themed
`system rune` files. Existing module, strings, Bytes, collections,
data, generic/trait and ward restrictions remain; the separate weave
profile's own constraints also remain. Default `parseScalar`,
`emitPure`, `lower`, `native`, proof/replay and CLI entry points still
reject valid constant declarations with `UnsupportedConstants`; passing
additional arguments to those APIs does not opt into this profile.
The job emitter and independent native bootstrap are unchanged.

## Evidence

`node --test compiled-constants.test.js` compares explicit inline
counterparts: checked function/root AST, scalar IR, Rust source and exact
COFF object bytes; compile-time faults, dependency cycles, no extra
feature admission, runtime first fault and fuel profiling. Existing
constants tests and frozen scalar parity corpus remain unchanged.

The separate controls in `compiler/verify-pure.js` compile and execute
three source/control pairs through the existing Rust and import-free
Wasm paths (Wasm byte identity); Windows `compiler/verify-native.js` (or
`verify-pure.js --native`) additionally compares
the actual linked PE and COFF bytes and results/errors using the existing
observer. Host Rust executables are compared for behavior, not binary
identity across linkers. Wasmtime is exercised when the normal verifier
is invoked with `--wasmtime`. These are narrowly scoped fixture results,
not proof rules, replacement application migration, physical hardware
qualification, or new performance results.
