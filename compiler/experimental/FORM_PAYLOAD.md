# Payload1 tagged immutable forms

Experimental draft on #168 at aefd6cc00ae9aadf14a0b505c80df753fa6bb743.
Run at the repository root on Linux x64 with Node, cc and GNU binutils.

    node --test compiler/experimental/form-*.test.js data.test.js system.test.js compiler/scalar.test.js generics.test.js traits.test.js
    node compiler/experimental/linux-x64.test.js

## Existing source and representation

The fixture runner reads token.runelle and checks its LF-normalized
SHA-256 before deriving any controls. Its original call
`width(Token.Word(Span(8,5)))` returns 5 in nine visits. The corresponding
End and Number(12) controls return 0 and 2. A synthetic system spell
using a three-field Core returns 250 in 15 visits.

Use form-ir.payloads.lower and prepare for the private model. Payload1
adds a declaration kind to each layout row. It reuses the existing
constructor, projection, variant and exhaustive match checks. A form has
one to three Int or Bool fields. An element has one to four variants,
each nullary or carrying one scalar or earlier flat form. At least one
variant declaration must carry a form. The total depth is at most two.
Form widths add, while element width is one plus the maximum payload
width. No type occupies more than four 32-bit lanes.

The tag is the zero-based declaration index, independent of source arm
order. The model charges each expression once on entry. All fields
evaluate left to right, even when unused. A failing field prevents arm
execution. Only the selected arm gets its own typed lexical binding.
Nested matches retain outer bindings. Ordinary calls can pass and
return frozen forms or elements. The root remains scalar.

## Private Linux x64 path

PayloadSlots1 places the unsigned tag at byte zero and the selected
payload at byte four. Span.start and Span.width occupy bytes 4–7 and
8–11 inside Token.Word. Bytes 12–15 are zero. Integers are signed little
endian, Bool lanes are 0 or 1 and all inactive bytes must be zero.
Nominal identity is checked statically at each use. Raw bytes cannot
distinguish equal layouts. The test codec makes owned copies. No
external byte buffer enters generated code.

compilePayload binds the source and independently checks the slot plan
against parser indices and signatures. Flat construction starts with a
zero slot. The existing four-byte left shift discards only a zero high
lane. Merging the tag leaves all active payload lanes intact. After an
immediate tag comparison succeeds, shifting right restores the original
form with a zero high lane. Each binding has its own aligned stack slot
until the arm exits. Invalid tags are rejected by the verifier and
decoder. An impossible internal tag still traps before payload use.

The independent AST assembler checks the child type, depth and lane
bound. The harness compares assembled text, complete ELF and linked
symbol bytes before running trusted fixtures under the saved-register
and stack probe. No malformed native state is executed.

## Scope

No elements inside forms, nested payload forms, element payloads,
four-field payloads, generic or trait composition, aggregate roots,
repeat or external input. Existing limits on program size, call depth
and 10,000 visits are unchanged. Element1 still rejects mixed declarations.
Default compilers retain UnsupportedData. No public grammar, ABI,
application or production change.

## Linux x64 results

* 20 programs and 265 interpreter comparisons, including tight fuel,
  10,000-visit exhaustion, first faults, live outer bindings across calls,
  same-layout distinct nominal types and signed extremes.
* 26 malformed IR wires and eight altered layout plans rejected. Codec
  controls cover bad tags, inactive lanes, invalid Bool, wrong nominal
  identity, alias isolation, truncated and shared storage.
* 2,620 new native matches across budgets 0 through 128, 9999 and 10000.
  There were 1,546 successes, 338 Limit, 495 Division and 241 Overflow.
* All 51 targeted tests passed with no skips, including the prior 22,925
  native records and 210 Element1 comparisons. All 35 direct scalar
  executions matched the interpreter.
