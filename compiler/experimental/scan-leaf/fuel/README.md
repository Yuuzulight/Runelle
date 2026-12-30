# Guarded per-step fuel accounting

Opt-in compileFuel above frozen #298 3a3522870a09d0c6ed39b16e52cc0a59e76ce72b.
The source, private ABI, scanner inputs, C and Rust controls, checked
arithmetic, host and probes are unchanged. The default leaf still emits
the pinned 2180-byte text. The guarded text is 2710 bytes (+530), object
SHA-256 f49403cd682eaf7267a38886af94764bc9b591fb6dd4f16ec6c19b8ccdba5e10.

## Argument

Start with the original validated instruction list. Only consider the last
emitted repeat test and its step through the common state update, excluding
the index increment. Require the matching back edge and exit, no jump into
the body, and only forward internal transfers inside the body. Unsupported
control flow, including a jump to the invalid-tag fault, keeps the old
object. No literal, name, byte distribution or scanner-specific bound is
used to choose the optimization.

Compute a suffix maximum in reverse order. The end costs zero. A visit
adds one, an unconditional jump uses its target cost, and a conditional
takes the larger of its two successors. A possible early fault can only
shorten that path. The resulting scanner bound is 24. At each actual
iteration, before the first step operation, compare the exact visits
already used against 10000 minus this maximum, unsigned. Greater means
enter the original per-node checked body without changing any input,
counter or state. A short arm can still succeed, hit Bounds or overflow
before reaching Limit. Equality admits the fast path. No visits are
precharged and no iteration or lazy condition is skipped.

On the fast path the guard proves every individual charge fits. Combine
increments only across total local instructions, settling the exact count
before every possible language fault, transfer, join and step exit.
The scanner digit path pays 5+5+4+3+7 visits, the low and high first
non-digits pay 16 and 18, and inactive iterations pay 6. Both bodies
share the same increment and continuation. The next step rechecks its
own budget. No accounting is deferred across a visible boundary.

## Independent tests

From the scan-leaf directory in a trusted Linux x64 checkout run

    node qualify.js fuel
    taskset -c 2 node compare/check.js fuel
    taskset -c 2 node compare/check.js fuel pilot > /tmp/scan-fuel-pilot.csv
    taskset -c 2 node compare/check.js fuel confirm > /tmp/scan-fuel-confirm.csv
    python3 fuel/stats.py fuel/pilot.csv
    python3 fuel/stats.py fuel/confirm.csv

The comparison runs both qualifications before building or timing. A
separate forward traversal enumerates paths in the fixed test programs,
compares every non-accounting operation and branch target, checks exact
costs at all boundaries and reconstructs the complete original from the
slow body and common code. Negative mutations change the bound, visits,
read and original charges. GNU as, object envelope, linked bytes, register
and stack probes, snapshot immutability, interpreter and profiler checks
remain active.

Original gate 849 valid-length and 34 malformed cases. Candidate gate
1034 valid-length and 108 malformed cases, including 37 extra test programs.
Identity repeats consume known budgets before the tested step. Six
distinct step expressions start with 0, 1, maximum minus 1, maximum or
maximum plus 1 visits left, including Bounds vs overflow and lazy arms.
A multi-step accumulation exhausts fuel. Separate wrappers leave 23, 24,
25, 37, 38 or 39 visits before the scanner body to test guard selection
and completion of a single digit plus classification. Only the unchanged
scanner is timed. The fixed C and Rust controls cover its full 10000-fuel
contract. Low-fuel wrappers are separate programs checked against the
interpreter and profiler. Each of four timed implementations passed the
same 1537 scanner records, five malformed lengths per set and truncation.

## Measurements

[Six pilot rounds](pilot.csv) and [12 fresh rounds](confirm.csv). Same
[method and controls](../compare/README.md) except each shuffled order
of four executables is followed by its reverse. Linux 6.18.64 Xeon Platinum
8573C VM pinned to CPU 2, Node 24.22.3, GCC 14.2 -O3, rustc 1.85.0 -O
-C overflow-checks=yes -C panic=abort, GNU binutils 2.44. No discards.
Changing is primary, with 65536 normal by-value calls on 256 runtime
records per phase. Staged repeats each outgoing argument 256 times and
includes call, checksum and amortized staging. ABI-only and snapshot
construction are separate harness measurements. Startup includes spawn,
ready output and exit with warm filesystem caches. Do not subtract these
columns. Confirmation medians [minimum, maximum] follow.

| Distribution | Implementation | Changing ns | Staged ns | ABI ns | Snapshot ns | Startup ms |
|---|---|---:|---:|---:|---:|---:|
| mixed | Prior | 714.525 [652.979, 749.557] | 657.758 [619.988, 685.683] | 25.144 [23.029, 34.563] | 34.830 [30.369, 43.302] | 1.876 [1.511, 2.253] |
| mixed | Runelle | 472.341 [443.179, 520.533] | 455.492 [436.934, 511.416] | 26.322 [23.380, 29.647] | 34.145 [31.078, 40.494] | 1.860 [1.578, 2.674] |
| mixed | C | 101.815 [97.555, 116.154] | 66.439 [61.769, 84.111] | 25.764 [22.803, 36.846] | 33.786 [30.108, 43.616] | 1.871 [1.555, 3.933] |
| mixed | Rust | 130.439 [118.362, 145.592] | 92.994 [83.726, 111.654] | 26.033 [23.795, 33.542] | 33.234 [30.936, 38.120] | 2.087 [1.876, 2.630] |
| digits | Prior | 1870.842 [1792.621, 2764.670] | 1851.873 [1751.063, 2652.989] | 26.148 [24.299, 53.507] | 37.528 [33.953, 73.649] | 1.885 [1.606, 2.746] |
| digits | Runelle | 1115.366 [1047.116, 1480.275] | 1109.239 [1056.253, 1746.584] | 25.098 [22.957, 61.691] | 36.766 [32.147, 57.116] | 1.901 [1.707, 3.543] |
| digits | C | 188.681 [170.187, 290.467] | 165.347 [150.266, 281.373] | 28.255 [22.652, 47.756] | 39.300 [33.130, 62.919] | 2.263 [1.661, 4.954] |
| digits | Rust | 259.052 [236.378, 360.355] | 220.463 [210.012, 342.390] | 25.843 [23.485, 73.580] | 37.084 [33.797, 70.320] | 2.298 [1.859, 5.379] |
| early | Prior | 619.249 [574.423, 656.394] | 585.328 [552.714, 772.198] | 25.802 [23.037, 28.399] | 35.043 [32.314, 49.993] | 1.831 [1.567, 2.409] |
| early | Runelle | 598.426 [576.803, 627.513] | 645.523 [626.627, 703.838] | 25.245 [22.773, 31.011] | 37.061 [31.890, 44.161] | 1.861 [1.536, 2.781] |
| early | C | 132.093 [114.342, 147.028] | 88.986 [79.830, 109.408] | 25.497 [23.265, 32.058] | 35.612 [33.329, 41.551] | 1.670 [1.540, 2.120] |
| early | Rust | 159.206 [146.435, 213.768] | 125.793 [114.253, 146.856] | 25.812 [22.901, 34.814] | 35.597 [33.422, 42.978] | 1.864 [1.731, 2.902] |

Mixed and digits each won all six pilot and 12 confirmation pairs versus
Prior (#298) on both changing and staged calls. Changing medians fell
33.9% and 40.4%. Median paired candidate/prior ratios were 0.6716 and
0.5976. Early changing calls won 7/12, inconclusive. Early staged calls
regressed in 11/12, from 585.328 to 645.523 ns (+10.3% by medians,
1.1256 median paired ratio). This short six-visit tail dominates early
inputs. The result gives no basis for a default switch. Both optimized
controls won every confirmation pair against the candidate. Startup
ranges overlap. No general application speed or peer superiority claim.
