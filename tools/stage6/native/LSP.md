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

## Opt-in Runelle server

Install a target-linked kit with `python -I tools/stage6/install-native.py --with-cores PREFIX`.
Configure the editor to spawn one of these commands over binary stdio.

```sh
runelle2-lsp-core --stdio
runelle2-lsp-core --stdio --module "/absolute/path/pricing rules.runelle"
runelle2-lsp-core --stdio --open-module-rename
```

The installed core handles JSON-RPC framing, initialization, incremental or
full document synchronization, definition, references, prepareRename, rename, shutdown
and exit in compiled Runelle. Its private C++ adapter sets binary stdin on
Windows and reads only regular, explicit startup files. Use trusted stable
local paths, without links. No workspace scan, client-driven file loading,
source execution or edit application occurs. Use the existing
`runelle2-lsp --stdio` for diagnostics, hover, completion, other
requests or broader grammar support. Neither server delegates requests.

The core accepts up to 16 open buffers and eight startup snapshots. An open
URI overrides its snapshot until close. The total source analyzed per query
is bounded at 64 KiB and 4096 tokens. A message must fit 1 MiB, 4096 JSON
values and 256 fields per object. Use nonnegative 32-bit signed integer
versions. Requests may have string or nonnegative integer IDs.

Changes apply in order using UTF-16 ranges, including CRLF and non-BMP
characters. Stale versions are ignored. Invalid edits leave the affected
document unavailable until a newer full synchronization. A malformed packet
or untracked open set can require restarting. Include `textDocument.version`
and the optional complete `openVersions` map described above. Discard any
reply after a local change or close/reopen, even with a reused version.

Lookup covers a conservative subset of program/module units, a single
direct import per unit, and simple i64 functions with zero or one argument,
return expressions and direct calls.

Find References (`textDocument/references`) requires a Boolean
`context.includeDeclaration`. The server returns locations in URI and
source order across synchronized buffers and explicit startup snapshots.
Navigation follows acyclic module chains, but a caller sees only its own
functions and direct imports. Unrelated modules may reuse a name. A
missing, ambiguous or unsupported binding yields no locations. A stale
version yields ContentModified. Limits include 256 symbol occurrences and
128 matches. The core does not report partial results.

### Preview a rename across an import chain

Launch with `--open-module-rename`, negotiate `documentChanges` and open
every consumer. Startup snapshots disable edits. For both prepareRename and
rename, supply the active `textDocument.version` and a complete
`params.openVersions` map including unchanged consumers and unrelated open
documents. For example, if shop imports rates and rates imports prices,
a rename on the exported function in prices can use these parameters.

```json
{
  "textDocument": {"uri": "file:///prices.runelle", "version": 5},
  "position": {"line": 1, "character": 10},
  "newName": "bill",
  "openVersions": {
    "file:///prices.runelle": 5,
    "file:///rates.runelle": 7,
    "file:///shop.runelle": 3
  }
}
```

Omit `newName` for prepareRename. Missing version data retains the older
one-hop, unique-name restrictions. A supplied stale or incomplete map
returns ContentModified. The core checks the whole acyclic workspace and
re-resolves bindings in a temporary token table before producing a preview.
Only the declaration and calls bound to it receive edits. A function with
the same spelling in an unrelated module stays unchanged. The new spelling
must be unused across the workspace. Unsupported programs, import aliases,
selective dotted imports, shadows and conflicts refuse the entire rename.
This bounded index cannot certify compiler or linker acceptance.

**Preview only.** The server never applies edits or writes files. Before
using a reply, recheck the complete open set, versions and document
identities, including close/reopen and alternate URIs for the same file.
Discard all staged changes on any mismatch. Use a client transaction with
rollback if applying across files. The server cannot provide atomic disk
replacement or undo an editor's partial application.

For an installed comparison, run
`python -I tests/native-lsp-core.py PREFIX/bin/runelle2-lsp-core PREFIX/bin/runelle2-lsp`
with the executable extensions appropriate to the host.
