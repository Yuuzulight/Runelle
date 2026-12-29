# Bounded repeat in explicit Bytes values

    node --test compiler/experimental/bytes-explicit-v3.test.js

V3 adds structured repeat to the [V2 conditional model](BYTES_EXPLICIT_V2.md).
It consumes verified Bytes V1 wire and produces a private [3, steps, root]
schedule. V1 and V2 retain their previous operation and version gates.
Boolean not remains unsupported. The full pinned #83 source needs no such
operation. This is diagnostic replay only.

## Loop values

Expansion includes the step body once per static repeat site. The verifier
walks the original typed tree independently of the local analysis events.
It derives the step function, exact count and seed IDs, body root, result
type and both control destinations. The schedule cannot specify offsets.

* [loop, id, type, step, [count, seed], acc, index] follows both operands.
  The accumulator slot is -(2 * id + 1) and the index slot is -(2 * id + 2).
  These names are disjoint from nonnegative visit IDs and other loop sites.
  The step has parameters (type, Int) and returns type.
* [next, id, body, index] requires the exact completed body definition and
  the current loop's index. Only this edge can start another iteration.
* [exit, id, type, acc] takes the seed on the zero edge or the last completed
  step result otherwise. The checker drops both slots and all body definitions
  before defining the repeat expression in its parent scope.

The two slots dominate the step body. Parameter uses must match the current
binding, including inside selected arms and inline calls. Each iteration
starts with a fresh value table containing only its accumulator and index.
Nested loops save the enclosing table and restore it on exit. Even where
static IDs recur, a prior iteration's temporary is unavailable.

Initially the accumulator is the seed and the index is zero. If iteration i
succeeds, its body result becomes the next accumulator and the index advances
by one. This establishes by induction that the next step receives the fold
of exactly the first i+1 steps. Failure returns immediately before transfer.

## Ordering and limits

The repeat visit precedes count and seed, which run once in that order.
A failing count suppresses the seed. A failing seed precedes the count range
check. Only counts from 0 through 10000 proceed. Loop control costs no extra
fuel. Each executed body starts with its ordinary visit, so even nested loops
cannot execute more than 10000 visits. The 32768 static visit ceiling counts
each expanded body once. The original snapshot is taken once after validation
and remains private across all iterations.

## Evidence and boundaries

The test pins source and wire hashes. It compares 575 complete #83 runs with
the interpreter, recursive BigInt model, separately owned frame model and a
signed little-endian decision and read-count oracle. Coverage includes every
length from 0 through 256, odd sizes and signed extrema. At 256 bytes, +2
at byte 0 takes 433 visits and two reads. At byte 254 it takes 4116 visits
and 256 reads. A false accumulator still incurs visits in subsequent steps.
Neither case is a language fault.

Five PCM cases and eight early or late Bounds and Division cases use
interpreter-only padding to bracket the last visit. The fault cases use a
separate trusted repeat because the pinned even-length scan stays in bounds.
All 34 general repeat fixtures run on four inputs each, including nested
loops, invalid counts, overflow, zero iterations and tight fuel. The suite
also rejects 25 corrupted plans before input inspection.

Replay accepts the existing raw snapshot inputs. Missing and invalid inputs
are checked against the interpreter. Malformed frame bytes are rejected
separately by the existing frame owner. No frame decoder, emitter, allocator,
application wrapper or timing path is added.
