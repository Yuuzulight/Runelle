# Detached interpreter results

Use the opt-in CommonJS API from runelle/pure.js.

```js
const { runResult } = require('./runelle/pure');
const source = require('node:fs').readFileSync('parser/parser.runelle','utf8')
  .replaceAll('\r\n','\n').trimEnd();
const last = 'return observe(tree(),0,0)';
if (!source.endsWith(last)) throw new Error('Unexpected parser entry');
const entry = source.slice(0,-last.length) + 'return tree()';
const tree = runResult(entry, Buffer.from('program return add(1,0)'), 'Parse');
if (tree.fault < 0) throw new Error(String(tree.fault));
console.log(tree.nodes);
```

The signature is `runResult(source, input, expectedType)`. Supply undefined
for a program without input. Otherwise supply the same non-shared Uint8Array
or Buffer view accepted by run, up to 256 bytes. The required type string
must match the statically declared struct or collection name. It is a nominal
check within the supplied source. Hosts expecting a particular field schema
must pin their program or validate that schema separately.

The parser returns a frozen null-prototype record with numeric phase, begin
and fault fields plus nodes, a frozen array of frozen null-prototype records
with numeric kind, start, stop, value, left and right fields. Read fault before
lowering. Preserve the parser's child IDs unchanged. No selector loop or
per-field interpreter call is needed. An entry ending in `return tree().nodes`
can request 'Nodes' directly but loses fault information.

The entire declared result schema is checked before evaluation. Structs and
collections may contain only Int, Bool and other supported structs and
collections. Integers become numbers and booleans become booleans. Bytes
and enums are forbidden even as the elements of an empty collection.
No input view, internal record storage, type map or interpreter array is
returned. Field names such as __proto__ are own properties of records with
no prototype. Shared values produce distinct frozen copies.

## Bounds and failures

- ResultType rejects scalar roots and missing or mismatched type names.
  UnsupportedResult rejects unsupported nested types or enum roots.
- ResultDepth caps declared depth at 8 levels including the root and scalar
  leaves. Schema heights are memoized across shared types.
- The root is evaluated once with the existing 10000 fuel and 4096 copied
  collection slot budgets. Existing faults propagate. Projection does not
  evaluate expressions or consume additional runtime fuel.
- ResultTraversal caps output at 512 value visits, counting the root, every
  container and scalar, and every repeated occurrence of a shared value.
- ResultSize caps compact JSON at 4096 bytes including keys and punctuation.
  Accounting is incremental using the ASCII identifier grammar and scalar
  encodings. This is a serialization bound, not a heap byte measurement.
  Failure returns no partial result.

Scalar parse, run, CLI, proof search, replay and the scalar emitter retain
ScalarRoot for aggregate roots. Job backends reject program syntax.
There is no aggregate ABI, proof claim or change to the parser source.
The focused fixtures in result.test.js compare detached fields with scalar
queries and check producer counts, limits and rejection paths.

## Opt-in escaping enum results

To detach enum roots or structs/collections containing enums without changing
the default `runResult` contract, pass `{ allowEnums: true }` as the fourth
argument to `runResult` or call `runEnumResult(source, input, expectedType)`.

- Unit variants detach as frozen null-prototype objects `{ tag: '<Variant>' }`.
- Payload variants detach as frozen null-prototype objects
  `{ tag: '<Variant>', value: <detachedPayload> }`.
- Schema validation checks every declared variant (including unselected arms)
  before evaluation; `Bytes` remains rejected with `UnsupportedResult`.
- Depth (8 levels, unit enums count as 1 level, payload enums count as
  `1 + height(payload)`), traversal (512 visits), and compact JSON byte size
  (4096 bytes) apply identically, with shared enum values copied independently.
- Corrupt or out-of-range runtime tags or payload arities fail closed with
  `InvalidEnumTag`.
