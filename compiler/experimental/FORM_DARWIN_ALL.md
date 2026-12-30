# Standalone Darwin PairInput3 all

This opt-in test extends the private record leaves from #278. Replay with
a native Node 22 and Apple tools on a Mac from the repository root.

    node cli.js check compiler/experimental/variable-all.runelle
    cd compiler/experimental
    node --test --test-name-pattern='Darwin pair|PairFilter8|PairMap8|PairInput Linux objects|PairInput2 indexed map|PairInput3 Win64 all fuel|PairInput3 all rejects' form-darwin-pair.test.js form-win64-pair.test.js form-record-objects.test.js

Use the unchanged hosted predicate from the PairInput3 corpus. The only
other tested binding renames Parcel to Entry and weight to amount. Reuse
the existing compileAll verifier for both CPUs, including the exact signed
reader, receiver, field types, constants, argument order and predicate.
Intel uses a fresh copy of the verified leaf with volatile register moves
and checked Apple encoding directions. Arm64 emits its own instructions.
The ordinary compiler and bootstrap remain unchanged.

The host validates the complete frame and descriptor before calling.
Six visits precede the receiver loop. Copy all rows in order to disjoint
scratch before testing any predicate. Charge 51 visits per row plus two
for a negative weight. Only publish a row once the budget covers it.
No more than eight copies, at offsets 8 through 71, are permitted. Even
empty input owes all six visits and yields true. An inactive row costs
four visits, returns false and never divides. An active row costs nine.
Check fuel before the zero divisor fault. With a fixed numerator of 42,
signed division cannot overflow. Intel uses the equivalent nonzero
unsigned divisor <= 42 test. Arm64 checks zero then performs signed
division and tests positivity. Stop at the first false or fault, leaving
the complete receiver intact. Only low 32 fuel bits count.

The existing independent oracle and 27 frames are shared with the Windows
test. Two nominal bindings, 506 budgets (0 through 503, 9999, 10000) and
two upper-word patterns yield 54,648 expected native records. Compare
every packed outcome, visited count and 80 scratch bytes. Also cross-
assemble the opposite slice and verify it without launching it. A passing
native job qualifies only its own CPU. The focused Intel workflow avoids
duplicating the pending #278 Apple silicon job. Short-circuit any and
standalone weighted fold remain outside this proof.
