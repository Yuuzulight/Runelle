# ModuleFold1 closed scalar imports for collection reductions

Experimental draft based on #174 at 4069080075599dc13d0d63d131e73bd0763f9195.
Run in a trusted checkout with Node, GNU binutils and cc on Linux x64.

    node --test compiler/experimental/form-*.test.js collections.test.js iterators.test.js data.test.js system.test.js compiler/scalar.test.js generics.test.js traits.test.js modules.test.js compiler/module-profile.test.js
    node compiler/experimental/linux-x64.test.js

## Statistics dependency

The statistics entry imports ascii.isDigit. Its actual implementation
calls bounds.inRange. The test pins both library texts and
examples/statistics/digits.runelle after LF normalization. The bounded
entry uses the same import and plus definition.

    program import ascii.isDigit
    collection Codes(Int,8)
    fn plus(total:Int,v:Int,i:Int)->Int { return add(total,v) }
    fn digitSum(a:Int,c:Int,i:Int)->Int {
      return if isDigit(c){plus(a,sub(c,48),i)}else{a}
    }
    return Codes().push(47).push(48).push(57).push(58).fold(0,digitSum)

The four codes bracket the accepted range. The native scalar result
is 9 after 85 visits. The original interpreter on the same bytes
returns "bytes=4 digits=2 digitSum=9". Only the sum agrees by design.
This new callback combines operations that the example performs in
separate filter, map and fold passes. Their intermediate allocation,
visit counts and fault order differ. The original program is refused
by this experimental profile.

A separate module exports plus directly as the fold callback. Two
values 3 and 6 with seed 1 return 10 in 13 visits. Other cases include
distinct same-named private helpers and an entry-local homonym, a
shared transitive dependency, a call inside another imported call,
Boolean state, empty input and competing faults.

## Binding and independent checks

The private source argument is JSON.stringify([entry, moduleTexts]).
Only an immutable string up to 65,536 code units enters the profile.
No module name is a path. Tests explicitly supply fixed source files.
The ordinary parser checks the unmodified bundle first, including
export visibility, cycles, signatures and unused units. Only classic
program entries starting with imports qualify. The existing closed
scalar linker checks the header with a dummy scalar root and all library
declarations, including unused helpers. It rejects library data,
contracts, constants and generics. Only scalar exports cross modules.
Nominal collection types remain local to the entry.

The lowering walks imports in entry order and dependencies in expression
preorder, emitting each body after its dependencies once by parser
object identity. It retains each entry declaration. Local function
indices and names can collide across units. A digest binds the entry
and sorted exact module texts, including unused helpers. The verifier
checks wire shape and types. Preparation re-lowers the entire bundle
and requires canonical wire equality before evaluation or codegen.

The independent stack audit and assembler use the existing scalar
linker's remapped table. Typed, unevaluated probe calls recover exported
function identities from this second parse. An iterative traversal
orders dependencies and rebinds the fresh entry AST. The tests compare
all resolved instructions and indices, including callback targets.
Probes and dummy roots consume no runtime visits and generate no code.
The original source limits also apply to the probe program, so near-limit
bundles may fail this gate. The fixed native suite checks assembly bytes,
complete ELF, linked symbols and mutations before invoking the ABI probe.

FoldSlots1 still owns each 48-byte collection, with 1–8 Int or Bool
elements and at least one declaration above capacity three. Callback
arguments are accumulator, element and zero-based index. The receiver
precedes the seed, then live elements run in order with no implicit
call visit. Explicit calls pay their normal visits. The original
10,000 visits, 4,096 copy slots and 64 KiB text and stack limits hold.
At most 32 routines including unused library definitions qualify.
The root and accumulator are scalar. No dynamic callback, new syntax,
public ABI, interpreter change or default compiler support.

## Next dependencies

A useful next step is a checked scalar filter producing a fresh owned
collection while preserving the interpreter's storage and callback
order. Each retained item costs one slot after its predicate succeeds.
The complete statistics program also needs map, capacity 16,
Sample elements, a collection inside Batch, the Stats record,
aggregate repeat state, a validated Bytes snapshot and byte operations,
and a bounded string formatter and return convention. These features
must compose with the same visit and allocation counters. This draft
does not qualify those features or make a performance claim.

## Observed Linux x64 run

All 86 tests passed with no skips, including the previous 77 tests,
five new tests and four existing module tests. The 14 new programs
gave 332 interpreter comparisons and 1,834 native matches across
131 fuel settings each. Results included 708 successes, 421 Limit,
241 Division, 231 Overflow, 122 Bounds and 111 Capacity. All 21
source-error controls preserved parser details. All 43,978 earlier
native records, 552 Fold1 interpreter comparisons and 35 direct scalar
executions passed. sequential.runelle still gave false in 17 visits.
