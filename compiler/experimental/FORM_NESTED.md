# Nested1 immutable forms

Experimental draft on #165 at ed2587c73c99bef9f5f10793a1af8db8b0945500.
Run from a trusted checkout root on Linux x64 with Node, cc and GNU binutils.

    node --test compiler/experimental/form-*.test.js data.test.js system.test.js compiler/scalar.test.js generics.test.js traits.test.js
    node compiler/experimental/linux-x64.test.js

The parser already accepts fields of earlier nominal types, including
chained projections. This synthetic spell uses existing syntax.

    system form Core(tier:Int, ready:Bool) form Spell(cost:Int,core:Core,duration:Int)
    art cast(s:Spell)->Int{return if s.core.ready {mul(s.core.tier,10)} else {div(1,0)}}
    return cast(generate Spell(100,generate Core(25,true),50))

## Private model and limits

Use form-ir.nested.lower(source) and prepare(source,wire) in the experimental
directory. The Nested1 verifier extends the Forms1 three-part wire with
earlier nominal field types. Each declaration has depth one plus maximum
child depth and size equal to the sum of child lane counts. Int and Bool
have depth zero and one lane. Require depth at most two and one to four
lanes even in unused declarations. Every occurrence contributes its entire
size. Self and forward edges fail before a type enters the table.

Retain the 16 declarations, 32 ordinary routines plus scalar entry,
16 parameters, 1,024 expression nodes, expanded height 64 and 65,536
wire character limits. Verify exact constructor and call positions, field
owner, index and result types. Rebuild the wire from checked source before
use to reject even well-typed substitutions. Model values are frozen typed
trees. Charge each visited expression once before evaluation. Evaluate
all constructor fields and call arguments left to right, including fields
that are never projected. Only the selected conditional arm runs. A fault
ends evaluation immediately. Packing and projection shifts add no visits.

## Layout and native checks

NestedSlots1 assigns each field its type, byte offset and width. The
producer accumulates widths from prior declarations. An independent
source walk enumerates scalar leaves, checks the exact plan and derives
argument offsets in reverse order. For Spell the spans are [0,4), [4,12)
and [12,16). The test codec verifies little-endian signed lanes, canonical
Bool, nominal expectations and zero padding on owned copies. Raw lanes
cannot distinguish equal layouts. Type identity comes from verified code.

compileNested uses the same private scalar-root ABI. Call arguments are
copied into 16-byte stack slots. A constructor zeroes its own slot and
stores exactly the declared child lanes after each child returns. The
temporary XMM0 may be shifted destructively because the child has no
further use. A projection shifts its span down and clears trailing lanes.
A one-lane result uses the existing scalar shuffle and clearing move.
A full-width child occupies the entire parent. No external aggregate
argument, address or code buffer is accepted by the fixture runner.

For each fixed fixture the harness assembles a separate parser-tree
traversal, checks relocation absence, complete ELF and code bytes, linked
symbol bytes and mutation controls before execution. The ABI probe checks
stack restoration, sentinel and saved registers. The model checks the
scalar result or first fault and visits at budgets 0 through 128, 9999
and 10000. Interior register padding is checked by instruction equivalence
and codec controls, without a native aggregate return interface.

## Observed on Linux x64

* 20 synthetic nested programs, 311 interpreter comparisons including
  tight budgets and 10,000-visit exhaustion. The spell returned 250 in
  16 visits. Cases include same-layout distinct children, reconstructed
  parents, repeated children, signed boundaries and competing faults.
* 2,620 additional native records with 1,511 successes, 384 Limit,
  362 Division and 363 Overflow. All 15,589 prior native records and
  385 SourceBody1 interpreter comparisons passed again.
* 38 targeted tests passed, including the prior 34, plus 35 direct
  Linux scalar executions. Malformed controls include nominal swaps,
  depth and size excess, source mismatch, overlapping offsets, invalid
  signatures, shared storage and noncanonical lanes.

Nested1 excludes generic and trait composition, sums, repeat, recursive
types, external input and aggregate roots. The earlier profiles retain
their flat restrictions. Default compilers still reject these fixtures
with UnsupportedData. No grammar, application, public ABI or default
dispatch change. Execution evidence is limited to the fixed Linux x64
corpus. No performance claim.
