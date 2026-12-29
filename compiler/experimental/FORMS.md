# Forms1 closed nominal value experiment

This opt-in JS model uses the ordinary pure parser on #148
(3dab650e66f12e64a104212e65088fca375e0f6b). From the checkout root run

    node --test compiler/experimental/form-ir.test.js data.test.js system.test.js compiler/scalar.test.js
    node compiler/experimental/linux-x64.test.js

The second command exercises the existing Linux x64 scalar path only.
No compiler dispatch, grammar, public API or native ABI changes.

## Domain and evidence

The test embeds three exact sources from examples/system in #150
(8599fe06dd256b8a1c2a31b0045cec81ea879a38) and checks their SHA-256 digests.
incantation.runelle and its inline projection compute 250. The call version
takes nine visits including the two unused constructor fields. The pinned
choose.runelle and strongest.runelle also return 250 in the interpreter.
Forms1 rejects them for generics and traits respectively. Separate concrete
Catalyst examples implement those selections with ordinary calls. The
existing Rust emitter and direct Linux compiler still report UnsupportedData
on each supported spell fixture.

The first test command passed seven tests including 201 differential
comparisons on 18 programs. Each small case uses ordinary run and all
budgets from zero through one beyond the stopping visit. A source-only
prefix consumes four visits plus one per repeat step in the unchanged
interpreter. This permits tight fuel checks without a runtime hook.
A separate expanding call tree reaches the real 10,000-visit limit.
Tests include ignored arguments, competing Division and Overflow, Bool
fields, signed bounds, conditional form results, 16 fields, 40 malformed
wires and two type-correct substitutions rejected by source binding.
The independent scalar command matched 35 existing native executions.

## Representation and limits

Call lower(source), then prepare(source, wire) and invoke the returned
closure. Each invocation starts with a fresh visit counter, optionally
reduced for testing. The outcome contains spent and either value or fault.
Only canonical JSON strings cross the IR boundary. The verifier parses a
private copy and checks every body, including unused functions. The
execution closure retains its own copy. A standalone shape check cannot
prove which of two Int fields the source selected, so prepare also requires
exact equality with fresh lowering of the type-checked source.

The wire holds a version, ordered named layouts and a function table with
a final zero-argument scalar entry. A declared name is unique within the
closed unit. Each constructor has its exact nominal result type. A field
immediate holds both receiver type and zero-based member ordinal.
Function signatures, branch arms and parameter uses require exact type
equality. Equal layouts do not confer interchangeability. Every call
targets an earlier function. The verifier checks result and operand types,
arity, signed 32-bit constants and both scalar and nominal branch joins.

Private bounds are 16 layouts, 1–16 Int/Bool fields each, 64-character
identifiers, 32 helpers with up to 16 parameters, 1,024 expression nodes,
height 64 including calls and 65,536 wire characters. Ordinary source
limits also apply. The evaluator charges before each node, visits arguments
left to right, constructs a frozen value only after all fields succeed,
and evaluates only the selected branch. BigInt arithmetic checks every
signed result and truncates division toward zero.

Excluded are nested layouts, enums, collections, loops, modules, constants,
generic specialization, traits, host inputs and aggregate entry results.
A repeat in the test prefix belongs exclusively to the interpreter oracle.
Future native work needs a checked bounded layout and call transport for
multiword values, branch joins, independent reference assembly and object
and linked-byte verification. No native form execution or speed claim.
