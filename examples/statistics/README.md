# ASCII digit statistics

From the repository root, check the module graph and run the example.

```sh
node cli.js check-modules examples/statistics/digits.runelle stdlib/ascii.runelle stdlib/bounds.runelle
node cli.js run-modules examples/statistics/digits.runelle --input examples/statistics/sample.txt stdlib/ascii.runelle stdlib/bounds.runelle
```

Expected output is `OK` and then `bytes=10 digits=4 digitSum=12`. The sample
includes one trailing LF. Replace the input path with a regular binary file.
The CLI reads the bytes and prints the returned string with a newline.
Runelle counts individual ASCII digits and sums their numeric values, so
the adjacent digits in 12 contribute 3. NUL, non-ASCII bytes and malformed
UTF-8 count toward length but never match. Empty files report three zeros.
Missing input raises `MissingInput`, and 257 bytes or more raise `InputLimit`.

The program scans complete 16-byte batches followed by the remainder.
Each batch builds Sample records, filters with the imported digit predicate,
maps into Values, then folds into a running sum. An empty remainder performs
no reads. A full batch uses 136 push slots and at most 16 each for filter
and map. All 256 bytes fit in at most 2,688 shared slots. The existing
4,096-slot, 10,000-fuel and 4,096-byte string budgets remain in force.

PR 33 at `621cd657` supplies the iterator methods. Only `stdlib/ascii.runelle`
and its dependency `stdlib/bounds.runelle` were copied unchanged from PR 25
at `fdcb3135` (original commit `4fefffc4`). Both paths must be supplied.
There is no implicit library search. The optional `--input` argument belongs
immediately after the entry in run-modules only. Plain run cannot link
imports. Proof, replay and pure native/Wasm emission reject these imports
with `UnsupportedModules`. No language feature or resource limit changes.

The guarded serial fixture command is
`node --permission --allow-fs-read=. statistics.test.js`.
The separate PowerShell CLI fixtures use the serial runner's throwing
admission check before every Node process. In a guarded session with that
function defined, run
`./examples/statistics/check-cli.ps1 -Admit { Confirm-RunelleAdmission }`.
The fixtures check the exact exit code and both streams separately. Success
writes one line to stdout and leaves stderr empty. Failure writes one line to
stderr and leaves stdout empty. The four characters `é2€7` occupy seven UTF-8
bytes, so the expected report is `bytes=7 digits=2 digitSum=9`. The fixture
writes the raw bytes directly, just as it does for malformed input. Other
cases cover argument counts, error order and legacy invocation, including a
first library literally named `--input` passed as `./--input`.

## Experimental statistics on the current host

From a trusted full checkout with the platform tools described below, run

    node cli.js experimental-statistics examples/statistics/digits.runelle --input examples/statistics/sample.txt stdlib/ascii.runelle stdlib/bounds.runelle

Expect `bytes=10 digits=4 digitSum=12`. Append `--format=json` to get the same
result with `command` set to `experimental-statistics`. The running Node
process must be Windows x64 or Linux x64. macOS and other architectures
return `UnsupportedTarget` before opening files. There is no target flag.
Source-only installs without the backend return `UnsupportedProfile` on a
supported host. Only the pinned entry and ordered libraries above and a
regular input file of 0 through 256 bytes are accepted. Use `run-modules`
for the portable interpreter.

## Experimental Windows x64 checkout command

A separate opt-in command runs this one pinned program through the
[bounded native compiler](../../compiler/experimental/FORM_WIN64_PADDING.md).
Use a trusted full checkout, x64 Node 22.23 or later on Windows x64, MSVC
x64 C++ tools including ml64 and link, and the Windows SDK x64 import
library under standard Program Files roots. Run from the repository root.

    node cli.js experimental-win64-statistics examples/statistics/digits.runelle --input examples/statistics/sample.txt stdlib/ascii.runelle stdlib/bounds.runelle

Expect `bytes=10 digits=4 digitSum=12`. Append `--format=json` for the
standard CLI envelope. To reproduce the 35-byte test use a fresh filename.

    node -e "require('fs').writeFileSync('digits.bin',Buffer.from(Array.from({length:35},(_,i)=>48+i%16)),{flag:'wx'})"
    node cli.js experimental-win64-statistics examples/statistics/digits.runelle --input digits.bin stdlib/ascii.runelle stdlib/bounds.runelle

Expect `bytes=35 digits=23 digitSum=93`. The command takes a regular
binary file of 0 through 256 bytes. The entry and two libraries must
match the checkout's pinned contents in that order, allowing CRLF line
endings. No toolchain override, external object, executable, output path,
callback, host grant, target selector or custom fuel is accepted.
Unsupported hosts return `UnsupportedTarget`. Changed source returns
`UnsupportedStatisticsSource` on a supported host. There is no fallback.
Use the existing `run-modules` interpreter for the portable invocation.

Each invocation compiles and links afresh. The runner pins the generated
objects, template and caller, checks both code streams against separate
ML64 witnesses, and checks their linked PE ranges and entry point. Only
then does it supply a private 264-byte frame through a standard input
handle. Input data never enters assembly or command arguments. The fixed
caller checks guards and register preservation. The CLI checks the native
record against the source model and the original expression schedule
before returning the decoded Text1 result. Temporary files are removed
on completion. Use a trusted local temporary directory and installed
toolchain. This is an application experiment with verification overhead,
not a general native module runner or an installed release profile.

[Windows x64 qualification](https://github.com/Yuuzulight/Runelle/actions/runs/52548903794/job/162585752697)
passed 43 tests with zero skips at 765246d7b8e5207315ebf7fb473f9d8c55bfa90c.
Nine synthetic CLI inputs matched the interpreter, including the 35-byte
case and three 256-byte inputs. The Linux checks cover strict refusal,
the portable interpreter, local verification and offline package closure.
They do not establish native CLI support on Linux or macOS.

## Experimental Linux x64 checkout command

From a trusted full checkout on Linux x86-64 with Node 22+ and GNU
binutils in `/usr/bin`, run

    node cli.js experimental-linux-x64-statistics examples/statistics/digits.runelle --input examples/statistics/sample.txt stdlib/ascii.runelle stdlib/bounds.runelle

Expect `bytes=10 digits=4 digitSum=12`. The same 35-byte fixture from the
Windows instructions produces `bytes=35 digits=23 digitSum=93`. Append
`--format=json` for the standard envelope. The input is one regular binary
file of 0 through 256 bytes. The entry and both ordered libraries must
match the three pinned sources, with CRLF normalization allowed.

| Command | Host and scope |
| --- | --- |
| `run-modules` | Portable interpreter with its ordinary checked module profile |
| `experimental-statistics` | Selects the Windows x64 or Linux x64 profile below |
| `experimental-win64-statistics` | Windows x64 checkout, pinned statistics program, MSVC tools and SDK |
| `experimental-linux-x64-statistics` | Linux x64 checkout, same pinned program, GNU ELF tools |

No experimental statistics command falls back to interpretation. Wrong hosts
return `UnsupportedTarget` and changed programs on supported hosts return
`UnsupportedStatisticsSource`. The existing scalar `native` and `build`
commands retain their original scope. No statistics command installs
an executable, exposes external object loading or changes module grants.

### Linux verification and limitations

The Linux route retains the #183 ModuleText1 emitter, independent parser
traversal and SysV ABI probe present in #211. Its standalone ELF object
checker matches #196 at 2752a4bb4318ce0d7678e11205b57b16843576fd.
The separate #196 compiler optimizations are outside this route.

Every invocation compiles and links afresh. It needs a trusted system
installation of as, readelf, objcopy, ld, nm and objdump, and an executable
local /tmp. The runner uses absolute tool paths and a restricted child
environment. It verifies the pinned object, compares its instructions
with independently assembled code and checks the linked execute symbol,
entry point, program headers, permissions and complete executable segment.
A different toolchain layout can fail verification. The fixed static
caller reads a 264-byte frame through standard input, checks its version,
length and padding, then passes a by-value copy with 10,000 fuel to the
ABI probe. The CLI checks all 80 result bytes against the source model
before returning the decoded native string. Temporary files are removed
on completion. There is no general native module or macOS statistics path.

[Linux x64 qualification](https://github.com/Yuuzulight/Runelle/actions/runs/52550381336/job/162590854200)
passed at 4b62c24e9a2a1009d1d50b1c17591066ede3a03d on Ubuntu 24.04 with
GNU binutils 2.42. Both native tests and 26 CLI, profile and package tests
passed without skips. The native suites checked 7,617 records. Sixteen
fixed CLI inputs matched the interpreter, including empty, 35-byte and
three different 256-byte inputs. The same checks passed locally with
GNU binutils 2.44. This Linux job did not requalify the Windows runtime.
