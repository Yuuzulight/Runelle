# Structured conditionals for explicit Bytes values

    node --test compiler/experimental/bytes-explicit-v{1,2}.test.js

This private analysis accepts the same verified Bytes V1 trees as the
[straight-line profile](BYTES_EXPLICIT_V1.md) plus typed if expressions.
The two entry points share an implementation and require distinct plan
versions. V2 encodes [2, steps, root]. Every function and both arms must
be supported, including unreachable code. Repeat and Boolean not remain
outside this subset. The 32768 static visit and 4 MiB canonical plan limits
include discarded arms. The interpreter budget applies only to executed visits.

## Control and dominance

Expansion consumes local lifetime events. The independent checker consumes
the original verified expression tree and supplied rows together. It checks
one exact root, fresh preorder visit IDs, ordered bindings and definitions
and complete consumption. It derives all destinations internally.

* After the if visit and its predicate subtree, ["branch", id, predicate]
  falls through on true and jumps to the second arm on false.
* Each arm ends with ["yield", id, edge, result]. Edge 0 is true and edge
  1 is false. The result must be the exact defined root of that arm.
* Both yields jump directly to ["merge", id, type]. This defines the if
  result using the selected value. No instruction runs between yield and
  merge, so nested expressions finish their own transfers before an outer
  yield uses the same temporary.

The checker saves the set of dominating definitions after the predicate.
It checks each arm starting with that same set and removes all definitions
added within the arm after checking its yield. IDs stay globally unique.
Only the merge extends that set with the conditional result. Thus by nesting,
every checked use has a definition on every path reaching it. Exact operand
identity also excludes stale substitutions of the same type. No input plan
can provide a jump offset or choose a different binding.

## Execution and evidence

Replay checks the plan before taking one owned snapshot. As in V1, a visit
charges before any children and fails at the first unavailable unit.
Arguments finish left to right before binding, even when unused. By induction
on expressions the predicate either faults immediately or selects exactly
one subtree. The selected subtree either faults before transfer or supplies
its result once. Control rows add no charges, reads or arithmetic. This
preserves the first fault and visit prefix even if the discarded subtree
alone would exceed the budget.

The suite compares 16 newly accepted general cases, 72 calls using the
pinned #83 decode, nearZero and step bodies, and 24 additional cases with
the source interpreter and Bytes IR model. Interpreter-only padding burns
a known budget before each expression and checks its exact boundary and
one fewer visit. Five larger cases include Division at visit 10000 and
Limit before the same operation one visit later. Other checks cover 224
straight-line comparisons with V1, 35 excluded repeat fixtures, 27 corrupt
plans, invalid snapshots and unsupported dead code.

## Next reuse boundary

The successful low and high byte actuals dominate decode's sign test and
both arms. A future allocator can compute last uses separately on each
edge, retaining those actuals while still charging each parameter visit.
Only the selected result can occupy a common location after the join.
Moving a load above step's enabled check could turn a false result into
Bounds. Moving arithmetic before a charge could replace Limit with Overflow.
Loop-carried index and accumulator identities still need separate validation
before modeling the full scan. This work changes no emitter and measures
neither machine performance nor WAV guard behavior.
