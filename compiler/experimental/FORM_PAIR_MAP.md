# PairMap1 record transformations

This private Linux x64 profile extends draft #226 from
78b23b081845fe73dae0704fd62ff74d35cdabfd. The unchanged
[end-offsets example](../../examples/iterators/end-offsets.runelle)
maps spans to integer offsets and checks consecutive ends. The hosted
CLI returns true. The private executable returns true at 35 visits and
Limit at 34. Ordinary native compilation still refuses collections.

## Supported programs

The closed program must contain a map over a collection of nominal
two-field records. Each field is Int or Bool. The static mapper takes
the exact element type and an Int index. It returns either a two-field
record or an Int or Bool matching the destination element declaration.
Omitting the destination retains the source collection type. Even on
an untaken path the declared destination capacity must cover the entire
source capacity. All capacities are 1–8 with at least one wide declaration
of 4–8. A scalar root may use all, at, size, push and ordinary checked
calls and conditionals. The earlier PairFilter1 profile is separate.
Scalar-source map, filter, fold, any, nested fields, dynamic callbacks,
modules and external input remain outside PairMap1.

## Order, ownership and bounds

1. Verify nominal identities and the complete typed callback signatures
   against earlier declarations. Bind canonical IR to the checked source
   and replay the source call graph independently for the stack plan.
   A type-correct substitution of a different mapper fails source binding.
2. Fully evaluate and spill the immutable receiver. Start a separate
   zeroed 80-byte result. Each live index i produces exactly one result,
   including false. Call the mapper with a detached pair and the original
   index, charge one storage slot after successful return and then store.
   A callback fault wins over storage exhaustion at that index.
3. At step i the builder contains i results in order. Check the receiver
   length before reading at 80 + 8 × (i + 1) from the builder base.
   The last possible read occupies bytes 144–151 of the combined 160
   bytes. Displacements from 128 use the longer instruction encoding.
   The destination uses offset 8 × (i + 1), at most 64. Write eight bytes
   for a record or four for a scalar, leaving the high word zero. The
   length header, reserved word and unused lanes retain canonical form.
   PairMap1 always uses five aligned blocks for a collection, including
   scalar destinations. No collection bytes are accepted from a caller.
4. Return the detached result only on completion. A subsequent all walks
   the completed collection until the first false. An empty map invokes
   no callbacks and all returns true. There is no fusion or visit rebate.
   Map needs 160 live collection bytes, 32 argument bytes and 16 call
   frame bytes plus callee peak and any surrounding live slots. The
   example peaks at 224 below the root frame pointer. The independently
   verified 64 KiB stack ceiling remains in force.

## Checks

Run in a trusted checkout with Node, cc and GNU binutils on Linux x64.

    node cli.js check examples/iterators/end-offsets.runelle
    node cli.js run examples/iterators/end-offsets.runelle
    node --test --test-name-pattern=PairMap1 compiler/experimental/form-pair-map.test.js compiler/experimental/form-native.test.js

The 34 fixed programs gave 1,374 interpreter comparisons. Independent AST
assembly, full ELF and linked-symbol byte checks precede ABI-probed calls.
Across 137 budgets per program, 4,658 records matched, including 2,197
successes, 1,672 Limit, 235 Division, 138 Bounds, 166 Capacity, 243
Overflow and seven Storage. The duplicate-alias case returns 54. A
same-layout, distinct nominal transformation returns true. Controls also
cover false outputs, empty and full receivers, all eight offsets, checked
access, padding, storage competition and first-fault order. No timing claim.
