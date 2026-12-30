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

Navigation also works from checked `domain` and `module` buffers. With
`examples/modules/scoring.runelle` and `examples/modules/arithmetic.runelle`
open, follow `scale` in `score` to the export in arithmetic. From there,
follow `twice` to its private declaration in the same module.

The request checks the entire current program or module with the same
open dependencies used for diagnostics. A sibling module takes precedence
over a same-named module in another directory. The server returns a single
Location in the selected open buffer or null. It never opens a URI or
constructs a path from a module name. Imports of missing or private names
have no target. Invalid units, job buffers, fields, parameters and type
annotations remain unsupported. The checker does not retain source
locations for individual parameter and binding references.

For optional syntax hints see [delimiter diagnostics](../delimiters/README.md).
