# Map1 and ModuleMap1

Experimental draft based on #176 at 8b43336428e66abf6112797d2870ceae5608d5f7.
Run from a trusted checkout on Linux x64 with Node, GNU binutils and cc.

    node --test compiler/experimental/form-*.test.js collections.test.js iterators.test.js data.test.js system.test.js compiler/scalar.test.js generics.test.js traits.test.js modules.test.js compiler/module-profile.test.js
    node compiler/experimental/linux-x64.test.js

## Bounded statistics pipeline

    program import ascii.isDigit
    collection Codes(Int,8)
    collection Values(Int,8)
    fn value(c:Int,i:Int)->Int{return sub(c,48)}
    fn plus(total:Int,v:Int,i:Int)->Int { return add(total,v) }
    fn digit(c:Int,i:Int)->Bool{return isDigit(c)}
    return Codes().push(47).push(48).push(57).push(58).push(0).push(255).push(51).push(49).filter(digit).map(Values,value).fold(0,plus)

The test supplies the pinned ascii and bounds texts explicitly.
Filter retains 48, 57, 51 and 49. Separate native projections of the
mapped result return 0, 9, 3 and 1. The sum is 13 after 145 visits.
At 144 the result is Limit. No stages are fused. A later filter overflow
wins over division by zero in the first potential map call. After a
rejection, the next retained element has a compacted index for map.

The interpreter comparison uses the original digit, value and plus
definitions from the pinned statistics source with Sample records and
capacity 16. It checks length, every mapped element and sum for empty,
rejected, mixed and full eight-code inputs. Only scalar inputs qualify
for this compiler. Record construction and field reads have different
visit counts. Fuel and fault comparisons use exactly the scalar source
that produced each object.

## Contract and validation

The checked parser accepts xs.map(callback) with the receiver type as
destination or xs.map(Destination,callback) with an explicit nominal
collection. Even an empty receiver on an untaken path must fit by
declared capacity. An ordinary earlier routine must accept the source
element and Int index and return the destination element. Either
element can independently be Int or Bool. The verifier checks nominal
names, callback indices and types, capacities, heights and the source
binding. Layout sites include the destination alongside the source,
target and step offsets. ModuleMap1 uses the closed source bundle and
independent remapping from #175, including imported callbacks with
private helper names that also occur in the entry.

Evaluate the receiver once. For each live zero-based index in order,
visit the callback body directly. A fault stops before charging for the
result. Otherwise consume one shared storage slot and append the returned
scalar, including false or zero. Empty input performs no calls. Output
length equals input length, and later pushes use destination capacity.
With one slot left and two input elements, a second successful callback
causes Storage. Division in that callback wins instead. Three singleton
maps consume the final three slots exactly in a separate control.

## Private native checks

A fresh zeroed 48-byte builder and a separate 48-byte receiver remain
live across each call. The two scalar arguments and call frame add 48
bytes, so the peak below the current frame is the larger of receiver
evaluation and 144 bytes plus the callback peak. A source walk checks
the IR plan. The direct emitter checks the actual peak again.

The live-length guard precedes the load at stack offset 52 + 4i.
After both arguments are released, the stored callback result uses
fixed offset 4 + 4i. The destination capacity is at least the source
capacity, both at most eight. Thus i is at most seven, the last source
read ends at byte 83, and the last destination write ends at byte 35.
Both are within their respective slots. Each successful call increments
the zero-initialized result length once. Unwritten lanes remain zero.
No callback or input scalar supplies an address.

Independent source-tree assembly, complete object and ELF comparison,
linked symbol checks and byte mutation controls precede execution of
trusted fixtures through the private ABI probe. Only profiles with a
map site qualify. Filter and fold may compose with it. Scalar roots,
at least one declaration of capacity 4–8, 4,096 copy slots, 10,000
visits and the existing 64 KiB stack and text limits remain in force.

Full statistics still needs capacity 16, Sample elements, aggregate
Batch and Stats state, repeat, validated Bytes and string formatting
and output. No public syntax, ABI, host effect or default change.

## Linux x64 results

All 100 tests passed without skips, including the earlier 93.
34 standalone map programs yielded 738 interpreter comparisons and
4,726 native matches. Ten linked programs yielded 781 interpreter
comparisons and 1,370 native matches. The Sample comparisons added
20 output checks. All 51,950 earlier native records and 35 direct
scalar executions matched again. The prior digit filter returned 4
in 119 visits and sequential.runelle returned false in 17.
