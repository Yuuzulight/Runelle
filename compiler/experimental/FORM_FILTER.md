# Filter1 and ModuleFilter1

Private Linux x64 experiment on #175 at 4eef3fb49de53cbd21c009c35c7cdaa5b2da8a26.
Run in a trusted checkout with Node, GNU binutils and cc.

    node --test compiler/experimental/form-*.test.js collections.test.js iterators.test.js data.test.js system.test.js compiler/scalar.test.js generics.test.js traits.test.js modules.test.js compiler/module-profile.test.js
    node compiler/experimental/linux-x64.test.js

## Statistics boundary

The test extracts the exact predicate from the pinned statistics example.

    fn digit(s:Sample,i:Int)->Bool { return isDigit(s.code) }

The ordinary interpreter applies it to a collection of Sample records.
For the private scalar compiler the corresponding input is already a
code and the predicate calls the same imported function.

    program import ascii.isDigit
    collection Codes(Int,8)
    fn digit(c:Int,i:Int)->Bool{return isDigit(c)}
    return Codes().push(47).push(48).push(57).push(58).push(0).push(255).push(51).push(49).filter(digit).size()

The result is 4 after 119 visits. Separate native projections return
48, 57, 51 and 49. The original record version and this scalar model
agree on length and every retained code across empty, rejected, mixed
and full inputs. Their construction and field access costs differ.
Fuel comparisons use the exact scalar source for each compiled fixture.
Both paths use the pinned ascii and bounds libraries supplied as texts.
The compiler rejects the Sample version. The complete example still
requires map, 16-element collections, aggregate elements and fields,
repeat with aggregate state, Bytes and string formatting and output.

## Semantics and safety

The checked node stores the nominal receiver type and earlier predicate
ID, takes a single receiver and returns that same collection type with
unchanged capacity. The signature is (element, Int) -> Bool. The closed
profile preserves #175 source binding and independent remapping,
including private helpers. It also supports a directly imported
predicate. Both profiles allow composing filter with scalar fold.
They require a filter site. The old profiles still refuse filter.

Evaluate the receiver once. For each original zero-based index in
ascending order, enter the predicate body with the scalar and index.
False advances without allocating. True spends one shared copy slot
and appends the original scalar. A predicate fault wins over allocation
failure on the same step. A storage fault prevents later calls.
Dispatch, length checks and copies cost no expression visits. Nested
filters, ordinary calls and pushes share 10,000 visits and 4,096 slots.
One control reaches the first predicate with one slot left. Keeping
both items faults at visit 3,061. Keeping just the first succeeds at
3,065. A faulting second predicate still reports Division when the
first item has already consumed the final slot.

FilterSlots1 reserves two disjoint 48-byte values. The receiver survives
each call above a fresh zero-initialized result. Two 16-byte arguments
and a 16-byte call frame make the extra peak 144 bytes plus the callee
peak, compared separately with receiver evaluation. Source traversal
checks the IR plan, site order, nominal widths and peak. The existing
64 KiB code and stack bounds apply.

With the arguments released, the result occupies stack bytes 0–47
and the receiver 48–95. At step i the length guard precedes a load
at 52 + 4i. At most i previous predicates succeeded. The cursor starts
at zero, increments only after a successful store and is checked
unsigned against i before the write. Thus the write starts at 4 + 4k
for 0 <= k <= i <= 7 and ends no later than byte 35. The last source
load ends at byte 83. No caller-supplied pointer or offset is used.
The full result returns in three registers with unused lanes zero.

The separate assembler uses source capacity and callback identity.
The harness checks ELF structure, assembly bytes, linked symbol bytes
and mutation controls before running trusted fixtures with the ABI
probe. Tests include malformed layouts, padding, type, target, scope,
source rebinding, aliasing, branch selection, overflow, storage and
fuel boundaries. Scalar roots, Int or Bool elements and capacities
1–8 with at least one declaration above three remain required.
No public grammar, ABI, host effects or default compiler behavior changed.

## Linux x64 results

All 93 tests passed without skips, including all 86 previous tests.
34 standalone programs gave 886 interpreter comparisons and 4,828 native
matches. Ten linked programs gave 698 interpreter comparisons and
1,310 native matches. There were 16 separate Sample comparisons.
All 45,812 earlier native records and 332 ModuleFold1 comparisons passed.
sequential.runelle returned false in 17 visits and all 35 direct scalar
executions matched.
