# Runelle Language Server

Runelle provides two zero-dependency Node.js stdio Language Server Protocol (LSP) entrypoints:

1. **Production LSP 3.17 Server (`node tools/lsp/runelle-lsp.js`)** — Full LSP 3.17 editor intelligence with both standard (`program`, `module`, `fn`, `struct`, `const`, `let`, `import`, `export`, `requires`, `ensures`) and spell-like (`system`, `domain`, `art`, `form`, `element`, `rune`, `bind`, `grant`, `access`, `geis`, `generate`, `invoke`) dialects plus automatic awareness of all 9 `stdlib/*.runelle` modules.
2. **Minimal Offline Server (`node cli.js lsp` / `node tools/lsp/bin.js`)** — Checksum-pinned offline core server providing diagnostics, Go to Definition, opt-in delimiter hints, opt-in `repeat` callback definitions, and opt-in open-buffer formatting.

## Production LSP 3.17 Server (`tools/lsp/runelle-lsp.js`)

Launch over stdio with `Content-Length` JSON-RPC 2.0 framing:

```sh
node tools/lsp/runelle-lsp.js
```

### Advertised LSP 3.17 Capabilities

| Capability | Method | Highlights |
| --- | --- | --- |
| Document Sync | `textDocument/didOpen`, `didChange`, `didSave`, `didClose` | Full-document sync with incremental change fallback and 64-doc LRU cap |
| Diagnostics | `textDocument/publishDiagnostics` | Checked pure/module/job diagnostics, delimiter recovery hints, multi-module dependency graph, and automatic fallback resolution of all 9 `stdlib/*.runelle` modules |
| Hover | `textDocument/hover` | Rich Markdown showing exact `fn`/`art` signatures, parameter & return types, `geis`/`requires`/`ensures` contract clauses, `struct`/`form` fields, `const`/`rune` values, stdlib module/export docs, and standard ↔ spell keyword cross-references |
| Completion | `textDocument/completion` | Triggered on `.` and `:`; dialect-prioritized keywords (`system`/`domain` prioritizes `art`, `form`, `rune`, `bind`, `grant`, `access`, `geis`; `program`/`module` prioritizes `fn`, `struct`, `const`, `let`, `export`, `import`, `geis`), in-scope symbols, all 9 `stdlib/*.runelle` module paths & exports, and struct/form `.field` completions |
| Document Symbols | `textDocument/documentSymbol` | Hierarchical `DocumentSymbol[]` tree (`system`/`program`/`module`/`domain`, `fn`/`art` with `geis` contract children, `struct`/`form` with field children, `enum`/`element` with variants, `const`/`rune`) |
| Workspace Symbols | `workspace/symbol` | Search across all open `.runelle` buffers and all 9 `stdlib/*.runelle` modules |
| Go to Definition | `textDocument/definition` | Checked definition resolution across local scopes, fields, callbacks, open workspace modules, and direct jumps into `stdlib/*.runelle` |
| Find References | `textDocument/references` | Scope-aware & cross-file reference search honoring `context.includeDeclaration` |
| Safe Rename | `textDocument/prepareRename`, `textDocument/rename` | Token & scope-aware `WorkspaceEdit` across open documents; cleanly rejects keywords, invalid identifiers, and name collisions with LSP `ResponseError` (`-32602`) |
| Formatting | `textDocument/formatting` | Canonical idempotent formatting via `tools/format/index.js` for programs, systems, jobs, standalone modules/domains, spell syntax, and preserved `//` comments |
| Semantic Tokens | `textDocument/semanticTokens/full` | LSP 3.17 delta-encoded tokens (`keyword`, `function`, `type`, `struct`, `parameter`, `variable`, `number`, `string`, `comment`, `operator`, `macro` for `geis`/`requires`/`ensures`, `property`, `enum`, `enumMember`, `namespace`) |
| Code Actions | `textDocument/codeAction` | Quick fixes for `PrivateExport` (insert `export`), spell/standard keyword mismatches (`requires` ↔ `geis`), missing `strings` header capability, and dialect refactor hints |

### Automatic Stdlib Awareness (9 Modules)

The production server indexes all 9 built-in scalar library modules directly from `stdlib/`:

- `stdlib/ascii.runelle` (`ascii`)
- `stdlib/bounds.runelle` (`bounds`)
- `stdlib/csv.runelle` (`csv`)
- `stdlib/decimal.runelle` (`decimal`)
- `stdlib/json.runelle` (`json`)
- `stdlib/math.runelle` (`math`)
- `stdlib/scalar.runelle` (`scalar`)
- `stdlib/signed.runelle` (`signed`)
- `stdlib/utf8.runelle` (`utf8`)

Open workspace buffers with the same module name always take precedence over on-disk `stdlib/` files.

### Initialization Options (`runelle-lsp.js`)

- `delimiterHints` (default `true`): include delimiter recovery hints alongside syntax diagnostics.
- `repeatDefinitions` (default `true`): resolve Go to Definition on `repeat(..., callback)` arguments.
- `autoResolveStdlib` (default `true`): resolve transitive `stdlib/*.runelle` imports automatically when not already open in the workspace.

### Editor Integration (VS Code & Generic LSP Clients)

See [`editors/vscode/README.md`](../../editors/vscode/README.md) for the VS Code extension scaffold (`package.json`, `language-configuration.json`, `syntaxes/runelle.tmLanguage.json`, `extension.js`).

For Neovim, Helix, Emacs (`eglot`/`lsp-mode`), or Zed, configure the language server command as:

```sh
node /path/to/Runelle/tools/lsp/runelle-lsp.js
```

---

## Minimal Offline Server (`node cli.js lsp` / `tools/lsp/bin.js`)

Run `node cli.js lsp` over stdio. The minimal server uses full-document sync and
advertises `definitionProvider` during initialization.

Set `initializationOptions.documentFormatting` to `true` for optional
[open-buffer formatting](../format/README.md#format-an-open-editor-buffer).
Clients must discard replies if the buffer has changed.

### Go to Definition

Open `examples/system/hero.runelle` and place the cursor on `power` or
`Hero` in the final return expression. Go to Definition selects the
name in the corresponding `art` or `form` declaration. Positions are
zero-based UTF-16 line and character pairs. Classic `fn` and `struct`,
generic calls and constructors with or without `generate` are supported.

On the same example, follow the `Hero` annotation in `power` to the form,
or `level` in `hero.level` to its field. Each step in a chain such as
`wand.core.level` uses the checked type of its receiver. Annotations for
local forms, enums and collections and concrete arguments like `Weapon`
in `choose<Weapon>` also link to their declarations.

For an imported function, open both `examples/system/main.runelle` and
`examples/system/math.runelle`. Select `twice` in either `access math.twice`
or the call inside `score` to jump to `export art twice`. Classic
`import` and `export fn` work the same way.

Navigation also works from checked `domain` and `module` buffers. With
`examples/modules/scoring.runelle` and `examples/modules/arithmetic.runelle`
open, follow `scale` in `score` to the export in arithmetic. From there,
follow `twice` to its private declaration in the same module.

Select a parameter use in an ordinary or generic function, or a payload
name in a match arm, to find its declaration in the current scope. In
`examples/system/greet.runelle`, follow `greeting` from the return statement
to its `bind` declaration or `input` from the read to the job parameter.
Job navigation also covers classic `let` bindings and helper parameters.
After a move, each name points to its own source binding.

The request checks the entire current program, module or job with the same
open dependencies used for diagnostics. A sibling module takes precedence
over a same-named module in another directory. The server returns a single
Location in the selected open buffer or null. It never opens a URI or
constructs a path from a module name. Imports of missing or private names
have no target. Invalid units, built-in types, generic type variables,
variant tags, constants, names inside string interpolation and implicit
contract results have no target.
Binding locations exist only for the duration of a definition request.

### Follow a repeat callback

Set `initializationOptions.repeatDefinitions` to the boolean `true` before
starting a session. Open this spell and use Go to Definition on `step` in
the last line.

```runelle
system
art step(x:Int,i:Int)->Int geis lt(i,9) { return add(x,i) }
return repeat(3,0,step)
```

The final argument links to the `art step` declaration. This also works
for classic `fn` callbacks and imported functions when their exporting
modules are open. Invalid programs and unavailable exports have no target.
This option affects only the final function name in a checked `repeat`.
Without it, ordinary call and binding navigation continue as before.

For optional syntax hints see [delimiter diagnostics](../delimiters/README.md).
