# Checked weighted fold on the private Darwin record ABI

On native macOS with Apple tools and Node 22, run from the repository root

    node cli.js check compiler/experimental/variable-input.runelle
    cd compiler/experimental
    node --test --test-name-pattern='Darwin pair|PairFilter8|PairMap8|PairInput Linux objects|PairInput2 indexed map|PairInput3 Win64 all fuel|PairInput3 all rejects' form-darwin-pair.test.js form-win64-pair.test.js form-record-objects.test.js

This test invokes the ordinary CLI interpreter with 24 fixed synthetic
logical Bytes payloads. Native execution uses the separate private probe.
Only the original checked PairInput3 weighted fold and its nominal rename
are exercised. The existing verifier checks the entire source and wire,
including the signed reader, builder, field identities and fold callback.
The frame cannot choose an operation. No public native entry is added.

The eager receiver is identical to the one in FORM_DARWIN_ALL.md. Charge
six initial visits, then 51 for each nonnegative and 53 for each negative
weight before publishing the row to scratch. The only reads during fold
are from published records. The zero seed costs one visit even on empty
input. An inactive row costs four and leaves the accumulator unchanged.
An active row costs nine. Check the budget before computing the checked
signed weight plus original index, then check the addition of that result
to the running total. Both additions fail at the same visit count within
one callback. No reassociation, speculative later callback or partial
scalar return is permitted. The worst case is 503 visits.

For active weights -1 and INT_MAX, the second inner sum overflows despite
the preceding negative accumulator. For INT_MAX, 0 and INT_MIN the third
row is fully constructed before the second outer sum fails at visit 180.
A budget of 179 reports Limit. The last weight cannot rescue the sum.
Eight active weights of -1 reach the maximum and return 20.

The unchanged C caller validates and owns the frame, keeps scratch
disjoint and checks guards. Compare the entire packed return and 80 scratch
bytes against the existing independent reference. Two nominal bindings,
24 frames, 506 budgets and two upper-word patterns yield 48,576 fold
records. Require complete assembler object agreement and verify signed
linked bytes before launching either trusted image. The focused workflow
uses only Intel and cross-assembles arm64 without launching it. Apple
silicon runtime needs its own native result. The earlier map, filter,
all and frozen object gates remain in place. Standalone any is excluded.
