# Lifetime1 — borrowing immutable arguments across static calls

This is a private executable **model** over ModuleText1 on #185
(`4305c92c58974ae504245b48b45c0915206ded61`). The compiler still uses
DirectTextSlots1. No interpreter, emitted code, default, ABI or input
contract changes. The diagnostic in #186 counted 4,608 aligned argument
loads across 256 calls to readNext. That justified modeling ownership at
the call boundary. Instruction operands alone cannot establish a speedup.
The rejected projection patch is absent.

From the repository root run

    node --test compiler/experimental/form-lifetime.test.js
    node compiler/experimental/stats-bench/run.js --direct --check

The second command requires the existing Linux x64 build tools and Rust.
It checks the baseline only. The model accepts the checked source bundle,
its exact wire and a canonical plan, plus a private 264-byte input frame.
It never interprets numeric input as a reference. All program output is
an ordinary text result or a fault with the spent visit count.

## Ownership contract

* DirectTextSlots1 validation binds the source, module identities, wire,
  signatures, earlier-only calls, capacity and representation. The plan
  carries the digest, ABI, argument types, frame and chain sizes, and
  expression records in preorder. Each record names the operation, type,
  destination, static callee and optional index and staging slots. The
  independent module resolver rebuilds the schedule in 16-byte blocks
  from checked source functions. Exact canonical equality rejects changes
  even to unreachable code. A plan cannot replace the underlying wire.
* Each activation reserves a 16-byte linkage header and 16 bytes per
  borrowed binding, then disjoint virtual storage for each owned
  expression, including both arms. Scalars and small forms occupy 16
  bytes, collections and text 80, and collection-bearing records 96.
  The VM represents descriptors by internal identities and payloads by
  recursively immutable values. These are logical sizes, excluding JS
  runtime overhead. A descriptor identifies a generation and type,
  optionally a packed lane. No raw addresses cross a call.
* Calls evaluate children left to right. A parameter visit returns its
  original binding. Even a forwarded binding must resolve to a live
  ancestor. A new activation can only allocate or retire its own slots.
  Reads check reference identity against the live generation. Two
  arguments may read one owner. The return value is copied before
  teardown, including direct parameter returns. No borrowed token or
  mutable builder escapes. Faults unwind each activation in a finally
  block. Each invocation starts with a new stack and budgets.
* A filter, map or fold pins its receiver. Element i is a read-only
  four-byte projection at 4 + 4i in the 80-byte owner with the exact
  element type. The runtime checks length, capacity, generation and
  extent. The loop holds the index through the callback. Filter and map
  construct a private sequence in the reserved destination, stage the
  callback result separately and charge storage before appending.
* Fold and repeat borrow their initial seed. For each successful callback
  they install a detached result alternately in staging and destination,
  then retire the prior iteration's generation. They never retire the
  seed. At zero or odd counts they copy the final state into the
  destination. By induction the callback can always read the complete
  old value until it returns, and a fault publishes no state.
* The VM assumes all transient data registers are clobbered at every call.
  All surviving values reside in virtual slots or immutable input. Fuel
  and storage are shared ordered effects. Neither rolls back. A call adds
  no visit beyond the source expression and entered body. A conditional
  visits only its selected arm, byte access follows its checked index,
  and output bytes are charged atomically after formatting arguments.
  The original limits remain 10,000 visits, 4,096 stored elements and
  256 input bytes.
* Earlier-only targets bound the simultaneous chain by the complete
  caller frame plus the maximum callee chain. Repeated calls release the
  callee frame before the next iteration. The audit and runtime cap that
  sum plus 40 conservative wrapper bytes at 65,536. The complete statistics
  program has a peak of 1,840 virtual bytes before that allowance.

## Evidence and next gate

The tests use the complete unchanged statistics source and both imported
units. The independent schedule derives block, tail, digit, short-circuit,
map, fold and reporting events from the source and the checked C control's
visit counts. Across 11 buffers, 330 cutoffs check every event prefix and
the #185 result including spent visits. The 35-byte ramp returns
`bytes=35 digits=23 digitSum=93` at 1,244 visits. The 256 nines return
`bytes=256 digits=256 digitSum=2304` at 9,210 visits, with 273 wide
argument borrows, 768 lane bindings and 1,408 storage units left.
These counts describe the VM only.

There are 1,389 additional comparisons with fuel-padded interpreter calls
and the original IR, plus explicit storage exhaustion, 10,000-visit
exhaustion and callback overflow controls. Invalid schedules, frame
overlap, descriptor/header writes, forged or expired handles, stale lanes,
callee retirement of caller state and frame reuse are rejected.

The native emitter currently assigns one fixed RBP-relative by-value
offset per parameter and reloads whole aligned blocks into XMM registers.
A forwarded ancestor slot can be at different depths across call sites.
A packed four-byte lane cannot be loaded as a padded 16-byte parameter.
The next gate is a checked translation from binding origins to bounded
frame-relative displacements, including lane-specific loads, forwarded
bindings, and nonoverlapping return transfers before teardown. Both the
emitter and independent source assembler must account for that translation,
stack peaks, alignment, clobbers, shared budget registers and fault unwind.
There is no native Lifetime1 object, linked-symbol qualification or timing
claim in this draft.
