# Read-only Runelle source formatter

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
There is no implicit file search and no write option. To save the output,
redirect it to a **different** file. Shell redirection to the input path
would truncate it before Node starts.

`--check` prints no source. Exit 0 means the selected unit already matches.
Exit 1 and `NeedsFormatting` mean its layout would change. Invalid input,
usage or failed checks exit 2 with a diagnostic on stderr.

## What changes

The formatter adjusts spaces, two-space block indentation and contract
continuations. It keeps blank lines, LF or CRLF endings, final newline
presence, token spellings and literal text including escapes and holes.
For example, `art cast(x:Int)->Int{return invoke add(x,1)}` becomes
`art cast(x: Int) -> Int { return invoke add(x, 1) }`. It keeps existing
line breaks so source locations remain stable.

Checked classic and themed pure entries, explicit module and domain graphs,
and host jobs use the existing front ends. The tool compares token streams
including template data and lines, compares checked trees or host plans,
and requires a second formatting pass to be identical before writing stdout.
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
evidence separate from formatted copies. This tool never updates them.

For example, the checked `stdlib/json.runelle` library is close to the
unit limit. Formatting it through a valid importer would exceed 8,192
units, so selecting that library exits 2 with `FormattedSourceLimit`.
Its importer can still be formatted independently.

## Qualification

From the repository root run

```sh
node --test tools/format/format.test.js tools/format/corpus.test.js tools/format/cli.test.js
```

The corpus tests use the interpreter for known fixtures only. They compare
values and fault details, including overflow, division and fuel exhaustion.
Host jobs are compared as checked plans without calling host services.
The CLI tests use temporary paths with spaces, deny subprocesses and
writes in formatter children, and verify that original bytes stay intact.
