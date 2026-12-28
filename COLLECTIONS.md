# Immutable collections in the pure interpreter

Run `node cli.js check records.runelle` and `node cli.js run records.runelle`.
The [record example](records.runelle) builds two typed token records, checks
the second start offset and folds the contiguous widths to return 4.

Declare `collection Tokens(Token,8)` after defining Token and before functions.
Each collection is a distinct nominal type. Its element type must already exist.
The capacity is a decimal literal from 1 through 64. Collections can contain
scalars, records, enums, earlier collections and Bytes when enabled. They can
be parameters, return values, fields, enum payloads and fold accumulators.
The program root still returns Int or Bool.

| Expression | Result |
| --- | --- |
| `Tokens()` | Empty collection |
| `xs.push(t)` | New collection containing the old elements followed by t |
| `xs.size()` | Current element count as Int |
| `xs.at(i)` | Element at zero-based Int index i |
| `xs.fold(seed,step)` | Final accumulator after visiting each element once |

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
