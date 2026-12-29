# Batch1 and ModuleBatch1

Experimental draft based on #179 at da7323c48519e2c847aef32bba9f4f258bccfcf0.
Run from a trusted checkout with Node, cc and GNU binutils on Linux x64.

    node --test compiler/experimental/form-*.test.js collections.test.js iterators.test.js data.test.js system.test.js compiler/scalar.test.js generics.test.js traits.test.js modules.test.js compiler/module-profile.test.js
    node compiler/experimental/linux-x64.test.js

## Statistics state

Tests extract the declarations, digit, value, plus and combine from
the pinned statistics example. The closed module input includes the
original ascii and bounds texts. The relevant state and reducer are

    struct Batch(pos:Int,items:Samples)
    struct Stats(count:Int,sum:Int)
    fn combine(old:Stats,vs:Values)->Stats {
      return Stats(add(old.count,vs.size()),vs.fold(old.sum,plus))
    }

The test adapter accepts a constructed Batch and runs

    fn process(old:Stats,b:Batch)->Stats {
      return combine(old,b.items.filter(digit).map(Values,value))
    }

For the 16 codes representing 0 through 9 followed by 0 through 5,
separate scalar-root programs read count 16 and sum 60 in 408 visits
each. Fuel 407 yields Limit. The earlier collection-only reduction
still takes 389 visits. For ten retained digits and initial Stats(7,11)
the projections give 17 and 56. Count overflow occurs at visit 41
before fold. A sum overflow at visit 48 still faults when only count
is projected. The interpreter runs the exact same synthetic programs.

## Closed shapes and ownership

The verifier allows one or two named scalar fields, or one scalar
followed by a previously declared bounded collection. It requires a
collection-bearing declaration and at least one capacity 9–16. All
capacities remain 1–16. Elements are Int, Bool or a nominal single-field
scalar form. Two-field records cannot become elements. Direct record
nesting, a collection in the first position and multiple collection
fields fail verification. Names and field indices remain in typed IR.
Constructors evaluate fields in declaration order even when just one
field will be read. Projections and ordinary calls retain their visits.
The existing frozen model shares only immutable child values.

A scalar pair occupies one 16-byte register slot, with words at offsets
0 and 4. A collection-bearing record occupies 96 bytes. A four-byte
scalar starts at zero, bytes 4–15 are zero and bytes 16–95 hold the
complete 80-byte collection. Length starts at 16 and item i at 20 + 4i.
The last possible item ends at byte 83. Unused lanes and bytes 84–95
are zero. The test codec independently decodes a bounded snapshot and
checks nominal ownership, alignment, Boolean encodings, inner length,
padding, size and isolation. No external buffer enters native code.

The private compiler reserves a fresh aligned six-block result before
evaluating either field. It saves the first word, copies the five
collection blocks and returns XMM0–XMM5. Projecting the second field
moves XMM1–XMM5 into XMM0–XMM4 in ascending order. Projecting a scalar
clears the other lanes in XMM0. Ordinary calls preserve arguments by
value. In (Batch,Bool,Values,Batch) the offsets above the frame pointer
are 208, 192, 112 and 16 with respective widths 96, 16, 80 and 96.
A test reads the last element through the returned record. Another
extends the same 15-item input twice and reads both new elements and
the original position and size, returning 2523.

A constructor peak is the result width plus the larger child peak.
The planner counts bytes, a separate AST traversal counts live aligned
blocks, and emission checks actual stack changes. The full-block
fixture peaks at 464 bytes below its root frame pointer, plus 40 bytes
for the entry and wrapper. The 64 KiB text and stack caps, 4,096 copy
slots and 10,000 visits still apply. Constructing or projecting a record
does not add a collection push charge. Tests fill all copy slots and
exercise the next failing copy. Independent AST assembly, complete ELF
and linked symbol checks and mutation controls precede trusted execution
through the ABI probe.

## Remaining work

The synthetic adapter starts with known values. The full program still
needs aggregate repeat state, the Bytes snapshot and checked reads in
this profile, and string formatting and output. Tests require refusal
of the full source. No host capability, public syntax, ABI, production
path or default compiler behavior changed.

## Linux x64 results

All 118 tests passed without skips, including the previous 112.
19 standalone programs gave 507 interpreter comparisons and 2,603
native matches. Nine module programs gave 1,778 comparisons and 1,233
native matches. The 68,632 earlier native records and 35 direct scalar
executions matched again. Earlier statistics controls returned 60 in
389 visits and 13 in 165 and 145 visits.
