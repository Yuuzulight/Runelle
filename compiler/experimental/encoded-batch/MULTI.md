# Native EBIR1 batch scan

Private Linux x64 lowering for the existing EB01 and ER01 contracts.
single.compileBatch verifies the IR and resolves all four scans in token
order. Each projection is pure. The native loop executes exactly the
active prefix of the chain and shares the original single-entry quartet
body. The original single.compile still has its prior object digest.
No changes to public grammar, budgets, application code or dispatch.

## Execution contract

The host privately owns a 528-byte EB01 input and a separate 128-byte
ER01 output. It checks the complete input before execution, including
unused length markers, zero padding, count 0–4, 128 UTF-16 units per
present slot and 256 units total. No externally chosen pointer, code
or input path enters the leaf. The fixed test vectors are read-only
link-time data. Malformed frames get harness status 2 without a call.
The native signature stays as in RESULT.md. The loop now saves and
restores R12, R13 and R14 using 24 bytes of stack. There are no calls.

At slot i, R12 and R13 retain input and output bases. R14D is i.
RDI is the input base plus twice the total previously declared present
lengths. RSI is the output base plus 28 times i. EDX is the initial
budget minus all completed reads. ECX is the verified cap. The output
starts entirely zero and carries the original budget at offset 8.

* Test i against count before indexing the descriptor at 8+2i.
  The last possible descriptor ends at byte 16 exclusive. An absent
  entry contributes zero units. Empty and invalid-length entries do
  not consume budget. The loop checks that the next payload cursor
  cannot exceed input base plus 512, leaving the 16-byte header.
* Reset local spent and decoded length before every item. The inner
  checks from SINGLE.md still apply. Reads at cursor + 16 + 2j consume
  budget immediately before each in-range UTF-16 unit. A completed item
  subtracts local spent from remaining budget but advances the payload
  by its entire declared span. Thus early invalid data neither consumes
  the unread suffix nor shifts subsequent entries into that suffix.
* Prefix stores cover at most [20+28i,44+28i). On invalid input two
  overlapping 16-byte stores clear exactly the current 28-byte item,
  then commit its Invalid tag. At i=3 the final store ends at byte 128.
  No partial prefix leaks or overwrites a neighbor.
* At exhaustion restore the output base and clear all 112 item bytes.
  Record ScanLimit with zero count, original budget as spent, i as
  slot and local spent as first unread offset. No later slot runs.
  Complete returns original budget minus remaining budget and the
  actual count. Refusal restores the base and clears all 128 bytes.
  All three paths use one balanced register restore and return.

## Verification

Run the four commands in RESULT.md from the checkout root, with the
same pinned external source and toolchain. All 22 targeted tests passed
on Linux x64. No other platform was run. The tests check deterministic
foreign objects and refuse unsupported execution. All 105 schedules
agree and all 51 malformed wires reject for both native lowerings.

Before execution each cap 0–24 passes independent GNU assembly, full
ELF and text comparison, disassembly checks for branch destinations,
stack saves, descriptor and cursor guards, read and write sites, bounds
enumeration and exact linked symbol validation. Negative controls alter
the listing, object and linked text. These checks accompany the bounds
argument above. They do not constitute formal machine-code verification.

| Primary batch vectors | Count |
|---|---:|
| Complete | 80,950 |
| ScanLimit | 35,450 |
| Refused, output cleared | 100 |
| Malformed, no native execution | 175 |

All 116,400 result records matched the IR encoder and reference model.
Faults by slot were 10,150 / 9,875 / 2,125 / 13,300. Each cap covered
the same 1,471 batches from the pinned comparison, all 97 prefix fixture
pairs, 12 series at all 257 budgets and four reset cases. Every primary
native vector also runs an alternate budget and a replay into the same
output storage. Those extra calls are excluded from the table. Input
identity and output guards are checked. Overlapping source views are
snapshotted before mutation and returned results cannot alias live input.
The private host constructs disjoint objects. Calling the leaf directly
with overlapping addresses is outside its contract.

The previous single-entry checks retained 14,279 records including
2,418 faults, 175 refusals and 150 malformed controls. The original
quartet probe, 16,896 frame and 5,120 result mutations, 12,336 budget
and 2,425 prefix comparisons passed. The pinned normalizer comparison
retained 5,684 slots in 1,471 batches. The existing chart entry passed
502 comparisons and 496 prefix records. It does not use this new leaf.

## Matched call diagnostic

    taskset -c 2 node compiler/experimental/encoded-batch/batch-diagnostic.js

AMD EPYC 9V74 CPU 2, Linux 6.18.64, Node 24.22.3, GCC 14.2 and binutils
2.44. Both cap-24 objects are verified again before loading the linked
test executable. Each case starts with separately prepared, validated
owned frames. One batch call is compared with sequential single calls
using the remaining budget and folding the records into identical ER01
bytes, including fault rollback. Output parity with the model is checked
before timing. Six alternating pairs after warmup, 32,768 groups per
sample with a rotating byte checksum. Raw data in batch-quick.csv.

| Four-slot case | Singles + fold ns | Batch ns | Median paired batch / singles |
|---|---:|---:|---:|
| Short quartets | 42.59 | 24.91 | 0.587 |
| 256 units | 595.93 | 426.38 | 0.669 |
| Mixed invalid, absent and valid | 206.84 | 137.25 | 0.726 |
| Last unit over budget | 630.41 | 459.74 | 0.692 |

Times are medians per group. Ratios are computed within pairs first.
Batch time was lower in all six pairs per case. Full-input ratios
ranged from 0.62 to 0.98. These are hot repeated synthetic calls,
excluding frame construction, transport validation, JS dispatch and
normalization. No application speedup or migration conclusion follows.
