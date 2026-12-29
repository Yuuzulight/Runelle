# Bounded zero padding on Windows x64

The two private entries compileWordScan and compileWordStatistics preserve
the [fused scan](FORM_WIN64_FUSION.md) eligibility checks. They change the
zero-padding check alone. The default path, public CLI, original program,
modules, frame layout, fuel accounting and formatter remain unchanged.

## Why change the prefix

Before editing the emitter, a local Linux x64 timing probe called the
verified #209 Win64 instructions on the same frame with one nonzero
padding byte. Moving that byte from first to last changes only how far
the validator walks before refusal. Both calls stop before the scan.
Six balanced trials gave a median paired difference of 217 ns at length
zero and 198 ns at length 35. At 255 the positions coincide and the
difference was under 1 ns. These local diagnostics motivated the test.
Only the matched Windows comparison below measures the candidate gain.

## Range and ordering

* Check the version and require the unsigned length n to be at most
  256 before any payload read. For n = 256, skip padding altogether.
* Start at n. Read individual bytes until the index is a multiple of
  eight. This takes at most seven reads. The next multiple cannot exceed
  256, so no read occurs past index 255.
* At each multiple below 256 the index is at most 248. Compare the
  entire next eight bytes against zero and advance by eight. The last
  possible load spans frame offsets 256 through 263, within the owned
  264 bytes. No word overlaps the logical input or an adjacent object.
* All nonzero padding has the same refusal result, independent of byte
  position. No trace write or fuel charge can precede validation.
  The new prefix occupies 58 bytes including refusal versus 34 before.
  Tests compare the remaining scan code byte for byte, plus the template
  and formatter.

## Verification

From a trusted Windows x64 checkout with the MSVC tools and SDK run

    node --test --test-reporter=tap compiler/experimental/form-win64.test.js

The native probes check independent ML64 witnesses, complete COFF headers,
linked PE code and ABI records. The local Win64 ABI comparison on Linux
also placed the frame at each edge of a page with inaccessible neighbors.
It checked 2,570,514 valid frame and budget combinations including every
length from 0 to 256 and every budget from 0 to 10,000 using one generated
prefix per length. Flipping each individual padding bit for each length
at zero and full fuel on both placements gave 1,052,672 refusals. The
candidate, #209 and C agreed on status and all history records.

The [Windows campaign](https://github.com/Yuuzulight/Runelle/commit/6feba58043b8b59d629662cc1e0133914a7f3c22)
pins #209 at c71c44515e2cc3131b43779fa197aca53b2cce5f and the candidate
at fda820a87b0801b57ecf38a1d6d7f017c0b18116, tree
a33816f4fb3a8fb1c1450c80c06c50faffde92f1. The same caller and formatter
serve both Runelle scans. The checked MSVC and Rust control sources and
the 15-input corpus digest are unchanged. Each process checks the full
single-bit refusal grid in all four implementations. Build, process launch
and output validation occur outside the warm timers. Reversed pairs cover
six trials. Confirmation requires a win in each full and scan trial and
more than 5% lower medians for both.

## Results

[Windows x64 job 162577142275](https://github.com/Yuuzulight/Runelle/actions/runs/52546404156/job/162577142275)
passed 21 tests with zero skips. The new 74 fixtures covered 10,464
records and 1,053 refusals. Each campaign also checked 2,105,344 padding
refusals across four implementations and 4,313 preflight cases per
implementation. The six screening trials checked 15,728,640 timed records.
The 12 confirmation trials checked a further 31,457,280.

Warm medians in ns per call on one AMD EPYC 9V45 VM with MSVC 14.52.37025
and rustc 1.100.1 follow. The complete and scan rows use all fifteen
inputs. Size-specific rows time only scanning. The C and Rust controls
retain their original bytewise validation source.

| Operation | Word checks | #209 | MSVC C | Rust |
| --- | ---: | ---: | ---: | ---: |
| Complete, screen | 75.73 | 136.08 | 125.37 | 113.81 |
| Scan, screen | 54.86 | 113.18 | 101.65 | 92.29 |
| Complete, confirmation | 73.45 | 133.16 | 125.15 | 112.49 |
| Scan, confirmation | 52.87 | 111.47 | 101.27 | 92.10 |
| Empty | 11.17 | 93.34 | 72.35 | 71.80 |
| 1 byte | 12.95 | 96.82 | 72.12 | 72.60 |
| 15 bytes | 16.53 | 99.81 | 74.63 | 74.50 |
| 16 bytes | 18.07 | 101.20 | 75.59 | 76.30 |
| 35 bytes | 27.01 | 100.77 | 82.14 | 80.05 |
| 256 zero bytes | 108.12 | 109.45 | 88.48 | 81.04 |
| 256 nines | 146.39 | 144.51 | 135.58 | 138.57 |
| 256 mixed bytes | 130.97 | 129.68 | 135.18 | 108.70 |

Full execution and scan each improved over #209 in all 18 paired trials.
Median paired full-call savings were 59.52 ns in confirmation. Full
frames have no padding. For 256 nines and mixed bytes the new medians
were slightly higher. This result depends on the fixed workload and
compares the existing controls, without applying the same optimization
to C or Rust. It does not establish a general language speed ranking.
