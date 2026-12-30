# Any1 bounded existential selection

Private opt-in Linux x64 profile based on #203 at
292c81dd6d87c3ee8e9c407767cd07132f695621. The parser already accepts
`.any`. Indexed access was also available in Collection2. This adds
the missing native early-exit operation through `form-ir.any`,
`form-wide-layout.anyLayout` and `form-native.compileAny`.

A synthetic version of the signed sample threshold used by the Mana
silence guard can ask whether a batch contains a sample outside ±1.

    program
    collection Samples(Int,8)
    fn loud(v:Int,i:Int)->Bool { return if lt(v,-1){true}else{lt(1,v)} }
    return Samples().push(-1).push(0).push(1).push(-2).any(loud)

The fixtures test a hit at each index, quiet inputs, signed extremes,
Boolean flags and unrelated index-sensitive predicates. They use
already constructed scalar values. No WAV handling, application code,
external buffers, customer data or end-to-end performance claim.

## Structural argument

1. Canonical IR records Bool result, receiver declaration, earlier
   predicate ordinal and a single receiver expression. Verify the nominal
   receiver, element and index types, Bool result, acyclic dependencies
   and expression limits before matching the entire wire to checked
   source. A type-compatible predicate substitution still fails source
   matching. The independent source walk reconstructs every callback
   site, frame peak and lane order.
2. Evaluate the entire receiver exactly once before calling the predicate.
   Empty starts at length zero. Successful push checks capacity and
   charges storage before extending an owned copy. Calls, parameters
   and selected branches preserve the type and length invariant. No
   caller can supply raw collection storage. Thus length stays between
   zero and declared capacity inclusive.
3. Spill the immutable 48-byte receiver. Test unsigned length against
   each constant index before loading the four-byte lane at 4 + 4 × index.
   For capacity eight the last lane occupies bytes 32 through 35.
   The caller retains the receiver and supplies two separate 16-byte
   argument copies. The live stack bound includes 48 + 32 + 16 bytes
   plus the predicate peak and surrounding live values. The independent
   source plan checks the 64 KiB stack ceiling including entry overhead.
4. On reaching index i, precisely the preceding i predicate bodies
   returned false. A true result jumps to cleanup with that Bool intact.
   Exhaustion produces false, including an empty receiver. A fault exits
   before any later lane. Entering the predicate body adds no synthetic
   call visit. Receiver construction, nested calls and visited predicate
   bodies share the original visit and storage counters.

## Checks and limits

Run from the trusted checkout root with Node, cc and GNU binutils.

    node --test --test-name-pattern='Any1|AnySlots1' compiler/experimental/form-any.test.js compiler/experimental/form-native.test.js
    node --test compiler/experimental/form-*.test.js collections.test.js iterators.test.js data.test.js system.test.js compiler/scalar.test.js generics.test.js traits.test.js modules.test.js compiler/module-profile.test.js
    node compiler/experimental/linux-x64.test.js

The five focused tests cover 30 fixed programs and 806 interpreter
comparisons. An independent AST assembly, full ELF, linked symbol and
ABI probe gate native execution. At 137 budgets per program the 4,110
native matches comprise 1,888 successes, 1,116 Limit, 364 Division,
387 Overflow, 117 Capacity, 234 Bounds and four Storage. The duplicate
receiver reads its old value and returns 129 after 38 visits. A decisive
match at 3,064 visits avoids the next push, which otherwise exhausts
storage at 3,069. The deep callback reaches Limit at 10,000.

Any1 needs a wide declaration (capacity 4–8), permits other capacities
1–8 and accepts only Int or Bool elements and scalar roots. The existing
two-field Span example runs in the interpreter and fails explicit Any1
lowering. Generic callbacks, contracts, modules, external input and
composition with other iterators are outside this profile. Ordinary
compilation keeps UnsupportedCollection. No default selection changes.
