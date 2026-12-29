# All1 static collection predicates

Experimental draft on #172 at 6c3e21fb82e74a52e08aad57ac2d90452092b508.
From a trusted Linux x64 checkout with Node, cc and GNU binutils run

    node --test compiler/experimental/form-*.test.js collections.test.js iterators.test.js data.test.js system.test.js compiler/scalar.test.js generics.test.js traits.test.js
    node compiler/experimental/linux-x64.test.js

## Actual source and semantics

The test reads examples/iterators/sequential.runelle and pins its
LF-normalized SHA-256 before using it as a native fixture.

    program
    collection Offsets(Int,8)
    fn sequential(offset:Int,index:Int)->Bool { return eq(offset,index) }
    return Offsets().push(0).push(1).push(3).all(sequential)

This returns false at index two after 17 visits. One visit enters all,
seven construct the receiver, and three predicate bodies cost three
visits each. Fuel 16 produces Limit. Changing 3 to 2 returns true.

form-ir.all.lower uses the checked parser's receiver type and direct
function identity. The All1 node has Bool result, a pair of nominal
owner and earlier routine index, and one receiver child. The verifier
requires the signature (element, Int) -> Bool and accounts for callback
height as well as receiver height. Source binding rejects a different
well-typed predicate. The model evaluates the whole receiver once,
then visits predicate bodies with the element and zero-based index in
ascending order. Empty returns true. False and faults stop immediately.
Dispatch adds no synthetic call visit. Explicit calls in a predicate
retain their ordinary charge. All callbacks share the invocation's
10,000 visits and 4,096 copy slots.

## Private lowering

AllSlots1 retains Collection2's owned 48-byte receiver. Each call site
records its routine, owner, predicate and ordered pairs of index and
fixed byte displacement. A separate source walk checks those pairs,
the exact predicate object, argument widths, return type and stack
peaks. The simultaneous extra stack is 48 bytes for the receiver,
32 for scalar arguments, 16 for the call frame and the predicate's
peak. It is independent of iteration count. The 64 KiB generated stack
and text limits still apply.

compileAll emits at most eight direct calls per site. Before each
element load, an unsigned length comparison exits true if the index
has reached the live length. A false return jumps past all later loads
and calls. The element and index are private aligned copies. The saved
receiver survives register clobbers, nested predicate calls and
temporary collection creation. No function pointer, host callback,
external collection or executable input is accepted.

The independent assembler derives the scan from declaration capacity
and AST predicate identity. The harness checks complete ELF and code
bytes and the linked symbol before executing fixed programs under the
ABI probe. Controls cover malformed signatures, owner, target, forward
or recursive references, height, step order, offset, argument order
and stack peak. A storage fixture spends 4,095 slots before the first
callback. One push then fills storage. A false result suppresses the
second push, while continuing reports Storage.

## Limits

This experiment adds only all. It retains the Collection2 requirement
of at least one capacity 4–8 declaration. All capacities are at most
eight, elements are Int or Bool, and the root is scalar. No any, map,
filter, fold, repeat, aggregate elements, generic callbacks or dynamic
dispatch. Default compilation still reports UnsupportedCollection.
The interpreter, public grammar, ABI and production paths are unchanged.
No timing claim.

## Observed Linux x64 run

* 27 fixed programs, 720 interpreter comparisons and 3,699 native
  matches at 137 budgets each. The new records include 1,649 successes,
  1,039 Limit, 556 Division, 258 Overflow, 76 Bounds, 117 Capacity and
  four Storage.
* All 72 tests passed without skips. This includes the original 66,
  five new tests and the existing iterators.test.js. All 36,854 earlier
  native records, 875 Collection2 comparisons and 35 direct scalar
  executions passed again.
