# PairAny1 on Linux x64

Private opt-in extension based on #217 at
b7d5ec19b882c224097e76db1c40f1944ad1c6e6. The unchanged
[empty-span example](../../examples/iterators/empty-span.runelle)
now qualifies through `form-ir.pairAny` and `form-native.compilePairAny`.
Hosted check prints OK and hosted run prints true. The private executable
returns true at 18 visits and Limit at 17. Ordinary native compilation
still reports UnsupportedCollection. No public flag was added.

## Scope

Every collection stores one nominal record type with exactly two ordered
fields. Each field independently has type Int or Bool. An earlier static
predicate receives that exact record and an Int index and returns Bool.
At least one declaration must have capacity 4–8. All capacities are 1–8.
The root returns Int or Bool. The profile supports immutable push, size,
checked at, field access, closed calls, conditionals and any. It rejects
nested fields, scalar collections, other iterators, generics, contracts,
external input, modules and dynamic callbacks. The scalar Any1 profile
continues to reject record collections.

## Structural checks

* The typed wire checks record identity at construction, projection,
  push, at and callback sites. Matching the complete wire to the parsed
  source also catches same-typed field or predicate substitutions.
  A second walk over parser declarations and expressions checks the
  field offsets, callback order, argument locations and stack peak.
* Each 80-byte owned collection starts with a little-endian 32-bit
  length and four zero bytes. Element i starts at 8 × (i + 1) and
  contains two 32-bit lanes. The last possible pair occupies bytes
  64–71. Unused lanes and the final eight bytes remain zero. Empty
  clears five XMM registers. A successful push stores just the new
  pair into the private spill and reloads all five registers. A length
  increase requires spare capacity and the original length + 1 storage
  charge. No other source operation mutates a receiver.
* A signed index passes an unsigned comparison with length before
  selection among fixed displacements. Each predicate step tests live
  length before loading the pair. MOVQ copies both fields into a private
  16-byte value and zeroes the upper half. A return of true bypasses
  every later load and callback. Empty and exhaustion return false.
  The receiver is fully evaluated before any predicate. Checked faults
  exit immediately and all visits and pushes share their original budgets.
* At each callback the caller retains 80 bytes of receiver, two separate
  16-byte arguments and 16 bytes for return address and saved frame
  pointer, plus the checked callee peak. The example peaks at 144 bytes
  below its root frame pointer. Independent layout validation includes
  live outer values and wrapper overhead in the 64 KiB stack bound.
  Layout encode/decode helpers are for tests only. Generated code takes
  no external collection address or raw storage.

## Reproduction

Run from a trusted Linux x64 checkout with Node, cc and GNU binutils.

    node cli.js check examples/iterators/empty-span.runelle
    node cli.js run examples/iterators/empty-span.runelle
    node --test --test-name-pattern='PairAny' compiler/experimental/form-pair-any.test.js compiler/experimental/form-native.test.js

The fixture set pins the original LF-normalized source and covers every
first-hit position, empty and full receivers, all four field type pairs,
duplicate aliases, nested predicates, checked index extremes, competing
constructor faults and capacity, storage and visit exhaustion. Independent
AST assembly, complete ELF and linked symbol checks precede ABI-probed
execution of fixed programs only.

32 programs produced 1,088 interpreter comparisons and 4,384 native
matches across 137 budgets each. These include 1,875 successes, 1,392
Limit, 347 Division, 382 Overflow, 99 Capacity, 285 Bounds and four
Storage. The alias control returns 42 in 42 visits. A match at 4,099
visits skips a later allocation that otherwise fails at 4,104.
