# Collection1 immutable scalar sequences

Experimental draft on #170 at 65cdfce60cd1e4d378341f0cebbdae1aa080cadb.
Run at the repository root on Linux x64 with Node, cc and GNU binutils.

    node --test compiler/experimental/form-*.test.js collections.test.js data.test.js system.test.js compiler/scalar.test.js generics.test.js traits.test.js
    node compiler/experimental/linux-x64.test.js

## Source subset

    program collection Offsets(Int,3)
    fn last(xs:Offsets)->Int{return xs.at(sub(xs.size(),1))}
    fn span(xs:Offsets)->Int{return sub(last(xs),xs.at(0))}
    return span(Offsets().push(8).push(11).push(19))

The synthetic offset span returns 11 in 20 visits. The corpus includes
the single-flag example from collections.test.js and a persistent version
check that passes a collection through a function, extends it and reads
both versions. The original examples/iterators/sequential.runelle returns
false in the interpreter. Its capacity eight and all callback exceed this
subset and the tests check explicit rejection.

form-ir.collections.lower emits Collection1 declarations with a nominal
owner, Int or Bool element type and capacity one through three. The
private profile supports empty construction, push, size and at. Each
operation verifies receiver identity and operand and result types.
Rebinding a legal wire to a different capacity fails source comparison.
Ordinary calls and if can transport collection values. Roots are scalar.

## Ordering and storage

The model uses frozen typed copies. Charge one visit on entry to each
expression. Evaluate the receiver before the argument. Check the index
against the live length only after both succeed. A full receiver still
evaluates its push argument before Capacity. On a valid append charge
the new length against the evaluator's 4,096 shared slots, including
copies of dead versions. Storage is separate from the 10,000-visit limit.
Only the selected if arm runs. Every invocation starts with fresh budgets.

The exact-fill fixture spends three slots on its seed and 4,092 on 341
groups of four three-slot copies. One singleton reaches 4,096. A further
singleton faults with Storage. A competing case exchanges two three-slot
copies for a separate full receiver built for six slots. At exhaustion
pushing to that receiver reports Capacity first.

## Private layout and native checks

CollectionSlots1 is a 16-byte value with a little-endian 32-bit length,
followed by signed Int or canonical 0/1 Bool lanes at offsets 4, 8 and
12. Inactive lanes are zero. Nominal type and capacity are static.
An independent parser walk checks every offset, call signature and
result type. The codec tests owned copies and rejects malformed bytes.
The private entry takes only fuel. No external buffer is passed in.

compileCollection starts empty values at zero and copies the receiver
to a private aligned spill before evaluating the second operand. An
unsigned comparison rejects negative and oversized indices. A push
checks capacity before subtracting length plus one from the shared
R11D counter. A borrow exits immediately through the storage fault.
A bounded sequence of equality tests selects a constant displacement
within the spill. No source integer participates in address calculation.
Successful pushes reload the copy. Other versions stay untouched.
The private 16-byte scalar result retains its visit count and adds
fault words 0x80000003 through 0x80000005 for Bounds, Capacity and
Storage only in this profile.

The harness compares against independently assembled source trees and
checks ELF, linked symbol bytes and mutations before trusted execution
under the ABI probe. Earlier profiles keep their 131 fuel settings.
Collection1 adds nine settings around visits 8,184, 8,189 and 8,214.

## Limits

No larger capacities, nested or mixed aggregates, callbacks (map,
filter, fold, any or all), repeat, generics, traits or external input.
The interpreter retains its own capacity limit of 64. No public syntax,
ABI, default compiler or application change. Default compilation still
reports UnsupportedCollection. No performance claim.

## Linux x64 results

* 28 programs, 270 interpreter comparisons, 18 malformed wires and
  six altered layout plans. Cases include signed endpoints, invalid
  indices, inactive branches, aliasing and storage reset.
* 3,920 new native records matched, including 1,580 successes,
  853 Limit, 401 Division, 669 Bounds, 132 Overflow, 274 Capacity
  and 11 Storage.
* All 61 tests passed without skips, including the 56 previous tests,
  four new tests and the existing collections.test.js. All 28,034 prior
  native records, 644 tagged interpreter comparisons and 35 direct scalar
  executions passed again.
