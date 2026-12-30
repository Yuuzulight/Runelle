# Runelle language server

Run `node cli.js lsp` over stdio. The server uses full-document sync and
advertises `definitionProvider` during initialization.

## Go to Definition

Open `examples/system/hero.runelle` and place the cursor on `power` or
`Hero` in the final return expression. Go to Definition selects the
name in the corresponding `art` or `form` declaration. Positions are
zero-based UTF-16 line and character pairs. Classic `fn` and `struct`,
generic calls and constructors with or without `generate` are supported.

For an imported function, open both `examples/system/main.runelle` and
`examples/system/math.runelle`. Select `twice` in either `access math.twice`
or the call inside `score` to jump to `export art twice`. Classic
`import` and `export fn` work the same way.

The request checks the current `system` or `program` buffer with the same
open dependencies used for diagnostics. A sibling module takes precedence
over a same-named module in another directory. The server returns a single
Location in the selected open buffer or null. It never opens a URI or
constructs a path from a module name. Missing, private or invalid exports
have no target. Requests from module and job buffers, fields, parameters,
type annotations and invalid programs remain unsupported.

For optional syntax hints see [delimiter diagnostics](../delimiters/README.md).
