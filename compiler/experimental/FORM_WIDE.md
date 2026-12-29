# Collection2 wider immutable values

Draft on #171 at 53cf6eac3deca0ae4122e76483ab9c7aa99764ad.
From a trusted Linux x64 checkout with Node, cc and GNU binutils run

    node --test compiler/experimental/form-*.test.js collections.test.js data.test.js system.test.js compiler/scalar.test.js generics.test.js traits.test.js
    node compiler/experimental/linux-x64.test.js

## Choice of bound

runelle/pure.js accepts declared capacities 1 through 64. The previous
private Collection1 profile stops at three. Collection2 accepts at least
one declaration of capacity 4 through 8, with all others in 1 through 8.
Eight covers the capacity of examples/iterators/sequential.runelle. Its
all callback remains outside this experiment. A separate accepted source
program in form-wide-cases.js computes the final interval between eight
offsets by passing the collection to a function and indexing relative to
size. It returns 7 in 33 visits. There is no source-name dispatch.

Length and eight 32-bit values need 36 bytes. Three aligned SSE2 blocks
are the smallest whole-block layout covering that capacity. The private
limit stays at eight to keep the fixed-displacement dispatch to eight
cases. Test controls include valid interpreter capacities 9 and 64
rejected here and a parser rejection at 65.

## Value and call contract

Use form-ir.wide.lower and prepare for the private model. Collection2
shares the verified Collection1 operation rules and evaluator. Only
empty, push, size and at on Int and Bool collections are admitted.
Storage is a fresh 4,096-slot budget shared across calls. Push visits
its receiver and argument before checking capacity, then charges the
new length before producing a fresh value. Index lookup visits both
operands before Bounds. If visits only the selected arm, while function
arguments remain eager and left to right. Fuel stays at 10,000 visits.

CollectionSlots2 uses 48 bytes for every collection, including smaller
ones in the same program. Bytes 0–3 store length. Elements start at byte
4 and end no later than byte 35. All unused lanes and bytes 36–47 must
be zero. Integers are signed little endian and Bool lanes are 0 or 1.
Nominal identity comes from the checked program. The test codec copies
owned storage and rejects shared, wrong-size or noncanonical frames.

compileWide returns internal collection values in XMM0 through XMM2.
Scalars use XMM0 alone. Arguments spill by value into 48 or 16 bytes
respectively. The last argument starts at RBP+16, earlier arguments
above it in reverse order. Calls release slots in reverse order. A push
saves all three blocks before evaluating the argument, changes only the
spill, and reloads all three. An unsigned check precedes fixed-offset
lookup. No index becomes an address. The public entry is unchanged and
the fixture entry still accepts only fuel and returns a scalar record.

## Stack and qualification

With expanded expression height at most 64, each level can keep at
most 16 arguments of 48 bytes plus 16 bytes for return address and
saved RBP. Even that conservative estimate plus 40 bytes of entry
overhead is 50,216 bytes. The plan rejects any routine whose computed
peak plus entry overhead exceeds 64 KiB. This is a bound on generated
code stack use from entry, excluding the external caller. The test host
had an 8 MiB stack limit. The separate 65,536-byte code limit remains.

The planner computes an IR peak including spills held across children
and calls. A parser-tree walk independently counts live blocks and
callee frames and checks every displacement, width and peak. The
emitter checks its own peak against the plan. The sixteen-argument
fixture reaches 848 bytes below the entry routine frame pointer.
The source assembler independently derives register transfers and
argument positions. Complete ELF, text and linked symbol checks precede
trusted fixture execution with the stack and saved-register probe.

The storage boundary uses a seven-element seed costing 28 slots, 127
groups of four eight-slot copies and four singletons. The result is
4,068 at exactly 4,096 slots. One more append faults with Storage.
With two seeds costing 28 and 36 and 126 groups, the budget is again
exhausted. Appending to the full seed reports Capacity first.

No callback operations, nested collections, generic or trait composition,
aggregate roots, external input, new grammar, public ABI or application
changes. Default compilers retain UnsupportedCollection. No speed claim.

## Linux x64 evidence

* 35 programs, 875 interpreter comparisons and 4,900 native matches.
  Budgets cover 0 through 128, 9999, 10000 and nine settings around
  the three exact storage and capacity boundaries.
* 2,394 successes, 1,308 Limit, 347 Capacity, 228 Division, 484 Bounds,
  135 Overflow and four Storage. Tests include all element positions,
  mixed signatures, live aliases and both branches.
* 13 malformed wires, 11 altered plans and 432 byte mutations rejected.
  All 66 tests passed without skips, including the prior 61 tests,
  270 Collection1 interpreter comparisons and 31,954 earlier native
  records. The 35 direct scalar executions matched again.
