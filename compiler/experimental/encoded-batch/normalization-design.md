# Moving chart selection across the Runelle boundary

**Recommendation.** Keep #149. Next, specify one private, versioned input
containing up to four immutable text candidates and one reusable pure operation
that checks canonical base64 and reports a decoded length and bounded prefix.
Move the entire chart selection pass behind one invocation, including accounting
for accepted bytes. Leave result construction, files and tables in the caller
for this milestone. This is a design and a tested set of constraints. There is
no new language feature, native entry point, performance result or migration.

An array of four decoded headers alone would still require the host to validate
and decode every chart. A larger Bytes limit alone would neither encode record
boundaries nor provide sufficient scan fuel. The proposed boundary removes
per-chart JS frame creation and calls. It cannot eliminate the cost of reading
and snapshotting the original text. That cost must be measured.

## Baseline and evidence

* Runelle draft #149, head 34cd0e2def8754f4b7cd0fef48a3419ba4187225,
  checked-out equivalent tree f4f72621e70f1542b8d9aaad36a6d43e0c4e3a66.
  Separate local diagnostic 15cf4675cd94d8a4d5a7f4f5408d3ffb367ef8dc
  remains off this branch. Its six rounds found JS frame preparation around
  4.65–5.03 µs per decoded chart and hot Runelle native calls around 39–42 ns.
  Those overlapping diagnostic probes do not predict new wrapper throughput.
* Mana 1073c9f455085d68dda9c6ab02a371c5208cfbaa,
  node-bot/tools/analysis-results.js, blob eac598eede149a15e58829bfeca6eb83fe47799a,
  normalizeAnalysisOutputs. Callers include analysis-sandbox.js line 111
  and chat-reply.js line 1872. The complete original module stays external.
* The existing chart.runelle checks a decoded prefix only. Its host still
  chooses data or dataUrl, checks and decodes base64, tracks used bytes
  and builds every output. No new benchmark was run.

## Current dependencies and gaps

| Surface | What can be reused | Missing piece |
|---|---|---|
| runelle/pure.js and modules.js | Explicit supplied libraries, scalar exports, private aggregates, one shared 10,000-visit budget and 4,096 collection slots | Only one input Bytes up to 256 bytes. Library code cannot own the entry input. The 4,096-byte text budget is unsuitable for arbitrary payloads. |
| Separate closed scalar module draft #101 at a5c5cf0fff5e3f5f4b2e577d5092e05c9f760278 | Checked graph, postorder function identities and scalar helpers | Excludes Bytes, strings and aggregates. It is a sibling, not a dependency of #149. Importing it would not solve transport. |
| TYPED_IR.md version 1 | Explicit charges, typed scalar definitions and lazy arms | Int and Bool only. The richer compiler/opt/ir.js tree evaluator accepts a supplied snapshot and handles records, but supplies no validated external record ABI for this backend. |
| compiler/experimental/bytes-ir-v1.js and explicit V3 | Checked i32, calls, structured branches and bounded repeat, ordered visits and read counts | Only literal input tokens as length/byte operands. Scalar parameters and returns. No typed descriptor, slice lifetime or optional result projection. New operations fail validation. |
| bytes-frame-v1.js and #149 host.c | Private exclusive copy, validation before kernel, canonical padding | Exactly 264 bytes with signed missing marker. The chart host restricts present prefixes to 0–24. No batch of original strings or large backing storage. |

## Smallest proposed boundary

1. **Capture once.** Constrain the first witness to ordinary parsed JSON data
   without getters, proxies, inherited fields or concurrent changes. The
   trusted caller passes the first four chart slots together, retaining their
   original positions, including invalid entries. Ignore later slots, even
   when an earlier one fails. Normalize non-array input to zero slots.
   Project the selected immutable string reference for each slot in order
   using data when non-nullish. Only otherwise try the exact, case-sensitive
   prefix data:image/png;base64, on a primitive dataUrl string. An empty,
   false or non-string non-nullish data value suppresses fallback. Use an
   offset into the selected string for a URL, avoiding a JS substring copy.
   Perform no per-chart base64 decoding, Buffer construction or native call.
   Preserve those same captured values for output materialization. Do not
   reread mutable object fields after the call.
2. **Own the data.** One private synchronous receiver bounds the selected
   suffixes by their actual UTF-16 lengths before allocating. An absent,
   ill-typed or over-342,000-unit suffix becomes a rejected slot with no
   payload. Empty remains present. Copy valid-size code units verbatim to
   an exclusive bounded arena in source order. A simple first version uses
   at most 1,368,000 units or 2,736,000 payload bytes plus fixed metadata.
   Reserve off-stack, release on every exit, and charge allocation separately.
   Preserve non-ASCII units for rejection. Never truncate to low bytes.
   Use an internal count and four tagged descriptors with monotonically
   packed spans derived by the receiver. Check length against remaining
   capacity before addition. No externally writable aliases, addresses,
   external offsets, arbitrary JS coercion or executable data. No descriptor
   escapes. A prefix-only arena would be insufficient for tail validation.
3. **Reusable operation.** On a present, owned span, summarize standard
   canonical base64 with a compile-time prefix cap K in 0–256. Return
   Invalid or Valid(decodedLength, prefix). Prefix length is min(K,
   decodedLength), with inaccessible zero padding. The chart uses K=24.
   Files could later use K=0. Require length divisible by four, the standard
   ASCII alphabet, zero to two terminal equals signs in legal positions and
   zero unused bits (low four bits of sextet two with two pads, low two bits
   of sextet three with one pad). Reject whitespace and alternate alphabets.
   Empty is Valid(0,empty). Check every quartet of every accepted span,
   including all bytes after the prefix. For valid inputs the length is
   3 times the quartet count minus padding, at most 256,500. This models
   Node's decode and exact re-encode test on this domain. The application
   limit of 256,000 stays outside the generic operation. No decoded tail
   needs to survive. Verify independently against the original round trip.
4. **Select in order.** Skip invalid summaries. Apply per-file and remaining
   shared byte caps before the header predicate. Apply the existing signature,
   ignored bytes 8–11, Node ASCII high-bit masking of IHDR and unsigned
   dimensions exactly. Commit a slot only on success. Four accepted charts
   can exactly fill 1,024,000 bytes. No rejected chart consumes budget.
   Retain the four-bit acceptance mask and used byte count. A test-only
   scalar result can encode 16 × used + mask, bounded by 16,384,015.
   Decode only after successful completion. Materialize accepted entries in
   input order from original selected strings with the original name and URL
   prefix. Pass used into the existing files pass. This scalar encoding is
   private and chart-specific. The span and summary operation are reusable.
5. **IR proof first.** Require a distinct private profile and canonical
   schema. Bind the input to the invocation, give each summary a fresh typed
   ID and allow projections only under a dominating valid arm. Reject stale
   handles, unknown versions, invalid caps, cross-arm uses, uninitialized
   slots and forged spans. Reuse header logic only after separately proving
   length and byte operations relative to the selected prefix. Existing
   single-input range certificates, register plans and static byte counts
   cannot authorize this. Keep the original emitter, wire and CLI unchanged.

## Error order and accounting that must be established

Check program, graph and IR before input. Malformed transport, ownership
failure or insufficient storage must prevent execution. Domain-invalid
chart data is a skipped item, never a language fault. Keep the 10,000 scalar
visit convention, count each new operation before its operands, evaluate
operands left to right and charge only selected branches. Do not silently
allow an unlimited scan under one visit. One candidate rule for the new
profile is a separate deterministic text-work budget of 1,368,000 units.
Charge one unit immediately before reading each code unit, left to right,
with no re-read or cursor advance on exhaustion. Check length divisibility
before scanning. Reject at the first impossible quartet or character. Resolve
padding and unused bits at quartet completion. A truncated prefix must not
short-circuit tail checks. For each accepted decoded prefix count subsequent
scalar byte reads separately as today. Exhaustion raises Limit before the
next affected read. Preserve the first language fault, discard partial output
and do not submit subsequent slots. Initial snapshot copying is bounded
transport work, separate from semantic reads.

These proposed rules require independent resource approval and tests.
A maximal input has 342,000 quartets across four slots. Even one existing
visit per quartet exceeds the scalar limit. Splitting a call and resetting
fuel changes behavior. An explicit budget or a separately justified cost
model, checked large snapshot transport and dominance-checked summary
projections are prerequisites. The current single Bytes ABI provides none
of these together. This is why a narrow executable prototype was deferred.

## Remaining application work

* Files take the first eight slots. Preserve the exact ASCII filename
  grammar, 120-character limit, ending and device-name exclusions, and
  case-insensitive deduplication. Reserve names only after successful
  decoding and budget checks. Empty canonical files cost zero and can pass
  even after all bytes are used. A shared input for charts plus files would
  require independently budgeting up to 4,104,000 encoded units, including
  invalid or ultimately rejected entries.
* Tables take the first four slots with 1–8 columns. Slice the first 20
  rows before filtering arity. Replace C0 controls and DEL with spaces,
  coerce non-strings to empty, truncate at 256 UTF-16 code units even
  across surrogate pairs. Apply a separate 10,000-unit cumulative cap
  atomically per table. This requires bounded ragged records and JS-compatible
  UTF-16 operations. The existing UTF-8 text budget does not suffice.
* Full object assembly, strings, property semantics for arbitrary JS
  objects, JSON parsing and application I/O remain outside this proposal.
  No application-level equivalence or speedup is established.

## Acceptance gates for a future implementation

* Compare the independent decoder model with pinned Node round trips at
  all padding forms and invalid tail positions, lengths 0, 23, 24, 25,
  256,000 and 256,001 decoded bytes, and encoded limits ±1. Include high
  Unicode, invalid low pad bits, empty vs missing, duplicate slots, malformed
  descriptors, mutation, detached/shared inputs and first-fault competition.
  Replay tight scalar and scan budgets immediately before, at and after
  every reachable fault boundary. Verify an over-budget scan cannot inspect
  a later slot. Require prior compiler gates and independent assembled,
  object and linked-symbol validation before native execution.
* Require exact ordered output equality with the original normalizer for all
  502 existing cases, all 496 prefix and counter records through the unchanged
  predicate, and new cross-slot, URL, file collision, shared-budget and
  UTF-16 controls. Check one invocation per nonempty chart group, zero
  per-chart frames or JS decodes, and bounded peak allocation including
  output construction. Keep original frame rejection and ownership controls.
* Suggested decision threshold for later trials only. Time complete
  normalization including capture, validation, all copies, invalid slots,
  result building, files and tables against pinned Mana and #149 on one
  host. Use six interleaved pairs on small, mixed, invalid-tail and maximum
  groups, confirm only if promising. For an adoption recommendation require
  a paired median at least 10% below Mana and #149 with at least 10 of 12
  wins on both small and mixed inputs, no material regression on adverse
  inputs and no increased resource limit without review. Treat noisy large
  cases as unresolved. A faster prefix alone cannot meet this criterion.

## Checks run for this design

From the #149 checkout root with the companion controls file and pinned
external source available, run

    node /path/to/normalization-controls.cjs < /path/to/analysis-results.js
    node compiler/experimental/chart-witness/run.js < /path/to/analysis-results.js
    node --test modules.test.js compiler/experimental/bytes-frame-v1.test.js
    node cli.js check-modules examples/statistics/digits.runelle stdlib/ascii.runelle stdlib/bounds.runelle
    node cli.js run-modules examples/statistics/digits.runelle --input examples/statistics/sample.txt stdlib/ascii.runelle stdlib/bounds.runelle

The chart entry needs the toolchain in its README. All 26 source and format
controls and nine expected profile rejections passed. A 256-byte input
succeeded. The original witness reported 502 comparisons, 496 prefix records,
159 accepted, peak 220 visits and 17 invalid controls. All four module/frame
tests passed. CLI results were OK and bytes=10 digits=4 digitSum=12. The
separate #101 source was inspected only. No cross-draft integration, new
feature execution or full compiler regression run is claimed.
