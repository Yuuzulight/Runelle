# Nested checked integer arithmetic

The opt-in CommonJS entry is `require('./nested/bridge').compile(bytes)`.
The original flat parser and both existing bridges remain available. The
nested entry links trusted source sections with the existing lexer, numeric
reader, page and error handling, instruction fold and result API. Only the
compiler text is linked in JS. Raw input goes to Runelle as Bytes.

    program return add(add(1,2),3)
    program return add(1,add(2,3))
    program return sub(add(1,2),9)
    program return add(1,sub(2,9))

The same 32-byte and 16-non-EOF-record bounds apply, including whitespace.
An expression is a one-to-three digit literal or a binary add or sub call.
Depth counts open calls, with a maximum of two. The five-node arena can
hold at most two calls total. A third call in operand position fails with
code 14 at its keyword. A complete expression with three calls would already
exceed the byte bound. Oversize input fails before parsing. Record 17 is
still reported as code 12 before consumption. Parser diagnostics retain
their negative packed values and half-open byte ranges.

While nested, Parse.begin holds 33 times the outer keyword offset plus
the inner keyword offset. Both fit one base-33 digit. The required program
header makes the outer offset positive. Closing the inner call restores
the outer offset. Two accumulated leaves mean the inner call is the first
operand. Three mean the second. A completed call spans its keyword through
the closing parenthesis. Its postorder node follows both children.

The parser accepts the exact lowercase three-byte keywords add and sub.
At close, it reads the first byte at the saved, already validated keyword
offset to distinguish the two operators. Node kinds 1, 2 and 3 map to
integer instruction codes 10 (constant), 11 (add) and 12 (sub). The left
child is the minuend for subtraction. Operand order and grouping survive
lowering. The original flat entry points still support literals and add.

Runelle validates complete shape, earlier ordered IDs, disjoint sibling
spans and strict containment before emitting instructions. For left nesting
the two calls have child IDs (1,2) and (3,4). For right nesting they have
(2,3) and (1,4). The typed Output is detached once. The adapter checks
postorder references against the available operand stack and submits the
nested array IR to the same scalar verifier. It also preserves the original
adapter checks for one or three rows. Each success returns records and ir.
A diagnostic returns fault alone. The interpreter retains 10000 fuel units,
4096 collection slots and existing detached-result quotas.

## Guarded Node verification

Run the following separately with fresh serial offline
resource guards. The four focused suites passed on this revision.

    node --permission --allow-fs-read=. parser/parser.test.js
    node --permission --allow-fs-read=. lowering/lowering.test.js
    node --permission --allow-fs-read=. lowering/single.test.js
    node --permission --allow-fs-read=. nested/nested.test.js

The nested suite specifies exact records for both orders, independent JS
frontend IR comparisons, single producer counts, malformed constructors,
diagnostic spans, EOF and the combined 32-byte / 16-record boundary.
Mixed cases include literal expected IR trees, negative values, malformed
keywords, third-call rejection and invalid child IDs. The linked compiler measured 7548 characters. Padding it to 8192 passed
and 8193 raised Source. Ten fixed fixture pairs cover the last passing
identity repeat and the first Limit. Both subtraction orders passed at
4308 extra steps and failed at 4309. Their expected outputs are -10 and
8 respectively for operands 1, 2 and 9. Tests compare all seven fields
of each of the five rows against literal fixtures for both orders.
The 32-byte mixed fixture passed at 3914 and failed at 3915. These are
fixture-specific interpreter counts including the repeat wrapper.
See [native compatibility](NATIVE.md) for the separate backend handoff.
