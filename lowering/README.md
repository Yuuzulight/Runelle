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

## Reference bridge interface

Use CommonJS `const { compile, adapt, prefix } = require('./lowering/bridge')`
from the repository root. Pass a nonshared Uint8Array or Buffer to
`compile(bytes)`. Success returns `{ records, ir }`. Each record is a dense
array in the order [op, ty, imm, l, r, start, stop]. The last row is the
root. `adapt(records, bytes.length)` returns the verified IR directly.
Pass the returned `ir` to a consumer of PR 9 scalar IR without calling
the JS source lowerer. Spans remain in records, outside the nested IR.

Failure returns only `{ fault }`, where -1 indicates invalid structure and
other negatives encode -(code * 257 * 257 + start * 257 + stop). InputType
and InputLimit are thrown for invalid byte containers and over 256 bytes.
Interpreter, adapter and verifier failures propagate as exceptions.
The parser's 32-byte source cap is separate from the byte container cap.

The trusted `prefix` ends before the scalar entry. Append
`return inspect(lower(tree()),0,0)` for count or use 1-based instruction
and field IDs. This is a reference path for comparing future aggregate
results. No aggregate API is required.

## Guarded checks

The ordinary query measured 6978 characters. Padding to 8192 succeeded
and 8193 raised Source. With the identity repeat wrapper in the test,
the literal value selector passed at 8170 extra steps, the 32-byte
addition end selector at 4289 and the record-17 diagnostic at 4308.
One additional step raised Limit in each case. Counts apply to these
fixtures and this linked source only.

Run the following serially under fresh resource guards
from the repository root.

    node --permission --allow-fs-read=. parser/parser.test.js
    node --permission --allow-fs-read=. lowering/lowering.test.js

Remaining bootstrap work includes module linking,
single-evaluation aggregate export, replacing the JS bridge and verifier,
expanding the grammar, native lowering for compiler data types, object
emission in Runelle and reproducible compiler self-builds.
