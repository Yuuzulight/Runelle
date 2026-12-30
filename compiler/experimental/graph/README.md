# Explicit scalar module graphs for Linux x64

Opt-in experiment above [the session refusal gate](../rebuild/MODULES.md)
at 2204484f7725292010aaf696c29b63121dfb2574. The old scalar compiler and
rebuild session still refuse module inputs. No CLI, linker, shared IR,
cache, compiler defaults or application changes.

## API and scope

From the repository root, compile the checked example in memory.

```js
const fs = require('node:fs');
const {compileModules} = require('./compiler/experimental/linux-x64');
const read = name => fs.readFileSync('examples/modules/'+name+'.runelle','utf8');
const {object,type} = compileModules(read('main'),[read('scoring'),read('arithmetic')],'linux-x64');
```

The entry and all libraries are source strings. The API never resolves
names to files. Both new functions require exactly three arguments.

* compileModules emits a closed execute(void) object for an Int or Bool
  entry. compilePairModules uses the same graph mapping and the existing
  private pairi32 signature witness, a root call with two Int zero
  literals to an (Int,Int) → Int function. Its dynamic argument
  replacement and result/fault encoding are unchanged.
* Use a plain same-realm array of 1..16 own data slots. Extra arguments,
  extra keys, proxies and getters are rejected. The only target is
  linux-x64. The existing 8192 UTF-16 code units per source and 32768
  total limits apply. This is a closed graph with no runtime input
  capability, host service, arbitrary IR or machine-byte input.
* The subset admits classic program/module/import/fn and themed
  system/domain/access/art syntax, private helpers, exported functions,
  signed checked arithmetic, Boolean operators, lazy conditionals and
  repeat callbacks. The conservative [token exclusions](lower.js)
  apply even to unused declarations and identifier spellings.
  Contracts, constants, strings, Bytes, aggregate data, generics and
  traits are outside this profile. The profile can reject otherwise
  valid programs. It does not promise the interpreter's diagnostic
  precedence on a graph containing multiple unsupported features.

## Mapping and proof boundary

The checked [linker](../../../runelle/modules.js) validates explicit
dependencies and visibility. Its resolved function objects are shared
by reference, while indices and names are local to a unit. For example
the imported score and a local wrapper can both have index 1.

Start from the linked entry's expression. Walk each child in source
order, including both lazy arms, and visit the resolved function object
for every call or repeat. Emit the function body before assigning its
ID. Each referenced callee therefore has a smaller ID than its caller.
A per-build identity map reuses one declaration across a diamond and
distinguishes same-named helpers in sibling modules. Reachable private
helpers are included. The full graph is checked before unreachable
bodies are omitted. No evaluations are memoized. Calls, callback
invocations, faults, operand order and branch selection stay in the
same expression tree. IDs depend on the entry traversal, independently
of the explicit library array order for valid inputs.

The existing scalar verifier checks backward references, signatures,
callback types, result types, depth, height and node budget. The private
encoder checks again. The new paths use the baseline execute and pair
emitters with their original 10000 fuel semantics. Only the private
object packaging function is factored out of the existing build path.
There is no export accepting raw IR for object generation.

## Verification

On a trusted Linux x64 checkout, from repository root,

    node cli.js check-modules examples/modules/main.runelle examples/modules/scoring.runelle examples/modules/arithmetic.runelle
    node cli.js run-modules examples/modules/main.runelle examples/modules/scoring.runelle examples/modules/arithmetic.runelle
    node compiler/experimental/graph/qualify.js
    node compiler/experimental/linux-x64.test.js
    node compiler/experimental/pair.test.js
    node compiler/experimental/rebuild/module-gate.js
    node compiler/experimental/rebuild/test.js
    node compiler/experimental/rebuild/isolation.js

Linux 6.18.64 x86-64, Node 24.22.3, GCC 14.2.0, GNU binutils 2.44.
The existing CLI interpreter returned 41. The direct module API returned
objects for the same example and direct/transitive revisions whose
native values were 41, 42 and 24. The CLI does not invoke this backend.

* 82 refusal checks plus a separate combined-size boundary. A 16-library
  chain at 32768 units matched the shorter representation byte for byte.
  The next code unit was rejected. No execution of this generated chain.
* Twelve fixed objects match [hand-flattened single-unit sources](cases.js)
  in typed trees and exact ELF bytes for every library permutation.
  The concatenated object SHA-256 is
  8110796e2daff0e1791d70a66e384849958db1440814cef340adb5238a919759.
* GNU assembly from the separate flat trees, ELF validation, deliberate
  corruption checks and linked symbol byte checks precede native calls.
  Repeated links on this toolchain matched exactly. Six closed executions
  and 163 dynamic pairs matched explicit oracles and both interpreter
  forms. Pair probes check dirty upper halves, stack and nonvolatile
  registers. Cases include a diamond, independent private names, lazy
  failure suppression, competing arithmetic faults, imported callbacks,
  and success at 10000 visits versus Limit at 10001.
* The prior 61 closed executions and 26 pair object checks still pass,
  as do the session refusal, parity, rollback and pressure gates.
  Other hosts may cross-check the fixed trees and objects only. No
  cross-platform native or cross-toolchain link reproducibility claim.

## Future cache gate only

Keep #243 separate. Before a future lookup, validate the complete bounded
request, including unused, duplicate and private declarations. Under a
fixed compiler lifetime, distinguish target, ABI, profile, feature flags,
checked semantics and toolchain identity. Compare the exact ordered
entry and library source vector, preserving unit boundaries. A content
digest alone is insufficient evidence of equality. Change any direct
or transitive source, any setting or compiler identity and rebuild the
whole graph. A rejected graph must never publish entries. Require
independent standalone parity and changed-dependency and rollback tests
before any reuse. This draft implements no dependency cache or speedup.
