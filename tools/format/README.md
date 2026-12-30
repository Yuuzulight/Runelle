# Read-only Runelle source formatter

From a checkout containing this draft, run with Node 22.13 or later.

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

Both grammars reject comments. Comment delimiters inside string literals
are ordinary text. Comments outside strings cause refusal without output.
Standalone libraries need a consuming entry. Raw carriage returns outside
CRLF, invalid UTF-8, nonregular files and symlinks are refused. Each source
is bounded to 32,768 bytes and 8,192 UTF-16 units. The linker also enforces
16 libraries and 32,768 total units. Output must still fit these limits.

Formatting can change file hashes. Keep pinned sources, lockfiles and
evidence separate from formatted copies. This tool never updates them.

Run `node --test tools/format/format.test.js` for the focused tests.
