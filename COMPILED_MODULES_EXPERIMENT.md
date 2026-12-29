# Closed compiled scalar modules (experimental)

Development JavaScript API only; this is not a new portable source profile or
a change to the existing CLI, evaluator, verifier, or replay format. Give
the entry source and an explicit array of module source texts. Each text
has a checked module/domain header naming it. No names are interpreted as
filesystem paths, URLs or packages. No automatic source discovery.

```js
const { emitPureModules } = require('./compiler/pure');
const { lowerModules } = require('./compiler/scalar');
const modules = [
  'domain Arithmetic export art twice(n:Int)->Int { return mul(n,2) }'
];
const entry = 'system access Arithmetic.twice return invoke twice(21)';
const rust = emitPureModules(entry,modules);
const ir = lowerModules(entry,modules);
```

Supported: existing ordinary Int/Bool scalar functions, classic or themed
module headers and explicit import/access and export. A function can call
previously defined functions and explicitly imported public functions. Private
helpers within a module remain private. No general recursion, forward
references, implicit re-export, or cyclic dependencies. Inputs are explicit
source texts, max 16 library modules, 8192 source code units per text,
32768 total across entry and libraries. All supplied modules must be
resolved, and duplicate module names/imports are rejected. Existing parser
depth/height checks and strict IR validation/limits apply.

Calls preserve actual function identity across all modules. In dependency
postorder, then declaration order, each checked definition gets a fresh dense
numeric index; duplicate imports of one definition reuse that identity.
Private helpers, even unused valid helpers, are included. No source
identifiers, filenames, or raw source are interpolated into Rust or object
code. Each call or repeat continues to reference an earlier checked function,
and each expression has the original fuel charge. The same 10000-node
runtime fuel, checked arithmetic, argument evaluation order and lazy
conditional branch semantics apply. Constant initializer evaluation,
contracts, generic instantiation, wards, weaves, Strings, Bytes, collections,
nominal data, traits, implementations and host capabilities are deliberately
outside this profile, including private or dead declarations. No new opcode
or runtime interface.

The existing `parseScalar`, `parseScalarConstants`, `emitPure`,
`emitPureConstants`, `lower`, `native`, CLI, proof and replay paths
still reject imported modules with UnsupportedModules. The experimental
`parseScalarModules(source,sources)`, `lowerModules(source,sources)`,
`emitPureModules(source,sources)` and Windows x64
`nativeModules(source,sources,observe)` are separate explicit APIs.
The Rust output can be compiled by the existing Rust host and Wasm pipelines;
this is not a new native Linux or macOS backend. The experiment is source
checkout only, not exposed by the offline macOS CLI setup.

The separate module corpus checks byte-identical IR, Rust and COFF against
renamed inline scalar equivalents; actual Rust/Wasm builds and Windows
linked PE pairs use the existing target verification scripts. Source
array permutation does not change the emitted code when resolved dependency
order is unchanged. The existing scalar corpus and proof/replay qualification
remain separate. No performance or production-integration claim.
