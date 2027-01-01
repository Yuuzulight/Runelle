# Native Stage-6 LSP workspace options

By default, `runelle2-lsp --stdio` analyzes only open buffers. Both options below are process arguments. A JSON-RPC request cannot add files to the index. The server never writes edits or executes source.

## Read-only startup modules

```sh
runelle2-lsp --stdio --module "/absolute/path/pricing rules.runelle" --module /absolute/path/units.runelle
```

Choose up to eight trusted, normalized, absolute paths to regular UTF-8 `.runelle` files, each at most 262144 bytes. Each must declare a distinct module or domain and expose at least one indexed export. Invalid startup modules stop the server with status 2. The editor checks lexical and structural errors, not full compiler validity. Use a stable local directory controlled by the launcher. The server checks for symlinks before opening, but cannot prevent concurrent path replacement. Avoid junctions and network mounts.

These are snapshots. There is no directory scan, import-driven loading, save-time reread or watcher. Open buffers take precedence by exact file URI or declared module name. Closing a buffer restores the startup snapshot. Restart to pick up on-disk changes. Use the same percent-encoded file URI spelling for open files as for locations received from the server.

Snapshots participate in import resolution, completion, hover, definition, references, effects and workspace symbol lookup. Only open documents receive diagnostics or answer text-document requests. Exceeding an open-document resource limit disables snapshot resolution and exported-function rename until restart.

## Versioned open-module rename

```sh
runelle2-lsp --stdio --open-module-rename
```

Use this mode only when **all consumers are open and synchronized**. It requires client support for `workspace.workspaceEdit.documentChanges`. It is unavailable when startup modules are supplied. Existing local rename remains separate.

Use `textDocument/prepareRename` and `textDocument/rename` on an exported top-level function, its import selector or a direct call. The server refuses detected errors, shadows, collisions, unsupported bindings, indirect uses and reserved identifiers. Resolution uses the editor index. Review the proposed edits and check with the compiler before accepting.

For stale-input protection, include `textDocument.version` and optionally `params.openVersions`, an object mapping **every** open URI to its integer version. Mismatch returns ContentModified (-32801). Without these optional fields the server uses the latest received full buffers. Each returned TextDocumentEdit includes its version. Discard the whole response if the open set or any buffer changed during the request, including close and reopen with a reused version. The server cannot detect client changes still in flight or references outside the open set.
