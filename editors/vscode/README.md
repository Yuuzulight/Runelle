# Runelle VS Code Extension

First-class VS Code editor support for **Runelle** in both **standard** (`program`, `module`, `fn`, `struct`, `const`, `let`, `import`, `export`, `requires`, `ensures`) and **spell-like** (`system`, `domain`, `art`, `form`, `element`, `rune`, `bind`, `grant`, `access`, `geis`, `generate`, `invoke`) dialects.

## Included Files

- `package.json` — VS Code extension manifest registering the `.runelle` language, grammar, commands, and LSP settings.
- `language-configuration.json` — Line comments (`//`), bracket matching, auto-closing pairs, folding markers, and indentation rules.
- `syntaxes/runelle.tmLanguage.json` — TextMate grammar covering standard & spell keywords, `geis`/`requires`/`ensures` contracts, types, built-in scalar/collection operators, job units, string interpolation (`${var}`), and comments.
- `extension.js` — Language client entrypoint spawning `node tools/lsp/runelle-lsp.js` over stdio.

## Quick Setup

### Grammar-Only Local Install (Zero npm Dependencies)

Symlink or copy `editors/vscode` into your VS Code extensions directory:

```sh
ln -s "$(pwd)/editors/vscode" ~/.vscode/extensions/runelle-vscode
```

Reload VS Code (`Developer: Reload Window`) to activate `.runelle` syntax highlighting and bracket/comment configuration immediately.

### Full LSP 3.17 Activation

The Runelle LSP 3.17 server (`tools/lsp/runelle-lsp.js`) itself has **zero external npm dependencies** and runs directly on Node.js 22+:

```sh
node tools/lsp/runelle-lsp.js
```

To connect the VS Code extension client to `tools/lsp/runelle-lsp.js`:

1. Install the VS Code language client bridge inside `editors/vscode/` (or use any generic VS Code LSP client extension):
   ```sh
   cd editors/vscode
   npm install vscode-languageclient
   ```
2. Open the Runelle repository in VS Code and launch an Extension Development Host (`F5`), or symlink `editors/vscode` into `~/.vscode/extensions/runelle-vscode`.
3. Open any `.runelle` file (for example `examples/system/geis-invoke.runelle`, `examples/system/hero.runelle`, `stdlib/json.runelle`, or `stdlib/math.runelle`).

### Native Stage-6 server on Linux x64

[Install the developer tools](../../tools/stage6/NATIVE.md) and set
`runelle.lsp.nativeBinaryPath` in your user settings to the absolute path
of the installed `bin/runelle2-lsp`. Restart the client. The extension
launches the executable over stdio and still uses the VS Code language
client bridge. Leave the setting empty to retain the hosted server.
The native server uses open documents only. The feature list below
describes the hosted server.

## Extension Settings

| Setting | Default | Description |
| --- | --- | --- |
| `runelle.lsp.nativeBinaryPath` | `""` | Explicit stdio executable for native mode. |
| `runelle.lsp.nodePath` | `"node"` | Node.js binary used to launch the server. |
| `runelle.lsp.serverPath` | `"tools/lsp/runelle-lsp.js"` | Path to the stdio server (use `tools/lsp/bin.js` for the minimal offline server). |
| `runelle.lsp.delimiterHints` | `true` | Emit non-destructive delimiter hints on syntax errors. |
| `runelle.lsp.repeatDefinitions` | `true` | Follow Go to Definition on `repeat(..., callback)` arguments. |
| `runelle.lsp.autoResolveStdlib` | `true` | Automatically index and resolve all 9 `stdlib/*.runelle` modules. |
| `runelle.lsp.trace.server` | `"off"` | JSON-RPC message trace level (`off`, `messages`, `verbose`). |

## Supported LSP 3.17 Features

- **Diagnostics** (`textDocument/publishDiagnostics`) with cross-module & automatic 9-module stdlib resolution
- **Rich Markdown Hover** (`textDocument/hover`) with signatures, `geis`/`requires`/`ensures` contracts, struct/form fields, const/rune values, stdlib docs, and standard ↔ spell keyword cross-references
- **Context-Aware Completion** (`textDocument/completion`) with dialect-prioritized keywords, in-scope symbols, all 9 `stdlib/*.runelle` modules/exports, and `.field` dot completion
- **Document & Workspace Symbols** (`textDocument/documentSymbol`, `workspace/symbol`)
- **Go to Definition & Find References** (`textDocument/definition`, `textDocument/references`)
- **Safe Rename** (`textDocument/prepareRename`, `textDocument/rename`) with collision & keyword rejection
- **Canonical Formatting** (`textDocument/formatting`) via `tools/format/`
- **Semantic Tokens** (`textDocument/semanticTokens/full`) with delta encoding (`geis` highlighted as `macro`)
- **Code Actions** (`textDocument/codeAction`) for `PrivateExport`, dialect mismatches, and missing `strings` header flags
