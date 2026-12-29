# Fold1 scalar collection reductions

Private experiment based on #173 at 65477c315b1f5c95ce373d4af5f1d66f23dda0de.
Run these from a trusted Linux x64 checkout with Node, cc and GNU binutils.

    node --test compiler/experimental/form-*.test.js collections.test.js iterators.test.js data.test.js system.test.js compiler/scalar.test.js generics.test.js traits.test.js
    node compiler/experimental/linux-x64.test.js

## Source contract

    program collection N(Int,8)
    fn step(a:Int,v:Int,i:Int)->Int{return add(mul(a,10),add(v,i))}
    return N().push(3).push(6).fold(0,step)

The indexed example adapted from collections.test.js returns 37.
It spends one visit entering fold, five constructing the receiver,
one on the seed and seven per body. Fuel 20 gives Limit. Reversing
the inputs gives 64. A second witness checks the exact plus definition
from examples/statistics/digits.runelle against the file and uses it
to sum eight values starting at 10. It returns 41 in 46 visits.
The complete statistics program exceeds this profile.

The checked parser supplies the receiver's nominal collection, seed
type T and static callback identity. Fold1 requires an earlier ordinary
routine of type (T, element, Int) -> T. Source binding rejects even a
type-correct redirect. Both element and T may independently be Int or
Bool. Evaluate the receiver once, then the seed even for length zero.
An empty receiver returns the seed. Otherwise run the callback body
once per live element in ascending index order. False is an accumulator
value and continues iteration. Only a fault stops early. Dispatch adds
no expression visit. Nested folds and ordinary calls share the same
10,000 visits and 4,096 copy slots. A test consumes 4,095 slots before
the first callback and fills the last slot there. A second push then
faults with Storage at visit 3,067.

## Private lowering and validation

FoldSlots1 saves the immutable 48-byte receiver across seed evaluation
and every callback. The scalar in xmm0 is initially the seed, then the
most recent result. Each of at most eight steps checks length before
saving the accumulator and reading the element at 16 + 4*(index+1)
bytes from the adjusted stack pointer. The last load occupies bytes
48 through 51 inside the saved receiver at bytes 16 through 63.
Accumulator, element and index are aligned 16-byte copies at frame
offsets 48, 32 and 16. Arguments are released after each direct call.

The peak is the maximum of receiver evaluation, 48 plus seed peak,
and 48 plus three scalar slots plus 16 frame bytes plus callback peak.
An independent source traversal reconstructs peaks, callback sites,
indices and offsets. Existing 64 KiB text and stack limits apply.
Separate AST assembly, complete ELF comparison and linked symbol checks
precede execution of fixed fixtures under the ABI probe. Mutation tests
cover signature, recursive target, wrong owner, order, stride, capacity,
stack peak and source identity.

Only scalar roots and collection capacities 1–8 with at least one
declaration of capacity 4–8 qualify. Fold1 excludes aggregate seeds,
generic or dynamic callbacks, repeat, map, filter, any and all.
All1 remains separate. Default compilation still refuses collections.
No new syntax, external input, host call or public ABI.

## Linux x64 evidence

25 fixed programs gave 552 interpreter comparisons and 3,425 native
matches across 137 fuel settings each. Outcomes were 1,209 successes,
877 Limit, 578 Division, 507 Overflow, 117 Capacity, 130 Bounds and
7 Storage.

All 77 tests passed without skips, including the 72 earlier tests,
40,553 earlier native records and 720 All1 interpreter comparisons.
sequential.runelle still returns false after 17 visits. All 35 direct
scalar executions matched independently.
