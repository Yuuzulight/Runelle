# Opt-in fusion of checked Win64 blocks

The private compileFusedScan and compileFusedStatistics functions accept the
same source, canonical wire and windows-x64 target as their original scan
counterparts. No CLI dispatch changed. The unfused functions remain separate.
The [complete source](../../examples/statistics/digits.runelle), libraries
and [Text1 result](FORM_WIN64_TEXT.md) are unchanged.

## Eligibility and proof

The layout verifier binds the source, graph, types, capacities and offsets.
The matcher checks the entire input scan, including its iteration space,
initial state, callbacks, both library bodies and consumer. It requires a
half-open constant byte interval [lo,hi) with 0 <= lo < hi <= 255 and
width at most 16. The map must subtract the same lo. Only size and the
ordered additive fold may use those values. The graph cannot observe an
intermediate collection. Changes to indexing, callback dependencies,
seed, field projection or the verified consumers are rejected. The scalar
probes also exercise renamed functions and four different intervals.

For each block of up to 16 bytes, ECX starts at zero. Each retained
byte adds 256 + byte - lo. The low byte is the sum of normalized values,
at most 16 times 15 = 240, so it cannot carry into the count. A block
delta fits in 4,336. Over 256 input bytes, the accumulated count is at
most 256 and the sum at most 3,840. Original signed operations are total.
The existing bounds on input reads, copies and capacity still hold.

The leaf checks version, length and padding before touching the result.
For valid frames only fuel can fail during the scan. The original base
charges remain 21 or 22 visits, 426 per full block and 24 + 25 times the
tail length for the mandatory tail. The upper comparison adds two visits
per byte at or above lo. The four map and three fold visits per retained
byte now accrue in the pass that selects it. These total callbacks cannot
produce an earlier observable fault. If the charge exceeds fuel, Limit
reports the budget and the previous snapshots remain intact. Only after
the check does the leaf update the carried pair and publish its copy.
The former 16-byte scratch buffer is untouched and guarded.

## Reproduction and scope

From a trusted Windows x64 checkout with the MSVC tools and SDK, run

    node --test --test-reporter=tap compiler/experimental/form-win64.test.js

The [paired driver](https://github.com/Yuuzulight/Runelle/commit/8904d90f48823ca05754bf4fed893897e6727c69)
uses the unchanged C and Rust controls and input digest from d6be300a.
The fixture suite compares COFF, independent ML64 bytes and linked PE
ranges before calling the fixed native entries. The benchmark renames
only the candidate symbol for co-linking, checks all three code ranges,
and shares one formatter between both Runelle scans. Every timed result
is checked outside the clock. The six orders reverse in pairs. A separate
12-trial confirmation requires wins in all six full and scan trials and
at least 5% lower medians for both.

Local verification included all 257 input lengths with one deterministic
prefix per length and every fuel budget from 0 through 10,000. All
2,570,257 status and history comparisons agreed between the two verified
scan instruction streams and the C control under the Win64 ABI on Linux.
This covers the budget and length grid for those inputs only.

## Windows measurements

[Job 162572709653](https://github.com/Yuuzulight/Runelle/actions/runs/52545120158/job/162572709653)
tested 1018ef8908b8319a94365071b8f984ec56f2401b, tree
baa4d97740c54bbeaccf4286e0f7e8079ecb64c8, against #208 at
64a8eaf2b51cdcbbc2cc7ab5de45d91d5d600fa3. All 20 tests passed with
zero skips. The 63 additional fixtures produced 10,464 records and 1,020
malformed frame refusals. Each campaign checked 4,313 preflight records
per implementation. Screening validated 12,582,912 timed records and
confirmation validated 25,165,824 across all implementations and phases.

One AMD EPYC 7763 VM ran MSVC 14.52.37025 and rustc 1.100.1. The table
shows median warm nanoseconds per call with build and launch excluded.

| Phase | Fused | #208 | C | Rust |
| --- | ---: | ---: | ---: | ---: |
| Complete, six trials | 241.18 | 302.69 | 251.19 | 205.80 |
| Scan, six trials | 197.36 | 262.58 | 206.49 | 159.23 |
| Complete, 12 trials | 240.54 | 305.45 | 250.94 | 204.88 |
| Scan, 12 trials | 197.93 | 261.04 | 206.02 | 159.91 |
| Format, 12 trials | 49.11 | 49.38 | 51.71 | 49.44 |
| Empty scan, 12 trials | 171.70 | 173.42 | 171.75 | 96.63 |
| Scan 256 zero bytes, 12 trials | 205.15 | 217.05 | 198.80 | 180.45 |
| Scan 256 nines, 12 trials | 210.55 | 545.19 | 269.16 | 206.86 |
| Mixed 256 scan, 12 trials | 215.28 | 416.46 | 261.39 | 304.79 |

Both the complete path and scan improved over #208 in every paired
trial. Confirmation median paired savings were 64.53 ns and 62.04 ns,
respectively. The 15-input mix, short repeated calls and one hosted VM
limit transfer to other workloads. Individual trials varied, including
one mixed scan at 422.88 ns. Both Runelle versions use identical formatter
code. The small formatting difference is timing variation. Empty inputs
still validate all 256 padding bytes. This is a candidate for a separate
measurement of bounded padding checks.
