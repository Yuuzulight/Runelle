# Stage 6 integer ranges and updates

`for i in lo..hi { ... }` iterates upward with a unit step and excludes
`hi`. Use `lo..=hi` to include it. Both expressions must have the same
integer type (`i32`, `i64` or `u64`). They run once, left to right, before
binding the read-only loop variable. Assigning to a variable used in the
upper bound does not change the saved bound. The name `in` remains legal
elsewhere. Descending ranges are empty. These are finite ranges with no
execution quota, so a full-width range can still take a very long time.

`continue` steps the nearest loop and `break` leaves it. The inclusive
case tests the last value before incrementing, even on `continue`, so
an endpoint at the integer maximum is safe. The name goes out of scope
at the closing brace.

Mutable integer locals and mutable record fields accept `+=`, `-=`,
`*=`, `/=` and `%=` statements. The old value is saved, the full right
expression runs once and must have exactly the destination type, and
the store follows successful arithmetic. Signed overflow, division by
zero and signed minimum divided or reduced modulo negative one use the
existing arithmetic trap (exit 3). Unsigned arithmetic wraps as before.
Functions using these constructs retain checks by bypassing the linear
range refinement pass until loop-carried values have a control-flow proof.

See [ranges.runelle](../examples/stage6/ergonomics/ranges.runelle). For example,
`for i in 0..3 { i += 1 }` and `let mut n = 0 n += 1u64` are rejected.
Run `node tests/stage6-ranges.js /path/to/rc6 /path/to/runtime-stage6-vheap.o`
on Linux x64 after bootstrapping the current self-host compiler.
