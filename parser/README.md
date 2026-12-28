# First scalar parser in Runelle

The standalone [program](parser.runelle) reads raw ASCII bytes. Its lexer
is copied from the token page example because the base has no imports.
The test checks that shared source for drift. The parser consumes Token
records in order using a collection fold. The host supplies bytes and reads
a scalar. The JS frontend appears only as an independent fixture oracle.

    program return N
    program return add(N,N)

N is one to three decimal digits, including leading zeroes. Whitespace
tokens are ignored. Words must match exactly, including case. The lexer
groups decimal digits with a letter suffix, which this grammar rejects.
Identifiers, negative literals, other operations, nesting, declarations
and comments are outside the grammar.

## Expression tree and scalar observation

The parser builds an immutable postorder collection of up to three nodes.
A node ID is its one-based position. Zero means no child. The root ID equals
the node count. Kind 1 is a literal with a decimal value and no children.
Kind 2 is addition with ordered left and right child IDs and zero in its
unused value field. Spans are half-open byte ranges. A literal includes
leading zeroes. Addition starts at add and ends after the closing parenthesis.
The tree represents the expression only, excluding the program header.

The default entry `return observe(tree(),0,0)` evaluates the root after EOF.
The sample expects 42. For source-level inspection, replace that last line
with a call using constant integer selectors. Every call parses the same
raw input again in a fresh evaluation. No host code needs to parse tokens.

| Node ID | Field | Result |
| --- | --- | --- |
| 0 | 0 | Scalar value |
| 0 | 1 | Root ID / node count |
| 1 through root ID | 1, 2, 3 | Kind, start, exclusive stop |
| 1 through root ID | 4, 5, 6 | Literal value, left ID, right ID |

For example, `return observe(tree(),0,1)` gives 1 for `program return 1`
and 3 for `program return add(1,0)`. Both expressions evaluate to 1.
The latter root has children 1 and 2, including a real zero-valued literal.
Invalid selectors return -1 after a successful parse. On failure the parser
discards partial nodes and returns the original packed diagnostic for every
selector. No host aggregate API, recursive expressions, native lowering
or compiler self-build is included.

## Limits and diagnostics

The input API rejects more than 256 bytes with InputLimit. The parser first
rejects lengths 33 through 256 with code 11 spanning [32,length). For shorter
input it consumes up to two pages of eight non-EOF records each. Whitespace
counts toward that limit. EOF can occupy the ninth slot on either page.
The second scan starts at the first page's exclusive stop and continues the
same Parse state. EOF immediately after record 16 succeeds for a complete
expression. Otherwise record 17 gets code 12, even for whitespace. Earlier
faults take precedence. The parser cannot resume after this diagnostic.
The standalone lexer can resume with its positive cursor on the same bytes.

A negative result encodes a diagnostic. Negate it and unpack the three
base-257 digits as code, start, stop. Offsets are zero-based bytes and stop
is exclusive. Missing input points to [length,length). Other syntax errors
cover the offending token, including both bytes of an arrow.

| Code | Meaning |
| --- | --- |
| 1 | Expected program |
| 2 | Expected return |
| 3 | Expected literal or add |
| 4 | Expected opening parenthesis |
| 5 | Expected first operand |
| 6 | Expected comma |
| 7 | Expected second operand |
| 8 | Expected closing parenthesis |
| 9 | Expected EOF |
| 10 | Invalid byte |
| 11 | Byte bound exceeded |
| 12 | Token bound exceeded |
| 13 | More than three decimal digits |

Both scans, the folds, conversion, node allocation, lookahead and observation
share the 10000-expression budget. Exhaustion raises Limit without a parser
span. Tests use a one-unit identity repeat to bracket the last passing and
first failing extra step for each seed. Earlier direct evaluation thresholds
are upper bounds to check, not verified AST thresholds. There is no general
fuel proof.

## Pending guarded serial verification

After clearance, apply fresh resource and contention checks before each
command in the offline Node environment.

    node --permission --allow-fs-read=. collections.test.js
    node --permission --allow-fs-read=. lexer/lexer.test.js
    node --permission --allow-fs-read=. parser/parser.test.js
    node --permission --allow-fs-read=. cli.js run parser/parser.runelle parser/sample.txt

Fixtures cover the 32-byte and 16-record limits together, numeric record 17
including a unit suffix, the byte-256 lexer and diagnostic endpoints, malformed
input, exact node fields, invalid selectors and the shared fuel boundary.
These cases await execution on the AST revision.
