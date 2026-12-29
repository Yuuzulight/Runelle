# Proving repeated checks redundant on explicit V3

    node --test compiler/experimental/bytes-ranges.test.js
    node --test compiler/experimental/*.test.js

This is an opt-in Linux x64 experiment beside the private allocated V3
backend. The original checked emitter remains the baseline. There is no
source-name, hash or PCM pattern match. No public language or ABI change
is required. The input profile is preserved separately in draft #146.

## What a certificate covers

The verified wire and canonical V3 schedule identify every inlined visit
and operation. The certificate records version 1, schedule digest, upper
bounds on visits and reads, and sorted pairs of visit ID and operation.
10001 means the corresponding bound exceeded the budget. Null means no
analysis. Programs without repeat or with more than 2048 expanded rows
receive no omissions. Their emitted bytes must match allocated V3 exactly.
This cutoff limits compilation effort separately from language fuel.

The producer walks explicit schedule rows with a stack of conditional and
repeat summaries. The checker verifies V3 and independently walks the
original typed trees, numbering calls and operands in preorder and using
BigInt arithmetic for all four endpoint pairs. It computes costs recursively
without saturation until the end. Neither the digest nor a claimed range
authorizes a removal. The entire canonical certificate must match the
checker reconstruction, including the site IDs and operation kinds.
Malformed or stale proofs reject before native emission. A lack of provable
facts retains the existing checks.

## Soundness argument

* The private receiver checks the canonical 264-byte frame and calls the
  kernel only on a present snapshot of length 0 through 256. Both analyses
  separately cover all 257 lengths. A length is fixed across reads, calls
  and loop iterations. No payload is sampled. A successful byte can be
  any integer in [0,255]. The input token has no scalar interval.
* Intervals describe successful values. Constants and parameters preserve
  their bounds. Both branches contribute to the convex hull of results,
  even when a predicate could be constant. Calls bind ordered actuals.
  A positive constant divisor is monotone under signed truncation toward
  zero. Other division results widen to all i32. Division checks stay.
  Add, subtract and multiply reach extrema at rectangle corners. If any
  corner escapes i32 the operation stays checked and the result widens
  to all i32. The BigInt verifier independently checks this even for
  products beyond the exact integer range of JS Number.
* For a repeat with count upper bound H, a successful iteration has
  0 <= i < max(0,min(10000,H)). The count check remains after count and
  seed, including invalid counts. If this maximum is zero, that body
  cannot execute at that length. A positive overestimate can only weaken
  the proof. The step accumulator and repeat result use the entire scalar
  type, so no iteration assumes the seed or a stale previous value.
  Nested loops receive the same rule with their own bindings.
* A loop arithmetic check is removable only when every possible length
  reaching that body proves its full result interval fits. A byte check
  additionally requires both index endpoints inside [0,length). The encoder
  still evaluates the index and performs the original individual load
  and read increment. No reads merge or cross a conditional or fuel edge.
  For example, with count floor(length/3), index 3*i+2 is safe at every
  reached iteration. The adjacent index 3*i+3 retains the bounds check.
* Charge one per visit. Add ordered child costs, the predicate plus the
  maximum arm cost, and count plus seed plus the maximum trip count times
  the body cost. The repeat node has its own visit as usual. Successful
  reads use the same recurrence with one per byte. A fault can truncate
  the execution, so these bounds cover every reachable prefix. Invalid
  counts execute no steps. All charges are nonnegative. Only if the entire
  program's visit bound is at most 10000 can the encoder remove exhaustion
  comparisons. It retains every counter addition. Otherwise all fuel
  checks stay, including those immediately before already-proven loads.
  Count-range Limit, Division and other unproved faults retain their order.

The proof relies on the existing exclusive snapshot, entry fuel of zero
visits used, checked allocation, exact structured control and one-shot
kernel entry. Reusing a proof with a variable initial budget, changed
input limit, mutable input or a different step convention is outside it.

## Native evidence

The assembly oracle walks the checked source AST and consumes the verified
omission set as a constraint. It never uses the direct encoder's bytes or
branch destinations. GNU as text, full object layout and linked symbols
are checked before execution. Previous allocated V3 supplies the native
differential record. The explicit interpreter, recursive model and signed
PCM oracle remain independent outcome controls.

For the pinned inner scalar program, the static bounds are 4372 visits and
256 reads. The all-minus-one 256-byte snapshot reaches both. Disassembly
of the two objects shows the following static counts.

| Item | Allocated | With proof |
|---|---:|---:|
| Text bytes | 1106 | 767 |
| Fuel additions | 21 | 21 |
| Exhaustion comparisons | 21 | 0 |
| Byte bounds comparisons | 2 | 0 |
| Individual loads and read increments | 2 each | 2 each |
| Signed overflow branches | 9 | 1 |
| Signed division instructions | 2 | 2 |

No timing follows from code size. The 17 additional fixtures cover safe
and off-by-one strides, negative indices, carried values, changing branches,
overflow, division, count and seed fault order, nesting and the last
permitted visit. Separate corruption tests change the digest, visit or
read bounds, operations, IDs, schedule and wire.

## Qualification and timing

All 69 experimental tests passed on Linux x64 with zero skips. The prior
allocated run retained 130 programs, 2,254 paired records and 1,820 malformed
rejections. The new run covered 56 programs with 1,236 present calls
(383 faults), 56 missing records and 784 malformed rejections. All 1,292
paired records matched and 577 also matched the specialized PCM kernel.
The WAV entry point passed 76 synthetic decisions (10 positive, 65,754
reached frames, 2,099 batches) and four additional cross-batch checks.

From compiler/experimental/wav-witness with the pinned external Mana blob
12a4ea94cb5407d5a2028177e145bb059a38d71c, run

    taskset -c 2 node run.js --range < whisper-guards.js
    taskset -c 2 node run.js --range-confirm < whisper-guards.js

AMD EPYC 9V74, Linux 6.18.64, Node 24.22.3, GCC 14.2.0, binutils 2.44.
Both runs verify correctness first. Each six-round block shuffles all
permutations of Mana (0), allocated compact (1) and ranged compact (2).
Raw allocated (3) and ranged (4) follow in their relative wrapper order.
Raw timings cover 65,536 kernel calls on already validated owned frames
with checksum. The whole guard includes header checks and for Runelle
includes snapshot preparation, transport and compact result. No audio
I/O, decoding or application is timed. Each WAV has 8,192 payload bytes.
Early and late place a loud sample at offsets 0 and 8,190 respectively.
Early reaches one kernel invocation, quiet and late reach 32.

The six-pair trial (range-quick.csv) improved raw time in all 18 pairs,
warranting one confirmation (range-confirm.csv). Below are confirmation
medians in ns per call or ns per WAV, with median within-pair ratios and
wins out of 12. Ratios are computed before summarizing.

| Case | Raw old → new | Raw ratio (wins) | WAV old → new | WAV ratio (wins) | Mana WAV | New / Mana |
|---|---:|---:|---:|---:|---:|---:|
| Quiet | 870 → 689 | 0.816 (11) | 31262 → 24999 | 0.850 (10) | 11853 | 2.167 |
| Early | 214 → 187 | 0.897 (8) | 1226 → 1289 | 1.043 (6) | 443 | 2.760 |
| Late | 840 → 666 | 0.743 (11) | 28980 → 23832 | 0.887 (9) | 8283 | 2.917 |

The quiet and late improvements are local to this host and synthetic
corpus. Variability is substantial and early wrapper results are mixed.
Mana won every wrapper pair. The experiment leaves each original scalar
visit charge, byte read and repeat iteration intact. It provides no basis
for a production switch or for bypassing the private frame contract.
