# PairFilter1 stable selection and scalar reduction

Private Linux x64 experiment stacked on #223 at
48c345076b123d4787fe2177f6338dabe802eb40. The unchanged
[visible-width example](../../examples/iterators/visible-width.runelle)
filters hidden tokens and then adds retained widths. The hosted CLI returns
5. The private executable returns 5 in 33 visits and reports Limit at 32.
The program still receives UnsupportedCollection from ordinary native
compilation. No CLI option or new source syntax was added.

## Operation and checks

The profile requires a filter site. Its earlier static predicate receives
the declared record and original Int index and returns Bool. The result
keeps the same collection declaration, capacity and record type. A fold
can consume a collection with a scalar seed and an earlier static callback
taking the accumulator, record and current index. The return and seed
types must match. The verifier checks each typed node and binds the whole
wire to checked source. The independent parser walk checks the order and
offsets of callback sites, argument types and simultaneous live stack size.

* Evaluate the receiver completely before filtering. For each live index
  in ascending order, run the predicate once. A false result skips the
  append. A true result consumes one shared storage slot before copying
  both original fields. A later predicate fault prevents any following
  fold seed or callback from running. No intermediate builder escapes.
* Begin with a zeroed 80-byte builder below a distinct immutable 80-byte
  receiver. On entering step i, the builder holds exactly the passing
  prefix in original order and its count k is at most i. Test receiver
  length before loading. Pair loads use offsets 88 through 144 from the
  builder base, with signed 32-bit displacements from 128 onward.
  After the callback, reload both fields from the receiver. The unsigned
  guard k ≤ i ≤ 7 bounds the store to bytes 8 + 8k through 15 + 8k,
  at most byte 71. Incrementing the count reestablishes the invariant.
  The final result reloads all five registers, including zero padding.
* Evaluate the seed even on an empty result. Fold visits the compacted
  sequence, starting again at index zero. It saves a separate 16-byte
  accumulator before loading each pair, shifting the fixed displacement
  by 16. Receiver and arguments survive callbacks by value. A filter call
  needs 160 bytes for the two collections, 32 for arguments and 16 for
  the frame, plus live outer slots and the callee peak. Fold needs 80,
  48 and 16 respectively. The original example peaks at 208 bytes below
  its root frame pointer. The existing 64 KiB stack ceiling still applies.

## Scope and reproduction

Two ordered Int or Bool fields per nominal record, capacity 1–8 with at
least one declaration of capacity 4–8, scalar roots, no external input,
dynamic callbacks, contracts, generics, modules or nested record fields.
Map, any and all remain outside this profile. PairAny1 stays separate.
No performance claim.

From a trusted checkout with Node, cc and GNU binutils on Linux x64 run

    node cli.js check examples/iterators/visible-width.runelle
    node cli.js run examples/iterators/visible-width.runelle
    node --test --test-name-pattern=PairFilter1 compiler/experimental/form-pair-filter.test.js compiler/experimental/form-native.test.js

The pinned source and 34 further fixed programs gave 1,299 interpreter
comparisons. Independent assembly, ELF and linked-symbol byte checks
precede ABI-probed execution. At 135 budgets per program, 4,725 native
records matched, including 2,018 successes, 1,590 Limit, 236 Bounds,
96 Capacity, 339 Overflow, 441 Division and five Storage. The ordered
control retains original indices 1 and 3 and folds them at 0 and 1,
returning 46. The duplicate-alias case returns 549. One remaining
storage slot permits one survivor, while a second fails at visit 4,098.
