# Darwin record compatibility review

From the repository root on a native Mac with Node 22 and Apple tools run

    node cli.js check compiler/experimental/variable-any.runelle
    cd compiler/experimental
    node --test --test-name-pattern='Darwin pair|PairFilter8|PairMap8|PairInput Linux objects|PairInput2 indexed map|PairInput3 Win64 all fuel|PairInput3 all rejects' form-darwin-pair.test.js form-win64-pair.test.js form-record-objects.test.js

The CLI runs the hosted interpreter. The separate native proof uses guarded
synthetic data and the private probe. Require a complete object comparison,
linked symbol and signature verification, and the native counts below on
the named CPU. An opposite-slice comparison supplies only offline evidence.

| Operation | Source file stem | Checked profile | Scratch on completion | Expected native records |
|---|---|---|---|---:|
| Indexed map and sum | variable-map | PairMap8 | scores | 35,020 |
| Stable filter and sum | variable-filter | PairFilter8 | retained records | 51,744 |
| Universal predicate | variable-all | PairInput3 | receiver | 54,648 |
| Weighted fold | variable-input | PairInput3 | receiver | 48,576 |
| Existential predicate | variable-any | PairAny8 | receiver | 60,600 |

## Existential predicate

The original PairInput3 compiler still refuses any. Its existing Linux
PairAny1 counterpart only covers closed collections without runtime input.
PairAny8 reuses the checked reader, constructor, repeat and predicate shape
from PairFilter8, with a Boolean root and no total callback. Both Darwin
emitters bind the exact source and reject other operation wires. Intel
uses a direct Darwin leaf. Arm64 shares the eager builder and indexed
checked addition with weighted fold, without visiting a seed.

Build every row, in order, before testing any row. Six initial visits
include the empty receiver. Each signed weight costs 51 visits plus two
for negative values. Publish the full eight-byte row and advance the
private length only after paying. As in all, a construction failure
leaves a completed prefix. Storage for persistent pushes costs at most
36 reference slots. After construction an inactive row costs four visits
and skips arithmetic. An active row costs nine. Check the signed addition
of weight and original index for overflow before testing positivity.
Return true immediately on the first positive score. Empty input and
exhaustion of the predicate sequence return false. The maximum is 502
visits. With active weights 1 and INT_MAX the first match at visit 117
suppresses a later overflow. With -1 and INT_MAX, 127 visits yield Limit
and 128 yield Overflow. All rows have already been built in both cases.

Two bindings, 30 frames, 505 budgets (0 through 502, 9999 and 10000) and
two upper-word fuel patterns give the expected native count. The direct
BigInt oracle checks all 88 result and scratch bytes. The ordinary CLI
runs the original source on all 30 payloads. Fuel padding checks hosted
results at completion and one visit earlier.

## Compatibility and consolidation

All five original Parcel declarations yield the same 264-byte owned
frame, including the full ordered descriptor. Tests admit those bytes
across all five consumers and reject each alternate identity, even
same-width renames. Validate exact length, count, padding and Bool
canonicality before invoking a leaf. Row i starts at 12+8i. Scratch slot i
starts at 8+8i and ends by byte 71. No stack address or callback is
derived from data. Only the low 32 fuel bits count. Scalar, visits and
fault remain at bits 0, 32 and 48. Scratch is private and operation
specific. Never pass the scratch of one stage as a transport frame.

The shared test matrix controls source, codec, oracle, budgets and pins
outside the transport. The Intel adapters for earlier operations still
depend on checked x64 instruction boundaries. Keep their frozen bytes
and the independent assembler tests during any future refactoring.
Unifying the two checked IR families needs separate evidence for typed
root selection, receiver ownership and publication on partial failure.
No common callback API, cross-platform runtime any, or public native
support is implied. The focused job schedules only Intel. Apple silicon
remains offline until a native run is available.
