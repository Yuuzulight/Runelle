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
