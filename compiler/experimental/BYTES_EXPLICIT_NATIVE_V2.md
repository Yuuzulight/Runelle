# Structured conditional native proof on Linux x64

    node --test compiler/experimental/bytes-explicit-native-v1.test.js

The private compileConditional entry checks [V2 schedules](BYTES_EXPLICIT_V2.md)
against verified Bytes IR before producing any code. It accepts nested scalar
conditionals, including integer comparisons and Boolean results. It cannot
lower repeat or Boolean not. The separate [V1 entry](BYTES_EXPLICIT_NATIVE_V1.md)
keeps its straight-line checker, fixed visit ordinals and pinned text digest.

## Locations at a join

The decoder verifies the exact predicate, edge order, yield identities and
joint result type. No plan supplies offsets or jump addresses. The encoder
emits a conditional jump over the true arm and an unconditional jump from
the true yield over the false arm. On either edge the selected result is
loaded into EAX before control reaches a common store. No instruction can
clobber that value between yield and store. A fault goes straight to the
fault return, bypassing the store.

Each branch saves the current end of the location table after its predicate.
Visit IDs increase monotonically. A definition made inside an arm belongs to
a fresh visit in that arm, even when it aliases a preexisting binding.
Truncating the table at each yield therefore removes exactly the arm-local
locations. Parent expressions reserved earlier are defined only after their
children complete. The merge defines its reserved ID in the enclosing scope.
Nested conditionals follow the same argument with their own saved boundary.
Physical stack slots advance across both arms without reuse, including one
new home at each merge. The 224-home cap applies to the whole static program.
The private validated frame, byte bound check and result ABI are unchanged.

## Fuel on unequal paths

R9D starts at zero and survives signed division. The compiler batches visit
rows across constants, input tokens, bindings and aliases only. None reads
a byte, performs checked arithmetic, changes control or produces an observable
effect. Before each computed operation, branch, yield and final result, the
encoder adds pending visits and checks the total. No charge crosses an edge.
Only code in the selected arm runs. Each completed group leaves the same count
as individual charges. The total cannot wrap because the static V2 expansion
is bounded by 32768 visits and all control edges go forward.

If a group exceeds the remaining budget, the first unavailable visit must
raise Limit before any operation in that group can be observed. The return
reports exactly 10000 visits and the preceding successful reads. Equality
allows the pending operation to run, so a fault on visit 10000 still wins.

## Evidence and limits

The closed test builds a second GNU assembly program by walking the checked
source AST. It validates relocation-free reference text, complete ELF layout
and linked function bytes before running each program. It compares results,
faults, executed visits and reads with explicit replay, and checks the source
interpreter and recursive Bytes oracle. The previous native path supplies a
separately verified 16-byte record for the shared fixtures. Four additional
large call trees exercise the visit boundary independently of that backend.

The corpus includes discarded invalid reads and arithmetic faults, nested
predicates, sibling calls, early argument faults, unequal costs before a
post-join division, and an arm whose visits alone exceed the whole budget.
Two programs call the existing PCM step at index 0 or 127. The full explicit
PCM scan still requires a separately qualified loop backend. No optimizer,
performance result or application-level equivalence is implied.
