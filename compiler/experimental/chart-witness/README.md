# Chart header acceptance witness

This separate experiment on #147 uses the existing checked allocated
backend. No repeat is needed. The application kernel is the decoded
chart predicate inside Mana's normalizeAnalysisOutputs.

* Source commit Yuuzulight/Mana 1073c9f455085d68dda9c6ab02a371c5208cfbaa
* Function in node-bot/tools/analysis-results.js lines 13–22, blob
  eac598eede149a15e58829bfeca6eb83fe47799a
* Used in node-bot/tools/analysis-sandbox.js line 111 and
  node-bot/ai/chat-reply.js line 1872 at that commit

## Scope and reproduction

From this directory on Linux x64 with Node, cc, GNU binutils and rustc on
PATH, redirect that exact external source file, with its original LF bytes.

    node run.js < /path/to/analysis-results.js
    taskset -c 2 node run.js --trial < /path/to/analysis-results.js

Only the pinned 2,771 bytes pass the SHA-256 check. The test loads the
original module and separately substitutes a synchronous Boolean call
for the decoded chart predicate in a temporary copy. The rest of the
normalizer, including canonical base64 decoding, remains identical.
All inputs are synthetic. Neither the Mana source nor any actual charts
are included. The normalizer is the comparison boundary. This does not
exercise the surrounding application or decode images.

## Contract

The caller filters to the first four chart entries, accepts data or
the exact PNG data URL form, and enforces canonical base64, a 256,000
byte file limit and 1,024,000 aggregate bytes. For any decoded buffer,
only the first min(length,24) bytes can influence the predicate. The
adapter snapshots that prefix, including short and empty inputs. The
private host accepts exactly one owned version 1 frame with present
length 0 through 24 and all-zero padding. It rejects missing, malformed,
shared or oversized frames before any kernel call. A missing or invalid
application chart is skipped by the original caller.

A short prefix returns false. Bytes 0–7 must equal the PNG signature.
Bytes 8–11 are ignored. Bytes 12–15 must spell IHDR after clearing each
high bit, matching Node's ASCII conversion. Two unsigned big-endian
32-bit dimensions must each lie in 1 through 4096 and the area must be
at most 4,000,000. The Runelle program rejects nonzero high halves by
mapping each invalid dimension to zero. Each half fits in 65535.
Only bounded dimensions reach multiplication, so the maximum product
is 16,777,216. No i32 wrap, 32-bit signed reinterpretation or floating
point approximation is required. No valid prefix produces a fault.
Rejection returns false and leaves the shared result budget unchanged.
The original predicate performs no CRC, chunk length or image checks.
A positive decision establishes only the original header condition.

## Evidence

The fixed source is lowered through typed Bytes IR, verified explicit V3
and checked allocation. Before loading the private addon, an independent
source AST assembly pass, complete ELF check and linked symbol comparison
verify all 3,274 text bytes. Altered object and linked bytes must fail.
The C and Rust comparators implement the same Boolean predicate behind
the same validated adapter. Rust overflow checks are enabled. Only Runelle
has language fuel and read accounting, verified separately against the
explicit model. No raw instruction-throughput comparison is inferred.

All 502 complete output comparisons passed for all three replacements.
496 single-chart cases also matched interpreter, typed model, explicit
replay and native results including Runelle fuel and completed reads.
159 accepted, with a maximum observed 220 visits. Cases include every
truncation, single-byte mutations, all 16 high-bit spellings of IHDR,
a dimension cross-product, area edges, ignored suffixes, exact and
excessive file sizes, invalid encodings, data URLs and shared file budget
effects. Each native entry rejected 17 invalid inputs. The test also
mutates the source after snapshotting to check ownership.

## Quick diagnostic

Same CPU 2 on AMD EPYC 9V74, Linux 6.18.64, Node 24.22.3, GCC 14.2,
GNU binutils 2.44 and rustc 1.85.1. Six interleaved rounds after warmup.
CSV order codes are 0 Mana, 1 Runelle, 2 C, 3 Rust. Values below are
median microseconds per normalizeAnalysisOutputs call. All include
decoding and result construction. Native variants additionally include
prefix preparation, frame copy, validation and Node-API dispatch.

| Synthetic inputs | Mana | Runelle | C | Rust | Median paired Runelle / Mana |
|---|---:|---:|---:|---:|---:|
| One 24-byte header | 2.34 | 6.81 | 5.94 | 5.92 | 3.214 |
| Four headers or one 4096-byte payload | 9.81 | 19.40 | 18.52 | 20.58 | 1.930 |
| One 256,000-byte payload | 1019.55 | 923.81 | 929.69 | 820.88 | 0.912 |

Runelle won zero of six small and mixed pairs in each group. Large input
ratios ranged from 0.61 to 1.80 with four wins. This is too variable to
justify a confirmation or migration. The witness demonstrates application
coverage at the existing compiler boundary.
