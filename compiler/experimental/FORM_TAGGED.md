# Closed generic arts and static grants over tagged values

Experimental draft on #169 at fc0595ca974b63c880f7006e4d2f932e48f5baa6.
From the checkout root on Linux x64 with Node, cc and GNU binutils run

    node --test compiler/experimental/form-*.test.js data.test.js system.test.js compiler/scalar.test.js generics.test.js traits.test.js
    node compiler/experimental/linux-x64.test.js

## Source and substitution

The existing parser accepts the cast program in form-tagged-cases.js.
Its Rune may be empty, carry a Boolean flag or carry a three-field
Core. The caller selects between runes with choose, invokes strongest
and passes the result through hold before matching it. The granted
higher art matches its first rune, then compares the second rune's tier
against the first binding when ready. The selected Core goes through a
distinct hold specialization. A tied tier selects the second rune, which
the tie fixture checks by reading mana.

form-source.tagged.lower builds SourceTagged1 from checked source.
A lifted nominal comparator represents its match owner with the same
type variable as its arguments. Substitution restores that owner from
the exact grant. Only its directly declared payload forms can occur as
fixed nominal children. Lexical binding indices stay unchanged. The
TaggedMono1 verifier checks every variant, argument, arm and projection
against the concrete declaration and checks the closed instance tables.
Source binding catches well-typed edits. An independent lowering from
the parser's concrete instance bodies must agree before execution.

The profile accepts both scalar-only elements and elements carrying
flat forms. It reuses PayloadSlots1 unchanged. A second source walk
derives the order of concrete routines from the parser's comparator
references and verifies nominal call signatures, slot offsets, tag
indices and payload spans. Values travel by copy in four 32-bit lanes
including a tag and zero padding. The codec is for tests only. The
native entry takes fuel alone.

## Qualification

The Linux x64 harness assembles an independent source traversal and
checks instruction bytes, complete ELF and linked symbol bytes before
executing trusted fixtures through the stack and saved-register probe.
Tests cover both generic choices, eager argument faults, inactive
branches, competing comparator and constructor faults, nested bindings,
signed overflow and 10,000-visit exhaustion. Two same-layout sums use
opposite grants and match the concrete IR of separately authored
ordinary functions. Controls include 29 malformed symbolic wires, a
different valid source, eight altered layouts, invalid tag bytes,
nonzero padding, wrong nominal payload and copy isolation.

The original token.runelle returns 5 in nine visits. The previous
payload spell returns 250 in 15 visits. The combined spell returns
250 in 48 visits.

## Limits

Only the parser's existing generic identity, Boolean selector and
statically constrained selector shapes are supported. A lifted sum
comparator may match its owner and use earlier scalar-only helpers.
There is no dynamic dispatch. Keep four variants per sum, at most
three scalar fields per form, two aggregate levels, 16 instances,
32 ordinary or specialized routines plus a scalar entry, 1,024 nodes,
expanded height 64 and 10,000 visits. No deeper payloads, input,
repeat, new public syntax, ABI or production integration. Ordinary
compilers keep their data, generic and trait refusals.

## Observed Linux x64 run

* 19 programs and 644 interpreter comparisons.
* 2,489 additional native matches at budgets 0 through 128, 9999 and
  10000, including 1,137 successes, 720 Limit, 429 Division and 203
  Overflow.
* All 56 targeted tests passed without skips. All 25,545 earlier native
  records and 265 Payload1 interpreter comparisons passed again. The
  direct scalar suite matched the interpreter on all 35 executions.
