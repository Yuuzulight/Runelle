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

Parse holds the next grammar position, two integer operands and the first
fault. A literal supplies the first operand and zero for the second.
The parser returns their sum only after consuming EOF. This is a recognizer
with direct evaluation and no exported syntax tree. The sample expects 42.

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

Both scans, the folds, conversion and error lookahead share the interpreter
budget of 10000 expressions. The byte and token limits are separate from
fuel. Exhaustion raises Limit without a parser span. The tests include a
fitting two-page parse and a synthetic identity repeat sharing fuel with
either just the lexer or the combined parser on empty input. Standalone
lexer success cannot establish combined fuel sufficiency. There is no
exhaustive fuel proof, compiled backend or compiler self-build here.

## Serial verification

After clearance, apply fresh resource and contention checks before each
command from the repository root in the guarded offline Node environment.

    node --permission --allow-fs-read=. collections.test.js
    node --permission --allow-fs-read=. lexer/lexer.test.js
    node --permission --allow-fs-read=. parser/parser.test.js
    node --permission --allow-fs-read=. cli.js run parser/parser.runelle parser/sample.txt

The lexer fixtures separately exercise 100-byte numeric mixes and late
digit-to-letter transitions at 256 bytes. Those inputs exceed this parser's
32-byte bound. The parser fixtures check complete values, malformed syntax,
trailing tokens, absent tokens, EOF, page transitions, subset exclusions
and precise fault spans. The sample CLI returned 42 in the guarded interpreter run.

For the 16-record fixture `program return add ( 1 , 2 ) ` (including the
final space), the first page resumes at byte 21. The regression wraps
each expression as the seed of an identity repeat. The largest passing
extra counts were 7920 for the first page cursor, 4954 for parsing both
pages and 4949 for the complete parser including its input guard. One
more iteration in each case raised Limit. These counts include the test
wrapper and apply only to this input and interpreter revision.
