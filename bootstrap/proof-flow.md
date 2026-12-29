# Stage B — offline bounded interval certificate checker

This test-only step builds on the exact Stage A proof-trace v1 validation.
The production compiler, raw native emitter, runtime, grammar, strict decoder,
and checksum sources are unchanged. The solver consumes only the structured
scalar IR reconstructed by the existing independent source/trace/native-code
validator. IR nodes retain source spans, semantic expression/local/scope/art/
control IDs, lexical kills, actual guard/call PCs and guard presence. A
disabled, unavailable, oversized or unsupported trace is not eligible.

`proof-flow.js` creates a bounded statement CFG, with entry, declaration,
assignment, expression, condition, scope exit and return nodes. A while's
normal body exit has an explicit backedge to its condition; false exits
go to the continuation. Distinct lexical declaration IDs survive slot reuse,
and loop-local identities are killed before the backedge. Arts are analyzed
independently with full-range unknown parameters.

Abstract states are inclusive signed Int32 intervals for live lexical IDs,
or unreachable bottom. BigInt calculating checked arithmetic endpoints
cannot itself overflow. Literal and read intervals, conservative bitmask
bounds, checked arithmetic normal-return transfer, direct comparison/boolean
edge intersections and lexical scopes are modeled. Every source expression
is traversed in evaluation order. Explicit abort has no normal successor.
Unknown user art calls retain possible normal flow with a full-range return,
and conservatively erase mutable caller facts; no summary assumptions or
terminal inference from calls. Other service/shift values are full range.
Arithmetic that might fault yields a conservative full-range normal-return
interval, never pruning its possible fault. No fuel/depth/IO guards may be
claimed, even when a mathematical loop bound is known.

The solver starts every art entry with no live locals, then uses a monotone
deterministic worklist with hull joins on every reachable incoming edge,
including initial entry and all backedges. A widening after bounded growing
backedge updates expands only changing ends to full signed limits.
Hard node/transfer caps, unsupported transfer or incompatible live sets
fall back to no candidate claims. Guard eligibility is collected only
after convergence, from final states, and only for an actual retained
arithmetic JO that is representable for all abstract normal executions.
Unreachable paths have no eligibility.

`proof-flow-checker.js` is independent of the solver. It revalidates the
exact source, trace and native code, re-creates CFG topology in forward
source order (the solver constructs it backward from continuations), checks
all certificate nodes/edges/entry IDs against that topology, and independently
evaluates every reachable transfer using BigInt Cartesian endpoint arithmetic.
Every possible normal successor must have a certificate interval containing
the transferred state and the exact live identity set. This is a
post-fixpoint check, including every reachable initial and loop backedge.
Disconnected certificate states, malformed signed ranges, missing or extra
edges/states and unverifiable guard candidates are rejected. Candidate list
is compared exactly against the independently eligible retained guard event
IDs, expression/art IDs, op, source span and raw PC from validated trace.
Certificate identity binds exact source, raw bytes and trace event sequence.
A fallback, duplicate, missing or stale candidate is not an eligible proof.
This checker is an offline test qualification, not a production proof API.

Native trace fixtures include the generic runtime-seeded checksum loop
(nonnegative bounded counter and masked accumulator), constant initial
backedge expansion, zero-entry/terminal/limit-exhaustion and nested/multiple
loops, different lexical scopes, unknown calls/get and signed MAX/MIN
later-iteration overflow cases. The checksum has three independently
eligible retained arithmetic guards under the verified invariant; no
guard is changed. Counterexamples keep the potentially overflowing
operation, and unknown/masked facts and forced widening are tested.
Mutations of certificate identity, initial/backedge states, optimistic
bounds, CFG edges, guard PC/op/span/ID/duplicates/missing list, inert raw
guard target and trace records must fail verification. Node/transfer caps
and unavailable trace return no eligibility.

There is **no guard removal, relocation, compaction, runtime solver,
solver-driven native emission or timing claim**. The proof is conditional
on the validated restricted source/IR subset, not arbitrary native code.
Stage C would require separate review, a production-equivalent proof
checker and exact relocation verification, preserving fallback bytes if
anything is unsupported or mismatched.
