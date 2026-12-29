# Experimental proof trace v1 — recording qualification only

This is Stage A, not a compiler optimization, release API, proof certificate,
or execution sandbox. The production `compiler.runelle`, runtime, decoder and
benchmark sources are unchanged. The test generator pins exact source commit
`b4910ab0640fab0088e2aeef75e6923da4090bdb` and Git blob
`0d2b10d2075c2760f681f9ce4ce3b8dd7b9b1c30`. Every transform uses a unique
literal anchor and fails if the pinned content changes. Re-audit, rather
than fuzzy-patch, if the compiler changes.

The normal instrumented sibling emits ordinary raw native code. Its
test-only diagnostic sibling uses the same recorder but emits a trace
instead of raw code after successful parsing. No new source flag or grammar.
The record covers the existing opt-in bounded mutable scalar subset (Int
arts and parameters, scalar builtins, lexical slots, if/while, art calls).
Selected unsupported constructs such as record/projection and replayed bind
calls disable recording and leave the parser/emitter alone. Invalid sources
are still rejected by the original parser.

## Memory and fallback

The runtime has 1,048,576 Int32 cells. The original fallback bytes remain at
4096. While recording is active, any emit byte or whole four-byte word that
would exceed the reserved low output capacity (262,144 bytes) disables the
recorder before the existing write. This is a recorder budget only: the
normal emitter continues with its original capacity and output. No
production source-size or parser restriction is added. Source bytes are
recorded exactly at 983040..1048575, up to the existing 65,536-byte cap,
with EOF length separately recorded.

Recorder header 790528..790575; expression/control/scope identity stacks
790600..790983; active lexical declaration IDs 790984..790999;
art identity map 791000..791511; fixed event arena 791552..799743.
Each 8-cell record is checked as a complete extent before writes, stack
and slot indexes are bounded, and fixed high scratch writes are active-only.
Cell39 is the test-only mode. On negative mode, the diagnostic reports
only the low-cell mode and raw length, and does not access overwritten
high-region payloads. Default event cap 1,024 records; test options can
lower event/output caps to exercise boundary cases.

## Binary diagnostic format

Little-endian signed Int32 fields:

- magic bytes `PT1\0`
- mode (1 active, -1 non-opt-in, -2 unsupported, -3 arena capacity,
  -4 output boundary, -5 source capture bound, -6 structural recorder
  validation fallback)
- raw code byte length
- if active: exact source length, event count, source bytes, then fixed
  32-byte events (8 Int32 fields).

Event fields: kind, source start and end byte offsets, emitted PC, three
kind-specific operands, current art semantic ID. Event ordinal is the
stable semantic ID of expression, declaration, scope, art and control
nodes (distinct from source name, recycled slot or native PC). Expression
begin/end identify the parser structure; direct immediate and direct local
RHS forms are explicit atom events. Local reads/sets/kills map to the
active declaration ID and slot; direct calls map to the semantic art ID
and actual native destination PC. Control events distinguish condition,
body, else, backedge/join and scope exit; conditional displacement location
is captured after the existing comparison rewrite and tick emission.
Guard events associate the source arithmetic expression/operation with
the exact emitted end-PC and actual JO presence. No recorded fact authorizes
removing or inserting a check.

The independent validator tokenizes exact source bytes, replays the
supported lexical/statement/control tree, matches every event in order,
and decodes the actual scalar emitter subset. It cross-checks lexical IDs,
direct call destinations/definition boundaries, arithmetic op sites/JO
presence, target boundaries, if/while relocation and exact loop tick.
Malformed/missing/duplicate/out-of-order records fail qualification.
Unsupported sources or exceeded recording capacities are intentionally
not assigned a trace.

## Qualification

The Windows native qualification builds stage2 and stage3 normal
instrumented siblings and requires raw and linked equality. Every prior
fixture's ordinary raw compilation/rejection is compared to normal sibling
output without additional packaging. Diagnostic fixtures exercise zero,
one and multiple loops; nested scopes/reused lexical names and slots,
effects/calls, terminal paths, fuel limits and later-iteration overflow.
Native fixture outputs remain checked by the existing process harness.
The default 1,024-record arena exact fit and cap+1 are tested, as are
reduced exact output fit, last-byte and complete-word boundary fallback.
Mutations affect trace records only, never native code.

Compile-time observations compare the test instrumentation to the original
compiler on the existing qualification path; these are diagnostic
overhead, not product performance. There is **no solver, abstract
loop-invariant proof, post-fixpoint checker, guard compaction, relocation
rewrite, or performance claim**. Stage B and C require separate design,
implementation and validation.
