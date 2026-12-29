# Element1 scalar payloads and exhaustive match

Draft on #167 at ad4df0083a2617e96dccad7ed8b29444143da88b.
Reproduce from the repository root on Linux x64 with Node, cc and GNU binutils.

    node --test compiler/experimental/form-*.test.js data.test.js system.test.js compiler/scalar.test.js generics.test.js traits.test.js
    node compiler/experimental/linux-x64.test.js

## Existing source semantics

    system element Rune(Empty,Power:Int,Ready:Bool)
    art cast(x:Rune)->Int{return match(x){Ready(b)->if b {1}else{0},Power(n)->mul(n,10),Empty()->div(1,0)}}
    return cast(generate Rune.Power(25))

This synthetic spell returns 250 in eight expression visits. The parser
in runelle/pure.js assigns zero-based declaration indices and orders
exhaustive arms by index. The interpreter charges the match, evaluates
its subject once, then appends the selected payload to the lexical scope
and visits only that arm. Constructor arguments are eager. A fault during
payload evaluation precedes any arm fault even if the binding is unused.
Neither selecting a tag nor binding a payload adds a visit.

## Private IR and layout

form-ir.elements.lower produces Element1. Each nominal declaration lists
one to four unique variant names paired with null, Int or Bool. A variant
node carries the exact owner, index and zero or one typed child. A match
names its subject owner and carries the subject followed by every arm.
The verifier derives a separate environment for each arm, including
nested bindings. Arms share a result type. Source binding rejects changes
that remain well typed. The model uses frozen tagged values and checks
owner, tag and arity before selecting. Ordinary functions may transport
elements by value. The entry result is always scalar.

ElementSlots1 uses a 16-byte slot. Bytes 0–3 hold an unsigned little-endian
tag and 4–7 a signed Int or canonical 0/1 Bool when present. All unused
bytes are zero. The nominal owner is static. The test-only decoder checks
the expected owner, bounds, padding and Bool on a private copy. Raw bytes
cannot establish type identity. Independent source walks check the plan
and argument and return types against the parser.

compileElement accepts checked source and a matching wire for Linux x64.
The private executable entry takes only fuel. A shifted zero-extended
scalar and a zero-extended tag occupy separate lanes. Dispatch compares
the low lane against each immediate tag before extracting any payload.
The selected binding gets an aligned frame-relative slot below the
current temporaries. Its offset stays fixed across further spills and
calls. The arm releases that slot at its join. There is no indexed jump
or address derived from tag bits. Only validated constructors can create
values. An impossible unmatched tag ends in UD2, an internal invariant
trap outside source semantics. No corrupted native state is executed.

## Evidence and limits

Twenty fixed programs include the data.test.js reordered and nested
matches, same-layout distinct owners, nullary and both scalar payloads,
calls with live outer bindings, signed endpoints, competing faults and
10,000-visit exhaustion. There were 210 source interpreter comparisons,
24 malformed wires rejected, six layout mutations rejected and 44
invalid byte mutations rejected. The separate assembler derives labels
and binding locations from the original AST. The harness checks complete
ELF, code and linked symbol bytes before running through the ABI probe.
At budgets 0 through 128, 9999 and 10000, all 2,620 new records matched
with 1,461 successes, 283 Limit, 502 Division and 374 Overflow.

All 47 targeted tests passed with no skips, including the prior 529
composition comparisons, 20,305 earlier native records and the three
approved spells. The direct Linux scalar suite passed all 35 cases.

Element1 retains 16 declarations, 32 routines plus entry, 16 ordinary
parameters, expanded height 64, 1,024 expression nodes and 10,000 visits.
It excludes form and element payloads, mixed declarations, generics,
traits, repeat, host input and aggregate roots. The repository's
token.runelle returns 5 in the interpreter but requires Word(Span),
which this profile rejects. Supporting that case would require a
checked payload width and child layout within the three remaining
lanes. Other profiles keep their existing bounds. Default compilation
still rejects the fixtures with UnsupportedData. No grammar, public ABI,
application or production change.
