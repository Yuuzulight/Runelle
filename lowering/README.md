# Scalar lowering prototype

The stage-zero bridge links trusted Runelle declarations and functions from
the parser through tree(), then the two lowering fragments. It removes
redundant whitespace in this fixed compiler text to fit the 8192-character
frontend cap. No input text is interpolated. Input is passed separately as
a bounded byte snapshot. The JS interpreter parses the compiler. Runelle
lexes and parses the supplied program and lowers its own tree.

The grammar and limits from [the parser](../parser/README.md) still apply.
There is one parameterless Int entry. Only one literal or two literals and
their addition can be represented. The fold emits these seven integer fields
in postorder.

| Field | Meaning |
| --- | --- |
| op | 10 for const, 11 for checked add |
| ty | 1 for signed Int |
| imm | Literal 0 through 999, zero for add |
| l, r | Zero for const, one-based earlier instruction IDs 1 and 2 for add |
| start, stop | Half-open source byte span |

Runelle checks completion, shape, literal bounds, empty child references
on leaves, earlier ordered child IDs, nonempty in-range spans, strict parent
containment and a gap between operands. These are structural checks. The
parser supplies the relationship between source spelling and literal value.
The record validator does not independently reparse source. Negative parser
diagnostics pass through. Invalid shapes and selectors yield -1.

The bridge reads a count and seven fields per instruction using scalar
selectors. That requires 8 or 22 evaluations, each with its own 10000-unit
fuel budget for lexing, parsing, lowering and observation. It checks the
record layout before resolving references and constructing PR 9 nested IR.
Spans remain in records. The adapter calls verify from compiler/scalar.js,
copied from PR 9 commit 8206fd5. Only the tests call its JS source lowerer
as an independent oracle. The verifier checks types and operand shape.
The IR retains add rather than folding the result. This grammar cannot
reach signed overflow, and this lane does not execute native code.

After clearance run the following serially under fresh resource guards
from the repository root.

    node --permission --allow-fs-read=. parser/parser.test.js
    node --permission --allow-fs-read=. lowering/lowering.test.js

Checks are pending. Remaining bootstrap work includes module linking,
single-evaluation aggregate export, replacing the JS bridge and verifier,
expanding the grammar, native lowering for compiler data types, object
emission in Runelle and reproducible compiler self-builds.
