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

## Separate checked all leaf

The original compile entry still accepts only the weighted fold and
both #265 COFF digests are pinned. The private compileAll entry accepts
the same builder with the exact active predicate in variable-all.runelle
and consistent nominal renames. It checks the complete typed IR, including
both arms, callback index, operands and the numerator 42. Other predicates,
swapped fields, general calls and arbitrary division remain outside scope.

Construction consumes the same six initial visits and 51 or 53 per row.
All evaluates only after every push. It has no seed charge. Empty returns
true. Each inactive row spends four visits and immediately returns false.
An active row spends nine visits. Insufficient fuel returns Limit before
testing the divisor. Zero then reports Division (tag 2). For positive d,
truncation toward zero makes 42/d positive exactly when d is at most 42.
Negative divisors never qualify and compare above 42 as unsigned words.
The 251-byte leaf therefore uses a zero test and an unsigned comparison.
The independent model performs signed BigInt division. No next predicate
runs after a false or a fault. All completed rows remain in the private
probe slot, even on a predicate fault.

The same test command now includes 27 frames per predicate declaration
with both clean and dirty fuel arguments. All counts 0–8, both signed
extremes, 1, 42, 43, an active zero at the last position, and an early
false before a later active zero are covered. For an ordinary CLI example
from the checkout root use a fresh output name.

    node cli.js check compiler/experimental/variable-all.runelle
    node -e "const fs=require('fs'),s=fs.readFileSync('compiler/experimental/variable-all.runelle','utf8'),b=Buffer.from(require('./compiler/experimental/form-pair-input').variable(s).pack(false,0,true,0)); fs.writeFileSync('all.bin',b.subarray(8,8+b.readUInt32LE(4)),{flag:'wx'})"
    node cli.js run compiler/experimental/variable-all.runelle all.bin

Expect false. This CLI command runs ordinary interpreted Bytes source.
Only the private probe admits the typed frame for native execution.

## Separate PairInput2 indexed map

The private compileMap entry takes the existing
[PairInput2 source and frame](FORM_PAIR_DERIVED.md). Run the documented
parcel-input.runelle CLI example for a result of 20. This is the two-slot
wire format with zero through two live records. PairInput3 retains its
eight-row fold and all support. Neither accepts the other's wire.

    node --test --test-name-pattern='PairInput2|PairInput Linux objects|PairInput3 Win64 all fuel' compiler/experimental/form-record-objects.test.js compiler/experimental/form-win64-pair.test.js

Only the complete Bool/Int constructor, rows builder, indexed active
score and checked total are accepted, including nominal renames. Host
checks bind the ordered descriptor and require canonical flags, zero
unused rows and zero padding. The leaf rechecks header, payload length,
count and padding. It uses the existing fuel, frame and disjoint 80-byte
slot ABI. Live rows start at frame offset 12 with stride 8. Their last
possible byte is 27. They remain immutable. The destination holds the
number of completed scores followed by zero-padded Int lanes at offsets
8 and 16. No partial destination is returned to Runelle. The private
probe checks its entire contents even on a fault.

The empty program costs 17 visits. For one or two rows, construction
costs 15 plus 46 per row plus two per negative weight. The signed
decoder is total and reads only validated words. Both rows are built
before map, so sign costs are charged before either callback. No more
than five storage units are needed for pushes and map. Each active score
takes seven visits including the checked weight plus index. Inactive
scores take four and store zero without evaluating that addition.
Only completed scores advance the count. The one-row projection costs
13 visits. The two-row total costs 17 and adds only after both scores
succeed. A callback overflow leaves just the earlier score, while a
total overflow leaves both. Fuel is checked before each potential fault
and publication. The independent model uses BigInt arithmetic and checks
budgets 0 through 142 inclusive, 9999 and 10000.

The native test uses Parcel, Ticket and CalibratedMeasure with 20 inputs
each, including both immediate encodings of the length guard. ML64 and
LINK checks precede launch. Clean and dirty high fuel halves are compared
against the full probe record. No generic map callback or public native
entry is added.
