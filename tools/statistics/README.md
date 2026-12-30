# Offline statistics staging trial

From a trusted checkout on Windows x64 or Linux x64, use Node 22+ and
an existing private parent directory. The destination must be new.

```sh
node tools/statistics/stage.js "../Runelle statistics"
cd "../Runelle statistics"
node cli.js experimental-statistics examples/statistics/digits.runelle --input examples/statistics/sample.txt stdlib/ascii.runelle stdlib/bounds.runelle
```

Expect `bytes=10 digits=4 digitSum=12`. Use `run-modules` in place of
`experimental-statistics` for the ordinary interpreter. The native path
keeps the pinned source graph, regular 0–256 byte input and the original
host checks. Install trusted local MSVC x64 tools and Windows SDK in
standard locations on Windows, or GNU binutils in `/usr/bin` with an
executable local `/tmp` on Linux. No tools are fetched or bundled.

The copy contains 23 shared files plus six Linux files or nine Windows
files. Move it as a unit on the same host. Staging checks the SHA-256
inventory before writing and verifies the copied bytes. The inventory
assumes the staging tool and checkout are trusted. Keep the copy private
and trusted after staging. Only the statistics commands and the example's
interpreter path are qualified here. Other CLI features may need files
that are absent. Existing installation profiles remain separate.

Run `node --test tools/statistics/stage.test.js` from the checkout to
exercise the copy after relocation, refusals and integrity checks.

## Optional prelinked Linux x64 trial

On a trusted Linux x64 build host with Node 22.13+ and GNU binutils,
stage a new private directory. This mode has a separate, full-file
ELF pin. A toolchain producing different bytes will fail verification.

```sh
node tools/statistics/stage.js --linux-image "../Runelle image"
cd "../Runelle image"
node cli.js experimental-statistics examples/statistics/digits.runelle --input examples/statistics/sample.txt stdlib/ascii.runelle stdlib/bounds.runelle
```

The 31-file directory can be moved as a unit. Runtime needs Node, Linux
x64 and an executable local `/tmp`. The native route uses no assembler,
linker, C or Rust toolchain at runtime. Keep all JavaScript and package
files trusted. This is a local staging trial with no signing or installer.

The original #221 builder at `b1f71994815d00b3a01b5215a492ee1a54a85a08`
produced an identical 15,376-byte static ELF for empty and full inputs
with Debian GNU binutils 2.44. Its SHA-256 is
`c1939e10fabfa5881a97bed67b14f0036802dfe73ecc842ec6826cee3e3071a1`.
Staging repeats both builds, including the independent assembly,
object and linked-image checks. Only the image prefix installs the
adapter at the Linux backend path. It retains the original source module
as `statistics-linux-source.js` for input, object and result validation.

The CLI accepts the same three pinned sources and 0–256 byte input.
The adapter verifies the complete fixed data file, compares the
generated object against its code and checks the private executable
copy before running it. A missing or altered image fails closed.
There is no image path option or rebuild fallback. Windows source
staging remains the default. The explicit Windows image trial below
requires MSVC and the SDK only on the builder.

Run `node tools/statistics/probe-linux-image.js` from the checkout on
the build host for the relocation, parity and refusal checks. The
negative cases use Node permissions to prohibit child execution.

## Optional prelinked Windows x64 trial

On a trusted Windows x64 builder with Node 22.13+, MSVC and the Windows
SDK in standard locations, stage a fresh private directory.

```powershell
node tools/statistics/stage.js --windows-image "../Runelle PE"
cd "../Runelle PE"
node cli.js experimental-statistics examples/statistics/digits.runelle --input examples/statistics/sample.txt stdlib/ascii.runelle stdlib/bounds.runelle
```

Move all 34 files together. The trusted Windows x64 runtime needs Node,
a standard system root and a private executable temporary directory.
The application expects the original pinned sources and 0–256 input
bytes. The ordinary source staging command still uses local MSVC.

Two builds must reproduce the entire independently pinned PE from the
original #225 source path, including the caller and import table. Each
build retains MASM, COFF and link checks. A different SDK or linker may
produce a different image and fail closed. The adapter verifies the data
file and its private executable copy, checks both embedded leaves, then
uses the original 264-byte frame and full 240-byte result verification.
No executable path or digest is accepted from the CLI. There is no
rebuild fallback. The prefix and its JavaScript must remain trusted.

Use `node tools/statistics/probe-windows-image.js` on the build host for
relocation, fixed inputs, audited child launches and refusal checks.

## Source inventory version

This draft stages only `statistics-formatter-source-v1`. The check runs
before any inventory entry is copied. This profile updates only the shared
`cli.js` digest for the formatter help, dispatch and doctor changes. The
formatter is still checkout-only. The staging test reconstructs the exact
`statistics-records-source-v1` inventory from #294 at
4fb301f7854ebf3d5f6bf354700a9497cd1a757b before checking the earlier
four record pins. To reproduce the original inventory,
use a separate checkout at 310dfa227d661d184d945508ba2c2439a815be53.
Never mix staging scripts and inventories between profiles. The executable
image pins and the set of installed paths are unchanged. See
[the record and ELF audit](../elf-equivalence/records.md).
