# Immutable collections in the pure interpreter

Run `node cli.js check records.runelle` and `node cli.js run records.runelle`.
The [record example](records.runelle) builds two typed token records, checks
the second start offset and folds the contiguous widths to return 4.

Declare `collection Tokens(Token,8)` after defining Token and before functions.
Each collection is a distinct nominal type. Its element type must already exist.
The capacity is a decimal literal from 1 through 64. Collections can contain
scalars, records, enums, earlier collections and Bytes when enabled. They can
be parameters, return values, fields, enum payloads and fold accumulators.
The program root returns Int, Bool or String with strings enabled.

| Expression | Result |
| --- | --- |
| `Tokens()` | Empty collection |
| `xs.push(t)` | New collection containing the old elements followed by t |
| `xs.size()` | Current element count as Int |
| `xs.at(i)` | Element at zero-based Int index i |
| `xs.fold(seed,step)` | Final accumulator after visiting each element once |
| `xs.any(pred)` | Stop at the first true result, otherwise false (including empty) |
| `xs.all(pred)` | Stop at the first false result, otherwise true (including empty) |
| `xs.filter(pred)` | New collection of matching elements in insertion order |
| `xs.map(fnName)` | Transform every element into the same nominal collection type |
| `xs.map(Destination,fnName)` | Transform into a named collection of the same or larger capacity |

### Mapping

`node cli.js run examples/iterators/end-offsets.runelle` should print `true`.
The program maps two Span records to Int end offsets 3 and 6, then checks
their spacing with all. Use the explicit destination form to change the
element or nominal type. Destination names a declared collection in the
current module and has no runtime cost. The checker validates the destination
identifier before looking up its type. `String` with `program strings` and
`Bytes` with `program input Bytes` therefore give `Reserved`. An ordinary
undeclared name or a noncollection such as `Int` or a struct gives `Type`.
A smaller declared capacity gives Capacity during checking,
even on an empty receiver or in a dead branch.

The named function must be previously declared or explicitly imported.
It takes the source element and its zero-based Int index and returns the
destination element type. Signature mismatches give Type, missing callbacks
give Unknown and generic callbacks give GenericCallback. The method name
does not reserve identifiers elsewhere.

Map evaluates the receiver once before visiting every element in insertion
order. The original remains unchanged. Each callback runs once and its
result, including false or zero, costs one shared slot before appending.
The private builder stores references directly, with no intermediate
collection copies or deduplication. Empty inputs invoke no callbacks and
cost no output slots. The method costs one expression visit. All callbacks
share fuel, storage and string budgets with the caller. A callback fault
precedes the slot check for that element. A failed slot charge stops later
calls. No partial result escapes. The collection proof and compilation
restrictions below also apply to map.

### Filtering

`node cli.js run examples/iterators/visible-width.runelle` should print `5`.
The program drops a hidden token before folding the remaining widths.
Where a fold with repeated immutable pushes copies every growing prefix,
filter builds one private result and preserves the receiver's nominal type
and capacity. The receiver stays unchanged. A subsequent method sees dense
indices starting at zero.

Filter uses the same named predicate signature and visibility rules as
any and all. It evaluates the receiver once, then calls the predicate once
per element with its original index, including after a match. Each true
result immediately consumes one shared slot before appending the element
or reference, even for repeated references. Empty and fully rejected
results cost zero output slots. Retaining 64 elements costs 64 slots
beyond receiver construction and predicate work. Each visit charges the
predicate body against the shared fuel and text budgets. The method itself
costs one visit. A receiver fault, predicate fault or failed slot charge
stops evaluation immediately, without exposing a partial result.

### Short-circuit predicates

Use a previously declared or explicitly imported ordinary function of type
`(Element,Int)->Bool`. The second argument is the zero-based index. The
checker resolves the name in the declaring module even for empty receivers.
Missing names give Unknown, generic callbacks give GenericCallback and
incorrect signatures give Type. Private helpers stay local to each module.

The interpreter evaluates the entire receiver once before visiting elements
in insertion order. Receiver faults and faults in the visited prefix propagate.
Skipped calls cannot fault or spend fuel. Unlike fold, these methods need no
seed and can skip the tail. Neither creates an intermediate collection.

The method costs one expression visit plus the receiver and visited predicate
bodies. Each body shares the enclosing 10,000 fuel units, 4,096 copied slots
and 4,096 UTF-8 output bytes for string construction. The usual height limit
of 64 includes the callback body. At most 64 calls occur per traversal.

- `node cli.js run examples/iterators/empty-span.runelle` should print `true`
  because the second span has zero width.
- `node cli.js run examples/iterators/sequential.runelle` should print `false`
  because offset 3 occurs at index 2.

Run `node --permission --allow-fs-read=. iterators.test.js` under the serial
guards. Collection target restrictions below also apply to both methods.
The separate job compiler entry points reject pure program syntax with Syntax.

### Fold and storage

The step must be a previously declared function with signature
`(acc:A, item:Token, index:Int) -> A` for a Tokens collection and seed of type A.
Iteration visits the original collection in insertion order from index zero.
The seed is evaluated once, even for an empty collection. An empty fold returns
that seed. Appending creates a separate value and cannot change the iteration
source. Nested collections retain their identity as single elements.

## Costs and diagnostics

Each constructor and method consumes one expression unit before evaluating
its receiver and arguments left to right. Each fold step evaluates its body
on the same 10000-unit budget. There is no extra synthetic call charge.
An exhausted budget raises Limit. The first argument fault takes precedence
over a later bounds or capacity check. Untaken branches incur no charge.

A push into a collection of size n consumes n+1 slots from a shared budget
of 4096 per evaluation, before allocating the copy. Old slots are never
refunded. Building 64 and 63 elements from empty in the same evaluation
uses 2080 + 2016 slots. A further singleton raises Storage. A slot represents
one stored value or reference. This budget does not measure heap bytes.
Empty containers consume fuel but no slots. Inner values are shared and
are not deep-copied.

- Capacity rejects invalid declaration sizes and appending to a full value.
- Bounds rejects negative indices and indices at or above the current size.
- Type rejects mismatched elements, indices and step signatures. Unknown
  rejects missing step functions. UnknownMethod rejects unsupported methods.
- UnsupportedCollection rejects proof search, certificate replay and native
  or Wasm emission whenever a collection is declared, including unused types
  and programs with byte input. No aggregate proof or backend claim follows.

Run `node --permission --allow-fs-read=. collections.test.js` in the guarded
serial environment. Open work includes efficient persistent storage, explicit
memory accounting, generic collection APIs, iterator composition, compiled
layouts, bounds proofs and fold invariants.
