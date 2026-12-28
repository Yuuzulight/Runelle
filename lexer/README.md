# Bounded ASCII lexer

From the repository root, run these commands serially under the project
resource guards with Node and no extra packages.

    node --permission --allow-fs-read=. lexer/lexer.test.js
    node --permission --allow-fs-read=. cli.js run lexer/lexer.runelle lexer/sample.txt

The CLI returns 0 when the page includes EOF, as it does for sample.txt.
A positive result is the absolute byte cursor for the next page.
The lexer reads the original immutable input, including whitespace, with a
256-byte cap. Positions are zero-based byte offsets. Every Token has kind,
start and exclusive stop. The optional pack function returns
`(kind * 257 + start) * 257 + stop`, so 256 is representable even at EOF.

| Kind | Rule |
| --- | --- |
| 0 | EOF at the input length, stable under advance |
| 1 | ASCII letter or underscore followed by letters, digits or underscores |
| 2 | Decimal digits followed by zero or more ASCII letters, as in 42ms |
| 3 | Maximal run of space, tab, CR or LF |
| 4 | Other printable ASCII, one byte except for the two-byte arrow -> |
| 5 | One invalid byte, including DEL, non-ASCII and remaining controls |

All non-EOF tokens consume at least one byte. Errors allow recovery at stop.
An invalid cursor raises Bounds. Input beyond 256 bytes raises InputLimit.
Keyword, unit and punctuation validity belong to subsequent parsing.
The JS tokenizer skips whitespace and accepts a broader fallback character
set. Tests compare non-whitespace words and their lines on fixed ASCII
fixtures. Line numbers are derived in the test from the returned offsets.
Separate assertions cover exact kinds, spans, invalid bytes and EOF.

## Ordered token pages

In one evaluation, scan(p) starts at byte offset p and returns a Page
containing an immutable Tokens collection and a cursor. Runelle calls
next, appends each token in source order and advances to its exclusive
stop, including after invalid bytes. It appends EOF exactly once when
the cursor reaches the input length, even if the last data slot was used.
Empty input produces a single EOF. A page holds at most nine records.

Each scan limits non-EOF records according to the full input length.

| Bytes | Records before EOF |
| --- | --- |
| 0 through 48 | up to 8 |
| 49 through 100 | up to 3 |
| 101 through 256 | 1 at most |

These conservative limits account for repeat scanning the full input on
each word, space or number pass. Every evaluation still has the interpreter
limit of 10000 expression units. Tests cover boundaries and fixed examples,
without a proof of fuel sufficiency for every input or downstream consumer.

The root must return a scalar. For example, replace the last expression
with `return pack(scan(0).items.at(0))` to inspect the first sample token
(66052). To resume, supply the positive result of resume as the next scan
argument on the same immutable bytes. Zero ends the stream. The CLI has no
cursor parameter, so this requires substituting the integer in the root.

Page tests pass a single scan result to a Runelle assertion function that
checks every record, size, cursor and completion status. The original
single-token tests also compare the JS frontend independently. No host
code chooses token boundaries. This interpreter example does not export
aggregate values or implement a parser, native collection lowering or a
self-hosted compiler.
