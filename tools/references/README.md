# Find checked references in open Runelle buffers

This source-only review adds a separate stdio endpoint. It requires the
checked repeat-callback definition patch on editor draft #240. The base
tree is `805a64a12f108b3dd6e740c5ef74bc19fffda89a`. Without that patch,
the older definition resolver misses bare callbacks. The ordinary
`node cli.js lsp`, installation files and checksums stay unchanged.

From the checkout root with Node 22.13 or later, launch

```sh
node --permission --allow-fs-read=. tools/references
```

Send framed LSP messages with `initializationOptions.references` set to
boolean `true`. Confirm `referencesProvider: true`. This option also enables
repeat callback definitions in this session. Open both documents with
integer versions using full text sync.

```runelle
domain math
export art step(x:Int,i:Int)->Int {return add(x,i)}
```

```runelle
system
access math.step
return add(invoke step(1,2),repeat(3,0,step))
```

For the entry URI `untitled:/book/spell`, send this JSON body in a
Content-Length frame.

```json
{"jsonrpc":"2.0","id":2,"method":"textDocument/references","params":{"textDocument":{"uri":"untitled:/book/spell","version":1},"position":{"line":2,"character":39},"context":{"includeDeclaration":true}}}
```

Expect four locations. The declaration comes first, followed by the
import, direct call and repeat argument in open-buffer and source order.
Set `includeDeclaration` to false for just the three uses. Coordinates
are zero-based UTF-16. Querying any of these four names finds the same
symbol. The resolver compares the checked declaration URI and position,
so identically spelled parameters and unrelated exports stay separate.

## Scope

Only uses resolved by Go to Definition participate. This covers checked
calls, imported callbacks, form constructors and annotations, fields,
parameters and job bindings. An unused declaration has no linked uses and
returns an empty array, even when declaration inclusion is requested.
No URI is opened, no source is run and no index persists between requests.

Send increasing full-document changes. Older changes are ignored. A request
can include an expected document version. A mismatch returns null. Partial
or unversioned snapshots suspend searches until repaired by a newer full
snapshot or close. Discard a reply if any relevant open buffer changed
while waiting. LSP locations do not carry versions.

The scan covers the server's retained buffers (up to 64). Limits are
8,192 UTF-16 units per document, 32,768 total, 1,024 per URI and 128 matching
identifier tokens. A limit violation, invalid position or nonidentifier
returns null. A malformed unit supplies no checked links. Syntax and type
diagnostics remain separate. This preview does not support
project-wide renaming.

## Verification

```sh
node --test tools/references/references.test.js tools/lsp/*.test.js
```

The protocol tests disable file writes and subprocesses in the server.
A test-only preload traps exported evaluator and host runner calls.

## Preview a local art rename

This extra opt-in is available only on the separate references endpoint.
Set both `initializationOptions.references` and
`initializationOptions.renamePreview` to boolean `true`. Check for
`capabilities.experimental.runelleRenamePreview`. There is no standard
rename provider, workspace edit or apply command.

Open `untitled:spell` at version 1 with these two LF-separated lines and
no final newline.

```runelle
system art step(x:Int,i:Int)->Int {return add(x,i)}
return repeat(3,0,step)
```

Send this private request in a Content-Length frame.

```json
{
  "jsonrpc": "2.0",
  "id": 7,
  "method": "runelle/renamePreview",
  "params": {
    "textDocument": {"uri": "untitled:spell", "version": 1},
    "expectedText": "system art step(x:Int,i:Int)->Int {return add(x,i)}\nreturn repeat(3,0,step)",
    "position": {"line": 1, "character": 18},
    "newName": "advance"
  }
}
```

The result identifies the original URI, version, old and new names and
lists proposed edits in ascending source order. Both ranges are zero-based,
end-exclusive UTF-16 spans in the original text. Here the two replacements
are line 0 columns 11–15 and line 1 columns 18–22. Each has `newText` equal
to `advance`. No buffer notification or file operation follows. On refusal
the result contains a reason and an empty `edits` array.

Only self-contained checked `system` entries qualify. Select a local
non-generic `art` with at least one linked use. Imports, exports and host
jobs are out of scope. The preview rejects ambiguous spellings anywhere in
the buffer, unsupported uses, contextual or reserved names, and collisions
even in another scope. Names must match `[A-Za-z_][A-Za-z_0-9]*`.
Up to 64 occurrences and 8,192 UTF-16 units before and after are supported.
The server checks every range against the resolved declaration and compares
the two checked graphs in memory after renaming the function map key.
String literals, line endings and whitespace outside edits stay unchanged.

Both the version and exact current text are required. Discard the preview
if the buffer changes or closes while waiting. Reopening with identical
text and version cannot be distinguished by those fields alone. Use the
editor's local document lifetime to reject such a late reply.

## Highlight a checked spell

Use the separate stdio endpoint from the checkout root with Node 22.13
or later.

```sh
node --permission --allow-fs-read=. tools/references
```

Set `initializationOptions.references` and `initializationOptions.semanticTokens`
to boolean `true`. Read `capabilities.semanticTokensProvider.legend` during
initialization. Only full-document tokens are offered. This option is
independent of rename preview.

Open this document as `untitled:glow` at version 1.

```runelle
system
form Glow(geis:Int)
art kindle(s:Glow)->Int geis lt(s.geis,9) {
  return invoke add(s.geis,1)
}
return invoke kindle(generate Glow(2))
```

Send this request over the framed connection.

```json
{"jsonrpc":"2.0","id":3,"method":"textDocument/semanticTokens/full","params":{"textDocument":{"uri":"untitled:glow","version":1}}}
```

The contract marker `geis` is a keyword. The field with that spelling is
a property at its declaration and both uses. Each five integers in `data`
give the line delta, start column delta, length, legend index and modifier
bits. On a new line the column is absolute. Positions and lengths use
UTF-16 code units. Bit 0 marks declarations.

The preview checks standalone `system` spells with ordinary functions,
forms, scalar constants and strings, including the existing ward and
weave profiles. It also marks checked job bindings and ownership uses.
It leaves punctuation and unclassified syntax to the editor. The stream
does not cover imports, modules, classic pure programs, byte input,
traits, generics, collections, enums or ambiguous contextual constants.

A string is one token including its quotes, raw escapes and interpolation.
Runelle does not allow multiline strings or comments outside literals.
Invalid source keeps the original diagnostics and returns null for tokens.
Clear obsolete highlighting on null. The same applies to unsupported
units, more than 8,192 UTF-16 units, lone CR, partial sync and closed
documents. The optional request version must match the current full
snapshot. Discard replies after a subsequent edit or reopening the URI.

This patch is relative to the frozen rename preview tree
`446c475f5308b0a6ac60609e9d9225d46d1e1d2b` and changes only this
directory. It installs no grammar or extension and performs no file edits.
