# Bounded signed decimal frontend

The opt-in CommonJS entry is `require('./int32/bridge').compile(bytes)`.
The original nested entry retains its three-digit checks. The new entry
links trusted compiler text and passes raw input separately. Runelle owns
tokenization, sign handling, conversion, AST construction and lowering.
The host adapts the emitted rows and runs the existing scalar verifier.

## Literal rules

The scalar reference accepts decimal digits, optionally preceded by one
minus token. Spaces, tabs, CR and LF may occur between the sign and the
digits, even across lexer pages. Leading zeroes are permitted. A unary
plus, another sign, a suffix or a signed expression is invalid. A signed
literal span starts at the minus and ends after the last digit. An invalid
token after a sign receives its own span. All positions are byte offsets
with an exclusive stop.

During an unfinished literal, a positive Parse.fault temporarily stores
the minus position plus one. Negative values remain diagnostics. The
next non-whitespace token must be numeric. Successful storage clears the
marker. A negative decimal accumulator permits MIN without constructing
positive 2147483648. Before multiplying by ten and subtracting the next
digit, reject an accumulator below -214748364 or an equal prefix followed
by a digit above eight. Positive one is a sticky range sentinel because
every valid intermediate is nonpositive. Unsigned MIN magnitude is rejected
before negation. Negative zero becomes zero.

## What can reach runtime

The raw container limit remains 256 bytes. Within it the parser permits
32 bytes, 16 non-EOF records, two binary calls, five nodes and up to three operands. The smallest header
`program return ` uses 15 bytes. A binary expression needs six punctuation
and operator bytes plus its two operands. There are 11 operand bytes left.
Two nested calls leave five bytes for all three operands combined.

- MIN and MAX are both reachable as standalone results. The adjacent
  out-of-range values produce source diagnostic 13 with no instructions.
- `program return add(2147483647,1)` and the reversed order fit exactly.
  They produce checked add IR. Evaluating that IR must raise Overflow.
  The frontend preserves operands and never folds the addition.
- Even the shortest binary call containing MIN needs 33 bytes. Subtraction
  overflow would require a negative operand and at least 11 digit bytes
  across the two magnitudes, exceeding the available space. Addition
  underflow also cannot fit. These conclusions concern the accepted syntax,
  not the capability of the backend. Oversize inputs report diagnostic 11
  before parsing. No native execution is claimed.

A successful response contains records and verified ir. Negative immediate
values are ordinary data. A source error returns only a negative fault.
Interpreter quota exhaustion throws Limit and has no source span. The
native harness should branch on fault before emission and compare signed
results and Overflow independently.

## Pending guarded verification

Each compile uses one Output producer with 10000 expression units and
4096 collection slots. Decimal accumulation spends fuel per digit, including
leading zeroes. The linked compiler still has an 8192-character source cap.
Result depth, traversal and JSON budgets remain 8, 512 and 4096 bytes
respectively. PR 30 fuel figures do not apply to this entry.

After clearance run the following separately under fresh offline guards.

    node --permission --allow-fs-read=. lowering/lowering.test.js
    node --permission --allow-fs-read=. lowering/single.test.js
    node --permission --allow-fs-read=. nested/nested.test.js
    node --permission --allow-fs-read=. int32/int32.test.js

Measure and pin the linked size and last successful and first failing
identity repeat counts for MIN, range rejection, reachable overflow IR
and a signed nested expression. The wrapper shares the compiler budget.
The differential tests use the existing frontend only as an independent
oracle. All expected results in this document await execution.
