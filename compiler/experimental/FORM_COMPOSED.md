# Closed generic arts over nested immutable forms

Experimental draft on #166 at c8992da62018bef360155c4b53394bc7bc464d79.
Run from the checkout root on Linux x64 with Node, cc and GNU binutils.

    node --test compiler/experimental/form-*.test.js data.test.js system.test.js compiler/scalar.test.js generics.test.js traits.test.js
    node compiler/experimental/linux-x64.test.js

## One private path

The cast fixture in form-composed-cases.js uses existing system syntax.
A Spell holds a cost, a Core with tier and readiness, and a duration.
It combines hold<Bool>, choose<Spell>, hold<Spell>, a statically granted
strongest<Spell> and hold<Core>. The result is ten times the chosen
tier. A separate pair of same-layout forms has distinct children and
opposite ordering grants. Their chosen tags expose any wrong dispatch.

Use form-source.composed.lower(source) to obtain SourceNested1. Its
symbolic program uses the same parser slots, grant declarations and
specialization requests as SourceBody1. The only extension to lifting a
nominal comparator is that its directly declared nominal children can
appear by their exact names. The parent remains the substitution variable.
For example a Spell comparison can read a field owned by Core after
projecting core from the substituted Spell. Each projection still names
its owner and index. A sibling with the same shape cannot substitute for
Core. Earlier scalar-only helpers remain the allowed fixed method calls.

Expansion checks the original template shapes and static targets, then
uses NestedMono1, which combines the existing Mono1 closure verifier with
Nested1 layout bounds in the same IR checker. Preparation binds the
symbolic wire to fresh source lowering and compares the expanded wire
with a second lowering of the parser's concrete instances. The independent
layout walk orders instances from parser bodies, enumerates scalar leaves
and checks argument offsets and nominal results. The native entry
form-native.compileComposed reuses the nested by-value emitter unchanged.
No visit is added for type substitution, copying, or packing. Arguments
and fields evaluate eagerly left to right. A conditional evaluates only
its selected arm, including inside a comparator.

## Qualification

The 16 fixed fixtures include the three #150 examples, #166's spell,
both grant directions, ties, child reconstruction, unselected failing
branches, eager argument faults, signed overflow and 10,000-visit
exhaustion. The opposite-grant case also matches a separately written
ordinary nested program instruction for instruction in the concrete IR.
Tests reject 23 malformed symbolic wires, a legal but differently bound
source, seven altered layout plans and invalid source grants and types.

The interpreter matched 529 comparisons. The existing independent
parser-tree assembler, ELF and linked symbol checks precede trusted
fixture execution under the ABI probe. At budgets 0 through 128, 9999
and 10000, 2,096 records matched with 962 successes, 614 Limit, 319
Division and 201 Overflow. Incantation, choose, strongest, the previous
nested spell and the combined spell returned 250 in 9, 12, 18, 16 and
48 visits respectively.

## Scope

Depth stays at two and each form fits four Int or Bool lanes in one
private 16-byte slot. Keep 16 instances, 32 routines plus scalar root,
1,024 expression nodes, expanded height 64 and the 10,000-visit ceiling.
Only parser-supported identity and flag or static trait selection are
generic. No dynamic dispatch, new grammar, deeper aggregates, aggregate
roots, external pointers, host access or production integration. Default
native paths retain UnsupportedData, UnsupportedGenerics and
UnsupportedTraits. No timing or cross-platform execution claim.

The full Linux x64 run passed 43 targeted tests with no skips and 35
scalar executions. All 18,209 earlier native records passed again,
including 2,620 Nested1 records and its 311 interpreter comparisons.
