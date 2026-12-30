# Runelle language server

Run `node cli.js lsp` over stdio. The server uses full-document sync and
advertises `definitionProvider` during initialization.

## Go to Definition

Open `examples/system/hero.runelle` and place the cursor on `power` or
`Hero` in the final return expression. Go to Definition selects the
name in the corresponding `art` or `form` declaration. Positions are
zero-based UTF-16 line and character pairs. Classic `fn` and `struct`,
generic calls and constructors with or without `generate` are supported.

The request checks the current `system` or `program` buffer with the same
open dependencies used for diagnostics. It returns a single same-document
Location or null. Only direct local function calls and struct constructors
are covered. Imported targets, module and job buffers, fields, parameters,
type annotations and invalid programs have no target. The server uses open
buffers only and never reads a path from a document URI.

For optional syntax hints see [delimiter diagnostics](../delimiters/README.md).
