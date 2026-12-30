# NestedMap1 immutable collection elements

Private Linux x64 profile extending draft #226 from
c498e759271b79a2ee36e95e73f94705422e1a84. Nested1 already handled
individual nested records. This profile stores, passes, maps and retrieves
them in bounded collections. The [nested span fixture](nested-span.runelle)
reuses the Span declaration and both functions from the unchanged
[end-offsets example](../../examples/iterators/end-offsets.runelle).
Each span now travels with a validity flag. Both programs return true in
the hosted CLI. The original stays on PairMap1. The derived fixture takes
53 visits in NestedMap1 and fails at 52.

## Shape and ownership

* Each record has two ordered fields. A field is an Int, Bool or earlier
  nominal pair of scalars. A mapped source element must have depth two
  and three or four scalar leaves. The result element may be a scalar,
  flat pair or another supported nested record. Check exact identities
  for constructor arguments, projections, collection elements, callbacks
  and returns. Rebind the entire canonical wire to the checked source so
  that exchanging two type-compatible fields also fails validation.
* Record offsets are prefix sums of four-byte scalar and eight-byte
  child widths. A second source walk enumerates child leaves and checks
  that no field crosses byte 16. Construction starts cleared and copies
  both lanes of each child. Projection shifts the declared child down
  and clears unrelated lanes. Calls and selected branches return detached
  values. No child contains an address.
* The existing 80-byte collection convention carries a 16-byte header
  and four aligned 16-byte element slots. Length is a little-endian
  32-bit count. Padding, unused elements and unused lanes are zero.
  Capacities are one through four, with at least one declaration of four.
  The flat eight-element profiles retain their own representation.
  Checked access uses only the four constant displacements. An unsigned
  length comparison excludes negative indices and the first absent slot.
* The mapper keeps the original receiver above a fresh builder. The
  last aligned source read covers bytes 144–159 of the 160 live bytes.
  Checked destination capacity and one output per live input bound the
  final write to bytes 64–79. Calls pass a 16-byte element copy and an
  index by value. Stack validation includes both collections, 32 argument
  bytes, 16 frame bytes and callee peaks within the existing 64 KiB bound.
  The derived example peaks at 272 bytes below the root frame pointer.
* Evaluate constructor fields and calls in order, even when a field will
  be discarded. Only the chosen conditional arm runs. A successful mapper
  charges one storage unit before committing its result. All mapping
  finishes before all begins. The same visit and storage counters cover
  nested calls. No partial collection escapes on failure.

## Reproduction

From the trusted checkout root with Node, cc and GNU binutils on Linux x64
run the following commands.

    node cli.js run examples/iterators/end-offsets.runelle
    node cli.js check compiler/experimental/nested-span.runelle
    node cli.js run compiler/experimental/nested-span.runelle
    node --test --test-name-pattern=NestedMap1 compiler/experimental/form-nested-map.test.js compiler/experimental/form-native.test.js

25 fixed programs gave 928 interpreter comparisons and 3,350 native
matches at 134 budgets each. The independent AST assembler, full ELF,
linked symbol and ABI probe checks cover 1,147 successes, 1,118 Limit,
217 Overflow, 327 Bounds, 90 Capacity, 447 Division and four Storage
records. The duplicate-alias case returns 2,111 after swapping children
in a mapped copy. A distinct-type output with four live elements returns
true. Storage exhaustion occurs at visit 6,668.

This profile supports map, all, push, size, at, scalar roots and closed
static calls. Deeper records, collection fields, dynamic callbacks,
external input, modules, generics and nested filter or fold are outside
scope. The layout codecs are tests only. No grammar, public API, CLI or
default compilation changes.
