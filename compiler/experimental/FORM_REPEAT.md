# RepeatState1 and ModuleRepeatState1

Private Linux x64 experiment stacked on #180 at
0d3398629c444250d7d53189d588f9574754829d. From the repository root
with Node, cc and GNU binutils, run

    node --test compiler/experimental/form-*.test.js collections.test.js iterators.test.js data.test.js system.test.js compiler/scalar.test.js generics.test.js traits.test.js modules.test.js compiler/module-profile.test.js
    node compiler/experimental/linux-x64.test.js

## Statistics witness

The pinned examples/statistics/digits.runelle supplies both sites.

    repeat(n,Batch(start,Samples()),readNext)
    repeat(blocks,Stats(0,0),block)

The test keeps the original declarations, imported ASCII predicates
and bodies from digit through scan, including collect, block and finish.
It supplies n directly, replaces byte(input(),b.pos) with add(48,i)
and projects count or sum before formatting. Each full block thus sees
codes 48 through 63. Its ten digits sum to 45. At n=35 two full blocks
and three more codes yield 23 digits and 93, each projection taking
1,165 visits. At n=256 the sum is 720 in 8,234 visits. Zero, one,
exact-block, partial-block and invalid negative inputs are separate cases.
The earlier #180 corpus still gives count 16 and sum 60 at 408 visits.

These are synthetic scalar projections. The full source remains rejected.
It needs immutable Bytes input, length and checked reads integrated with
this profile, plus checked string formatting and output. No default
compiler, public ABI, grammar, interpreter or host facilities change.

## Execution contract

Each repeat node names a preceding closed callback of type (T,Int) -> T.
T must be the same nominal two-field form throughout, with a scalar first
and a scalar or owned collection second. Batch1 declaration rules remain,
including at least one collection-bearing form and a capacity in 9–16.
All collection capacities are at most 16. The profile requires a repeat
site. Scalar, one-field and bare collection seeds, recursive or dynamic
callbacks, generic instantiation and aggregate roots remain outside it.

The repeat node charges one visit, evaluates count and then seed, and
only then rejects counts outside 0–10,000 with Limit. This follows
runelle/pure.js, including a seed fault taking precedence over invalid
count. A zero count returns the seed. The body runs on the previous
value and successive indices from zero, with no synthetic call visit.
Every body consumes at least one visit. All iterations and nested loops
share 10,000 visits and 4,096 collection copy slots. With a six-visit
outer expression and a one-visit identity body, 9,994 iterations succeed
exactly at 10,000. A count of 10,000 exhausts fuel. The separate result
decoder admits early Limit for invalid counts, while previous profiles
still require spent to equal fuel for Limit. Every actual record is
checked against its source-bound model including exact spent visits.

## Ownership and stack proof

The model retains frozen values. The native loop keeps a 16-byte control
block above the callback arguments. Count and index occupy words at 0
and 4. One unsigned comparison rejects both negative and oversized
counts. Before each call the index is below count, so incrementing after
a successful call cannot overflow. The loop stores the entire old value
by copy and then the index. Relative to the callback frame pointer the
index begins at +16 and state at +32. The state spans either 16 or 96
bytes. The control block starts immediately after it. A scalar pair
returns in XMM0 and a collection-bearing state in XMM0–XMM5. The integer
loop test preserves all returned lanes. Only successful returns advance
the index. Faults unwind to the wrapper and expose only fault and visits.

For state width W and callback peak H below its frame pointer, the loop
peak is the maximum of the count peak, 16 plus the seed peak, and
16 + W + 16 + 16 + H. The last terms cover control, state, index, saved
frame and return address, and callee temporaries. Nothing accumulates
on the stack across iterations. A separate parser traversal computes
live blocks and validates site identity and offsets. Emission checks
actual stack changes. The nested statistics witness uses 608 bytes below
the root frame plus 40 for entry and wrapper. The existing 64 KiB text
and stack bounds apply.

Tests mutate callback order and identity, types, widths, offsets, peaks,
padding, capacity, wire binding and budgets. Independent source assembly,
complete ELF comparison, linked symbol checks and byte mutations precede
execution of fixed programs through the ABI probe. No external state
buffers, pointers or machine code enter the loop.

## Linux x64 results

All 125 tests passed with zero skips on Node v24.22.3. Nineteen standalone
programs yielded 267 interpreter comparisons and 2,660 native matches.
Eight module programs yielded 104 comparisons and 1,144 native matches.
All 72,468 prior records matched again for 76,272 total, including the
3,836 Batch1 records. All 2,285 earlier Batch1 interpreter comparisons
and the separate 35 direct scalar executions passed.
