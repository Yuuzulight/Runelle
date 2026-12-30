# Experimental delimiter diagnostics

Pipe a UTF-8 editor buffer to this read-only helper from the repository root.

```sh
node tools/delimiters/stdin.js < examples/system/earliest.runelle
printf '%s' 'system return add(1,2}' | node tools/delimiters/stdin.js
```

The second command highlights the closing brace at column 22 and points
back to the opening parenthesis at column 18. Standard output contains one
`runelle.diagnostics/v1` report. Exit codes are 0 for no findings, 1 for a
finding, and 2 for usage or input failure. The command accepts no paths.

For an editor integration, call `require('./tools/delimiters').diagnoseDelimiters(source)`.
It returns an empty array or one diagnostic. Delimiter spans use one-based
lines and columns, zero-based UTF-16 offsets and exclusive ends. LF advances
the line. A tokenizer fault takes priority and keeps its usual line span.

The helper checks parentheses, braces and square brackets. It highlights
the first unexpected or mismatched closer, or the innermost unclosed opener
at EOF. It skips validated string templates, including interpolation and
escapes. Runelle has no comment syntax, so `//` outside a string cannot
hide delimiters. The existing 8192 UTF-16 unit limit applies.

Balanced input can still be invalid. Use the regular CLI or language server
for syntax and type checks. This helper never resolves imports,
executes source or edits files. The tokenizer discards whitespace and masks
string spellings, so the tool uses original positions and avoids rebuilding
source from tokens.

## Opt-in recovery for editors

Use the separate in-memory API to find more than one error in a buffer.
The stdin command and `diagnoseDelimiters` still stop after one finding.

```js
const { recoverDelimiters } = require('./tools/delimiters');
const source = 'system\nart f(x:Int)->Int { return add(x,mul(2,3}\nreturn f(1]';
const findings = recoverDelimiters(source);
```

Here the brace closes the function body. The first finding suggests inserting
`))` immediately before it. The second highlights the bracket on line 3.
Use the zero-width `fix_hint.span` for insertion and the diagnostic span
for highlighting. Review suggestions before applying them.

Recovery matches the nearest enclosing opener and suggests the intervening
closers in stack order. Insertions longer than the schema's 512-unit limit
are omitted. With no matching ancestor, recovery treats a mismatch as a
substitution or skips a stray closer on an empty stack. At EOF it reports
remaining openers innermost first. Results stop at 16 findings in discovery
order. A tokenizer fault still returns a single diagnostic without recovery.

## Editor hints over LSP

Start `node cli.js lsp` and include this field in the client's
`initialize` request parameters to opt in for the session.

```json
{ "initializationOptions": { "delimiterHints": true } }
```

For a local `Syntax` error the server keeps the original error first and
adds up to 16 hints with zero-based UTF-16 ranges. For example, in
`art geis(x:Int)->Int { return add(x,mul(2,3}` the hint marks the brace
and suggests inserting `))` before it. The server sends no edits.
Hints clear when the buffer checks successfully. Type errors, invalid
strings and errors in imported modules retain their usual diagnostics.
Only boolean `true` enables this option.
