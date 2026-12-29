# Private encoded-text batch model

This is a pure JS reference model next to #149. The prior dependency
report describes the eventual application scale. This experiment tests
a smaller input domain. It adds no parser, opcode, native entry, public
API or application change. The model has no file or network access.
Its only dependency is the built-in type checks for safe storage copies.

## Contract

The model takes up to four already selected strings or null slots in
source order. A null represents absence. Each present string has at most
128 UTF-16 code units and the batch at most 256. Out-of-domain input
fails with BatchCount, then per slot BatchType, EntryLimit or BatchLimit
in that order. No truncation or coercion. These are transport constraints.
A larger string may be perfectly valid for Mana.

pack produces a mutable transfer record. open checks the real length
of a non-shared Uint8Array and copies the 528 bytes into private storage
before inspecting the header. All integers are little endian.

| Byte offset | Representation |
|---|---|
| 0 | Four literal ASCII bytes EB01 |
| 4 | u32 slot count from 0 through 4 |
| 8 | Four u16 lengths in code units. 65535 means absent and is required for unused positions. Zero means present empty. |
| 16 | Present spans concatenated in order as u16 code units followed by zero bytes through byte 527 |

Each length is checked against both 128 and the remaining capacity
before advancing. No external offsets exist. Each accepted record is
canonical, since count distinguishes trailing nulls from unused slots,
lengths fix every boundary and all remaining bytes must be zero.
Malformed input raises InvalidBatchFrame before a scan, even when an
earlier string is invalid. The owner exposes only scan. No storage
reference escapes. Results, result lists and prefix byte arrays are
frozen. Every scan starts afresh.

    const {open,pack}=require('./model');
    const batch=open(pack(null,'','AQID','AB=='));
    batch.scan(2,8); // Complete, spent 8. Absent, Valid empty,
                     // Valid length 3 prefix [1,2], Invalid
    batch.scan(2,7); // ScanLimit, spent 7, slot 3, offset 3

The typed contract is represented by closed discriminated values.

    Item = Absent | Invalid | Valid(length:0..96, prefix:Byte[0..24])
    Outcome = Complete(spent:0..256, results:Item[0..4])
            | ScanLimit(spent:0..256, slot:0..3, offset:0..127)

scan checks prefix cap 0..24 before explicit scan budget 0..256.
Both require integers. Errors are PrefixLimit and BudgetLimit. The
private budget counts one unit immediately before each UTF-16 read.
It is independent of public scalar fuel and the existing Bytes input.
The transport copy and framing checks precede semantic reads. ScanLimit
points to the first unread unit with zero-based indices. There is no
partial result and no later semantic read. No compiled operation or
joint scalar/scan accounting has been defined.

Absent, empty and non-multiple-of-four lengths take zero reads. Empty
is valid. Scan the standard alphabet left to right. A non-alphabet
unit rejects immediately unless it is padding in position three or
four of the final quartet. Resolve the padding pair and unused bits on
the fourth unit. For two pads require four zero low bits in sextet two.
For one pad require two zero low bits in sextet three. Reconstruct one,
two or three bytes from the sextets, counting all and retaining only
the requested prefix. These checks enforce unique encoding, including
the final partial byte. Even a zero cap validates the full accepted
text. Invalid discards provisional bytes, then continues to the next
slot. An early invalid character therefore need not consume the remaining
budget. The budget contract belongs to the experiment. Mana exposes
acceptance but has no scan-budget observable.

## Reproduction from the repository root

Use Node 24 and the pinned external Mana source from the sibling
chart-witness README. The repository contains no Mana source or user data.

    d=compiler/experimental/encoded-batch
    node --test modules.test.js compiler/experimental/bytes-frame-v1.test.js "$d/model.test.js"
    node "$d/normalization-controls.cjs" < /path/to/analysis-results.js
    node "$d/compare.cjs" < /path/to/analysis-results.js
    node compiler/experimental/chart-witness/run.js < /path/to/analysis-results.js

The final command additionally needs the #149 Linux x64 toolchain.
The prior controls exercise the original source, including inputs
outside this smaller model. compare.cjs checks the same external bytes
by size and SHA-256 before loading the unchanged original module in a
temporary directory. Mana commit 1073c9f455085d68dda9c6ab02a371c5208cfbaa,
node-bot/tools/analysis-results.js, blob eac598eede149a15e58829bfeca6eb83fe47799a.

## Evidence and limits

* Eight tests passed including four existing module and frame tests.
  The new checks cover canonical storage, hostile view properties,
  mutation, detached and shared storage, oversized declarations and
  malformed framing. An independent first-illegal-character search
  plus Node round trips checked 12,336 budget cases. Another 2,425
  comparisons cover all prefix caps and decoded lengths 0 through 96.
* The preserved controls passed 26 source and format checks, nine
  expected rejections and one successful 256-byte call.
* The pinned normalizer received unique legal filenames so file
  retention exposed its actual base64 decision. Within this domain no
  per-file or aggregate byte cap can bind. Node supplied decoded length
  and prefix independently for retained values. Across 1,471 batches
  and 5,684 slots there were 1,176 valid, 4,507 invalid and one absent.
  This includes alphabet and padding mutations, all byte substitutions
  at every position in four patterns, non-ASCII units and invalid tails.
  Passing valid prefixes through the unchanged chart.runelle interpreter
  reproduced ordered original chart outputs, including 107 accepted charts.
* Unchanged #149 separately passed 502 complete comparisons and 496
  prefix records with 17 invalid controls. Its native kernel was used
  only in that existing regression gate.

The batch comparison starts with selected data, excluding URL selection,
large payloads, file policy and table processing. It does not establish
a full normalizer or a speedup. No native batch, public grammar change,
IR integration, benchmark or full compiler matrix was attempted.
