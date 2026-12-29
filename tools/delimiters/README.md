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
