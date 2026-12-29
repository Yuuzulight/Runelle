# RecordCollection1 and ModuleRecordCollection1

Private experiment based on #177 at edcb8a12f6ca055fc0e6d38b1632742632550b36.
Run on a trusted Linux x64 checkout with Node, GNU binutils and cc.

    node --test compiler/experimental/form-*.test.js collections.test.js iterators.test.js data.test.js system.test.js compiler/scalar.test.js generics.test.js traits.test.js modules.test.js compiler/module-profile.test.js
    node compiler/experimental/linux-x64.test.js

## Statistics slice

The test uses the pinned statistics source and the explicit ascii and
bounds texts from #175. It retains the original Sample declaration
and checks all three callback definitions against the example. Only
the inner data-processing expression is exercised with synthetic input.

    program import ascii.isDigit
    struct Sample(code:Int)
    collection Samples(Sample,8)
    collection Values(Int,8)
    fn value(s:Sample,i:Int)->Int { return sub(s.code,48) }
    fn plus(total:Int,v:Int,i:Int)->Int { return add(total,v) }
    fn digit(s:Sample,i:Int)->Bool { return isDigit(s.code) }
    return Samples().push(Sample(47)).push(Sample(48)).push(Sample(57)).push(Sample(58)).push(Sample(0)).push(Sample(255)).push(Sample(51)).push(Sample(49)).filter(digit).map(Values,value).fold(0,plus)

The projections return 0, 9, 3 and 1. The native sum is 13 at 165 visits.
Fuel 164 yields Limit. The scalar pipeline from #177 still takes 145.
Eight constructions, eight digit field accesses and four value field
accesses account for the difference. Both are compared against the
interpreter on their own exact source.

## Representation and proof

A form declaration has one named Int or Bool field. The verifier checks
that the element type refers to a preceding declaration, distinguishes
equally shaped owners and rejects extra fields and nested payloads.
The model retains the nominal owner and frozen field list. Constructors,
field reads and all ordinary call and callback bodies keep their own
source visits. Filter retains the original record. Map can construct
another named record or project a scalar. Fold accepts the exact
element type with a scalar accumulator. Only scalar roots qualify.

A record occupies one zero-padded 16-byte argument or result slot with
its sole four-byte field at offset zero. A collection uses a separate
48-byte value with a length word and up to eight packed four-byte
fields at offsets 4 through 32. The high 12 bytes and unused lanes
remain zero. The complete field survives packing. Loading a record
zeroes the upper lanes of the register. Identity is static in the
verified program and layout. Raw bytes alone cannot certify ownership.
The test codec requires an explicit collection owner and typed field
triples. It checks independent decoding, canonical Boolean values,
padding, malformed lengths and isolation after caller mutation.
These test buffers never serve as native inputs.

A constructor reserves 16 bytes across child evaluation. A push keeps
its 48-byte receiver alive while evaluating the entire new record
before checking capacity and charging length plus one copy slots.
Index checks precede element access. The builder and receiver never
overlap. Their combined 96 bytes plus two 16-byte arguments and the
call frame cost 144 bytes plus the callback peak. Source traversal
checks each computed width, displacement, callback and peak separately.
The linked sum's peak below the entry frame pointer is 256 bytes.
The limits remain 64 KiB of text and stack each, 10,000 visits and
4,096 shared copy slots. The storage controls fill exactly 4,096 and
then test a further failing copy in a separate program.

The independent assembler checks the single-field restriction from the
source declarations and selects call widths by declaration kind. The
native suite validates the full ELF and instruction bytes, linked
symbol and byte mutation controls before trusted runs under the ABI
probe. No external dispatch, pointer or executable input is exposed.

## Limits

At least one collection must carry a record and at least one capacity
must be 4–8. All capacities are 1–8. The complete statistics program
still requires capacity 16, the Batch record containing a collection,
two-field Stats, repeat with aggregate state, Bytes input and string
output. This profile adds no multi-field packing, aggregate roots,
grammar, production ABI, host operations or default behavior.

## Linux x64 results

All 106 tests passed without skips, including the earlier 100 tests.
26 standalone programs yielded 576 interpreter comparisons and 3,562
native matches. Eight linked fixtures yielded 988 interpreter comparisons
and 1,096 native matches. All 58,046 earlier native records and 35 direct
scalar executions matched. The earlier sequential example retained false
at 17 visits.
