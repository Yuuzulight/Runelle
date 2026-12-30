# Runelle source formatter

From a checkout containing this draft, run with Node 22.13 or later.

```sh
node cli.js format --help
node cli.js format examples/system/geis-invoke.runelle
node cli.js format --check sum.runelle
node cli.js format --library examples/system/main.runelle examples/system/math.runelle
```

The CLI loads the same formatter in process. Text mode writes exactly the
formatted bytes, including the original final newline choice. Use
`--format=json` for the CLI envelope. A successful check is silent in text
mode and returns `OK` in JSON. The main CLI exits 1 for `NeedsFormatting`
and for other errors. Check the diagnostic code to distinguish them.
`format --help --format=json` reports `result.entryPresent` without loading
the tool. Source installs without this optional entry return
`UnsupportedProfile` for a format request.

## Format an open editor buffer

Start `node cli.js lsp` or `node tools/lsp/bin.js`. Include
`"initializationOptions": {"documentFormatting": true}` in the initialize
parameters. Check for `documentFormattingProvider: true` in the response.
Without this option or the optional formatter files, the capability is
absent. There is no automatic formatting on save.

Open a document with an integer version and send full text on every
change with increasing versions. For example, after opening version 7
send this request in a Content-Length frame.

```json
{"jsonrpc":"2.0","id":4,"method":"textDocument/formatting","params":{"textDocument":{"uri":"untitled:spell","version":7},"options":{"tabSize":2,"insertSpaces":true}}}
```

Standard clients can omit the request's `textDocument.version`. The server
uses the latest synchronized snapshot. An explicit version must match.
The response is an empty array or a single full-document edit with UTF-16
positions and the same bytes as CLI formatting. Layout always uses the
formatter's two-space style and preserves line endings and final newline
presence. The server sends no workspace edits and never applies the result.
**Discard a reply if the buffer changed since the request.** Standard LSP
text edits do not carry a version. Send the applied text in a new full
change notification before requesting another edit.

Older changes cannot overwrite newer snapshots. Partial or unversioned
changes suspend formatting until a newer full snapshot arrives. Closed,
evicted, invalid, oversized or already formatted documents receive no
edits. Diagnostics still come from document synchronization. Graphs use
only open buffers with the diagnostic resolver's sibling preference.
A module needs a valid open consumer selecting its exact URI. No URI is
opened on disk. Formatting neither executes source nor invokes host jobs.

## Standalone entry point

The original command keeps its own exit codes.

```sh
node tools/format examples/system/geis-invoke.runelle
node tools/format --check sum.runelle
node tools/format examples/system/main.runelle examples/system/math.runelle
node tools/format --library examples/system/main.runelle examples/system/math.runelle
```

The default prints the formatted entry to stdout. Supply every required
library explicitly after the entry. Use `--library` to print the first
library instead, with the entry and all dependencies still checked.
There is no implicit file search. Never redirect stdout to the input path.
The shell would truncate it before Node starts.

Both commands accept an explicit `--write` instead of `--check`. For example,
`node cli.js format --write spell.runelle` replaces just the entry.
Add `--library` to replace only the first supplied library. A successful
write is silent in text mode and returns `OK` in CLI JSON mode. Unchanged
sources are left in place. Invalid input, including a broken dependency,
produces a diagnostic before any output file is created.

### Write limits

Use ordinary local files in a trusted directory with a single writer.
Use canonical paths for all inputs. Write mode rejects parent traversal
(`..`), symlinks and redirected paths, including directory symlinks.
On Windows use local drive paths without device names, alternate streams
or trailing spaces or dots. The selected file must have a single link,
write bits and no setuid, setgid or sticky bits, even for a no-op write.

The first read records file and parent directory identity and checks
the opened descriptor. After formatting, the tool stages a verified copy
in an exclusive sibling file. It rechecks each dependency, the staged
output and finally the selected input against their bytes, identities,
size, mode, owner, group and modification and change times. Observed
changes abort replacement with `SourceChanged`. A failed rename leaves
the input in place. Cleanup only attempts to unlink the staging path
when it still identifies the created file.

**There is no atomic compare-and-replace.** Rename is separate from the
last check. A racing writer can still lose changes in this interval.
Directory and temporary name checks also have race windows. These checks
cannot protect against hostile processes, and no lock or crash recovery
is provided.

The new file must match the original mode, uid and gid as reported by
Node. On POSIX, if umask removed bits, the tool restores them through the
open descriptor or fails with `UnsupportedMetadata`. Windows exposes
limited mode and ownership information. Replacement creates a new file
with new timestamps. ACLs, extended attributes, Windows security descriptors
and alternate streams are outside this guarantee. Use stdout when these
matter, or when several processes may edit the same files.

`--check` prints no source. Exit 0 means the selected unit already matches.
Exit 1 and `NeedsFormatting` mean its layout would change. Invalid input,
usage or failed checks exit 2 with a diagnostic on stderr.

## What changes

The formatter adjusts spaces, two-space block indentation and contract
continuations. Multiline calls under `geis` align their closing delimiter
with the clause. A leading field projection after a multiline `repeat`
is indented one level. It keeps blank lines, LF or CRLF endings, final newline
presence, token spellings and literal text including escapes and holes.
For example, `art cast(x:Int)->Int{return invoke add(x,1)}` becomes
`art cast(x: Int) -> Int { return invoke add(x, 1) }`. It keeps existing
line breaks so source locations remain stable.

Checked classic and themed pure entries, explicit module and domain graphs,
and host jobs use the existing front ends. The tool compares token streams
including template data and lines, compares checked trees or host plans,
and requires a second formatting pass to be identical before printing or replacing any file.
It never evaluates the supplied program or invokes host operations.

[The grammar](../../SPEC_1_0.md#2-source-dialects--grammar-baseline)
and [dialect notes](../../SYSTEM.md) exclude comments. The host tokenizer
in `runelle/check.js` skips horizontal whitespace and counts newlines.
The pure tokenizer in `runelle/strings.js` additionally masks literals
under a `strings` header. Neither skips comments. Outside strings, markers
such as `//`, `/* ... */`, `#` and `--` fail checking. A failure in any
supplied dependency also stops output. Inside strings these characters,
escapes and interpolation are copied with their original spelling.

This tool covers the JS front ends used by `check` and `check-modules`.
Other grammars such as the bootstrap compiler's low-level instructions
and isolated fragments have no separate formatter here.
Standalone libraries need a consuming entry. Raw carriage returns outside
CRLF, invalid UTF-8, nonregular files and symlinks are refused. Each source
is bounded to 32,768 bytes and 8,192 UTF-16 units. The linker also enforces
16 libraries and 32,768 total units. Output must still fit these limits.

Formatting can change file hashes. Keep pinned sources, lockfiles and
evidence separate from formatted copies. Do not select a pinned file for writing.

For example, the checked `stdlib/json.runelle` library is close to the
unit limit. Formatting it through a valid importer would exceed 8,192
units, so selecting that library exits 2 with `FormattedSourceLimit`.
Its importer can still be formatted independently.

## Qualification

From the repository root run

```sh
node --test tools/format/format.test.js tools/format/corpus.test.js tools/format/cli.test.js tools/format/spell.test.js tools/format/write.test.js tools/format/document.test.js tools/lsp/lsp.test.js
```

The corpus tests use the interpreter for known fixtures only. They compare
values and fault details, including overflow, division and fuel exhaustion.
Host jobs are compared as checked plans without calling host services.
The CLI tests use temporary paths with spaces, deny subprocesses and
writes in read-only formatter children, and limit write tests to temporary
directories. Generated spell cases compare checked trees, tokens, results,
parser diagnostics and second-pass output.
