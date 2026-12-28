# Bounded ASCII lexer

From the repository root, run these commands serially under the project
resource guards with Node and no extra packages.

    node --permission --allow-fs-read=. lexer/lexer.test.js
    node --permission --allow-fs-read=. cli.js run lexer/lexer.runelle lexer/sample.txt

The CLI returns 66052 for the first token, an identifier spanning [0,3).
The lexer reads the original immutable input, including whitespace, with a
256-byte cap. Positions are zero-based byte offsets. Every Token has kind,
start and exclusive stop. The scalar entry returns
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

## Reading more than one token

Runelle owns recognition, lookahead, error recovery and advancement.
For example, replacing the last expression with
`return pack(advance(advance(next(0))))` selects the third token, 42ms.
The tests chain advance through EOF in one expression on a short fixture.

The current interpreter accepts a single Bytes input and a scalar root.
To enumerate long streams the test driver supplies the prior stop as a
decimal literal to next in a fresh run on the same bytes. It never chooses
a token boundary or kind. Each call has its own 10000-expression budget.
Repeated scans revisit positions and nested calls can exhaust fuel.
The 256-byte cap does not guarantee an entire stream in one evaluation.

This is an interpreter example on the bytes-input branch. A single-run
token stream needs bounded collection output or a resumable cursor API,
with a fuel budget for the chosen traversal. Native Bytes lowering,
a Runelle parser and compiler self-builds remain future work.
