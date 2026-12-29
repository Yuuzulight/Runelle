# Bounded chart normalization witness on #156

Run from this directory on Linux x64 with Node, Rust, cc and GNU binutils.
Supply Mana commit 1073c9f455085d68dda9c6ab02a371c5208cfbaa
node-bot/tools/analysis-results.js as a regular file on stdin. The harness
checks length and SHA-256 before loading the unchanged reference.

    node charts.cjs < /path/to/analysis-results.js
    taskset -c 2 node charts.cjs --quick < /path/to/analysis-results.js
    taskset -c 2 node charts.cjs --confirm < /path/to/analysis-results.js

## Scope and checks

Only synthetic ordinary records with a single charts field are supported.
The dense array has zero to four entries. Each is null or a record with
optional data (null, finite number, Boolean or string up to 128 UTF-16
units) and dataUrl (null or string up to 150 units). No accessors,
proxies, additional fields, files or tables. The exact lowercase PNG URL
prefix is removed only for nullish data. Empty data or a non-null scalar
blocks fallback. Selected strings total at most 256 units. Unsupported
inputs fail before dispatch, including a fifth chart or oversized suffix.

The JS host selects strings, frames them, and retains the original strings
for URL construction. Each private Node call copies a 528-byte EB01 frame
plus a 16-bit scan budget, validates the frame, then runs the qualified
batch or single native scan. The host checks guards, input preservation
and ER01 shape. Sequential calls debit the shared budget in order and stop
on the first fault. Both paths finish scanning before chart checks. A
ScanLimit returns only its slot, offset and spent count. This diagnostic
budget belongs to Runelle. Mana has no scan fault and 256 always suffices.

On completion each valid summary passes the source byte caps before the
existing native chart.runelle predicate runs on its fresh, zero-padded
24-byte-maximum prefix. Only accepted charts debit the full decoded length
and emit a canonical URL in order. The maximum possible decoded sum is
192 bytes, so neither Mana cap (256000 and 1024000) can bind. Larger inputs,
file sharing of that budget and table processing remain unqualified.
The native stages reuse independent assembly, object and linked-symbol
checks. The scan also reuses the instruction bounds audit. All selection,
accounting and output construction remain host operations.

Both paths passed 1,471 corpus batches and eight controls at every budget
0 through 256. Across 3,527 cases per path, 2,680 complete outputs matched
normalizeAnalysisOutputs including names, order and empty files/tables.
The reference decoded accepted URLs to check used bytes independently.
847 faults matched the independent scan model. Verification also compares
each raw native record with the IR writer and replays the model, including
the folded sequential result. Twelve unsupported shapes, malformed and
shared transports, single-count misuse and output isolation were checked.
The prior 22 tests passed without skips including 116,400 batch matches.
The separate source controls, 5,684-entry comparison and 502 chart cases
with 496 prefix records passed.

## Matched synthetic timings

AMD EPYC 9V74, Linux 6.18.64 CPU 2, Node 24.22.3, GCC 14.2,
GNU as 2.44, rustc 1.85.1. Each timed call starts from the same prepared
JS input object and includes selection, packing, copies, validation,
native dispatch, structural result decoding, chart calls and output
construction as applicable, plus the same URL length checksum. Compilation,
source loading, fixture creation and differential replay are outside timing.
2,000 warmups per path and 4,096 calls per observation. CSV order digits
0/1/2 mean original, sequential and batch. Seed 156 shuffles all six
orders. Seed 157 shuffles two copies for multi-entry confirmation.
Single-entry quick measurements have identical scan call counts and
support no batching inference.

Median microseconds per call. Ratios are medians of paired ratios.

| Input | Mana | Sequential | Batch | Batch / sequential | Batch / Mana |
|---|---:|---:|---:|---:|---:|
| One (quick only) | 3.73 | 17.58 | 14.02 | 0.84 | 4.13 |
| Mixed four | 5.93 | 49.26 | 23.22 | 0.48 | 4.53 |
| Four totaling 256 units | 6.67 | 65.03 | 35.36 | 0.51 | 5.43 |
| Two 128-unit strings | 4.54 | 30.66 | 25.34 | 0.78 | 5.58 |

Batching beat sequential in 12, 12 and 10 of the 12 respective pairs.
Mana won all 36. This measures the cost of two host adapters including
repeated per-slot transport in the sequential case. It cannot isolate
compiler throughput or establish a full application gain. Keep the
application unchanged.
