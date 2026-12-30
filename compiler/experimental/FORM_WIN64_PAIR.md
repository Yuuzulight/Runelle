# Private Win64 PairInput3 weighted fold

Base #262 at 2df3bf4f3ca7e9bab7a516f62b538fb4374db757. Follow
[the ordinary Bytes example](FORM_PAIR_VARIABLE.md) to check and run
variable-input.runelle through the interpreter. From the checkout root run

    node --test compiler/experimental/form-pair-variable.test.js compiler/experimental/form-record-objects.test.js compiler/experimental/form-win64-pair.test.js

Only the Windows x64 native test builds and launches a trusted caller.
Require ML64, LINK and the SDK from the existing tool discovery helper.
On Linux x64 GNU as and ld i386pep verify a standalone leaf in a PE
container offline. Its entry address is a symbol check only. Never launch
this container. The leaf expects a private caller. The Linux checks do
not demonstrate Windows execution.

## Domain and ownership

The previous Linux entry uses EDI and stack arguments with no Windows
home space or unwind data. A COFF header alone cannot adapt it. This
separate direct leaf accepts only the fully checked signed little-endian
decoder, Bool then Int record, append step and indexed active-row fold
of variable-input.runelle, including consistent nominal renames. It
requires the exact bound PairInput3 wire and independently derived slot
plan. There are no general callback calls, borrowed references, module
imports, arbitrary input programs or public profile changes.

The fixed harness applies the source descriptor, canonical Boolean,
version, size, padding and count checks twice via separate host paths
before assembly of any caller. The leaf relies on that admission for
nominal identity and canonical flags. It rechecks both versions, sizes,
capacity, count and tail before processing any rows. Its ABI uses ECX
fuel from 0 through 10000, RDX pointing to the caller's detached 264-byte
frame, and R8 to disjoint writable scratch. It clears 80 bytes, writes
completed count at 0 and eight-byte slots at 8 through 71. Input row i
starts at 12 + 8i, ending before the descriptor. The existing scan probe
checks the input copy, guards, stack, nonvolatile registers and untouched
56-byte suffix. Only the packed scalar RAX escapes, with signed value in
bits 0–31, visits in 32–47 and status in 48–63. Prior completed rows on
failure are private probe evidence. No stack adjustment or nested calls.

## Why charging is exact

Fold, repeat, count byte, input, offset and empty seed cost six visits.
Each push subtree costs 51 visits, plus two if the signed high-byte
branch subtracts 256. A validated row is total. Its offset is at most
60, its last byte at most 67 relative to the payload. The signed high
product lies between -2147483648 and 2130706432. The low three bytes
contribute at most 16777215. At most eight pushes use 36 storage units.
Thus only fuel can fail before the seed visit following construction.
An inactive row costs four visits, an active row nine. Both potentially
overflowing additions occur after all nine visits, weight plus index
first. Insufficient fuel returns Limit with exactly the budget spent.

Two nominal programs and 19 synthetic frames each cover every count,
signed extremes, both overflow sites and the 504 budgets 0 through 503
plus 9999 and 10000. The maximum visit count is 503. The test also covers
that success boundary. Dirty upper halves duplicate the Windows calls.
A Windows result requires the nativeWindowsRecords line and success of
all image checks. No other predicate, layout or callback is qualified.
