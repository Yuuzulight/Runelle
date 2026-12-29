# Explicit values for straight-line Bytes V1 calls

    node --test compiler/experimental/bytes-explicit-v1.test.js

This is a private diagnostic model. The emitter and production compiler
do not consume it. The only input to expansion is the existing canonical
Bytes V1 wire. The accepted subset contains Int and Bool literals, parameter
reads, input, length, byte, checked add/sub/mul/div, eq, lt and backward
scalar calls. Every function is checked, including dead bodies. Branches,
repeat and not are rejected. In particular, this representation cannot
execute the whole #83 PCM program.

## Schedule and independent verification

expand(wire) translates the local analysis events into canonical JSON
[1, steps, root]. IDs are dense in visit order. A parent normally has a
smaller ID than its children but is defined later. Numeric ID order alone
cannot prove dominance.

* ["visit", id] reserves an ID and charges one fuel unit before children.
* ["bind", id, callee, actuals] follows all arguments in source order,
  even unused arguments. Each invocation has fresh IDs. A parameter
  definition reads the corresponding actual without rerunning its producer.
* [op, id, type, operand, uses] defines a value once. The operand retains
  the original literal, parameter or function index, or null. Call defines
  a copy of the returned body value. Binding and copying add no visits.

check(wire, plan) verifies the original IR and independently walks its
trees, consuming the supplied steps without calling the analysis or producer.
It checks exact opcode, type, operand, visit number, argument position,
callee and binding, and requires every referenced result to be defined
earlier in this same sequence. Since there is one path, definition before
use is dominance. Exact expected IDs prevent a different dominating value
of the right type from being substituted. Repeated reads of an actual
are legal. Replacing a second occurrence with an earlier definition is
not. A final root and whole-input check rejects extra or missing rows.
The cap of 32768 expanded visits and 4 MiB canonical ASCII JSON bounds
call duplication separately from the language budget. Expansion rejection
is a diagnostic, never a language Limit.

replay(wire, plan, input) validates both representations before taking the
existing exclusive input snapshot. The plan contains no address. Input
values stay internal. At the first failing row replay returns the language
fault and the completed visit and read counts. At 10000 visits the next
visit fails before any work. Application order preserves checked arithmetic,
signed bounds, division by zero and INT_MIN/-1. Only successful loads
increment the read count. Input protocol faults still throw before visits.

## Evidence

The tests cover 56 of the 95 general fixtures on eight inputs each, reject
39 excluded programs, and compare 45 isolated PCM cases. These use exact
IR subtrees for the two byte indexes, sign predicate and two arithmetic
arms, including the original index parameter position. The test exercises
each arm independently. It makes no assumption that both would run together.
Additional cases check repeated calls, unused arguments and opposing faults.

The unmodified interpreter returns a result or throws without exposing a
fuel counter. The test wraps each small expression as the second argument
of a helper. Its first argument burns a known number of visits via repeat
outside the new representation. Four fixed visits precede the expression,
plus one per iteration. Only success pays one final parameter visit. At
the inferred exact budget the result or first fault must match. One fewer
available visit must raise Limit. This brackets the count independently.
Separate straight-line call trees exercise 9999, 10000 and 10001 visits.
The original BigInt model checks successful counters and signed arithmetic.

## Next PCM boundary

The grouped direct backend already inlines calls. It writes a left operand
to a fixed stack slot because evaluating the right operand can overwrite
EAX and ECX. It also gives every argument a home, with no last-use decision.
The measured 59 static stack references include loop state and parameter
homes. They are not all avoidable spills.

The next analysis step is to represent decode's condition and its two
edge-specific yields. Bind lo and hi once after both ordered loads, then
reuse those actual IDs for the sign test and selected arithmetic arm,
while retaining every parameter visit. Require the incoming definition to
dominate the use on every path and check the join separately. Never hoist
a byte load or a checked multiply across a fault or fuel boundary. Later,
explicit loop-carried state must separate each iteration's i and accumulator.
Only after differential replay of these paths should allocation be proposed.
No machine-code or performance result follows from this model.
