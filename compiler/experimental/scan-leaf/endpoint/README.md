# Two-pass numeric token endpoint on frozen #313

Benchmark-only draft. The compiler remains at 5f1320646916c45ac96beff0021693554f609b4b.
No candidate was promoted. See the rejected single-pass scanner experiment below.

## Source and exact scope

[source.js](source.js) pins the unchanged
[Runelle lexer](https://github.com/Yuuzulight/Runelle/blob/5f1320646916c45ac96beff0021693554f609b4b/lexer/lexer.runelle)
and extracts the digit, letter, digits and suffix functions and the exact
numeric Token stop expression in classify. The private wrapper supplies
p=0 and n=length(input()). The first byte must be a digit, as in the
source branch. Every input here satisfies that precondition. The program
returns the exclusive endpoint after the numeric prefix and optional
ASCII letters. Its fuel includes the wrapper. Token construction, other
token classes, collections, paging and the full lexer's fuel are outside
the timed kernel. The full lexer remains interpreter-only in this study.

Both passes visit all n positions. The first advances only at its current
cursor on digits. The second starts at the resulting cursor and advances
on letters. A mismatch costs five visits with no read. The active digit
step costs 15, 17 or 19 and the letter step costs 19, 21 or 23. At most
one index is active in both passes, costing at most 17+23 there. Every
other index costs at most 28 across both passes. Including nine outer
visits the bound is 9+40+255*28=7189. Every read is inside the validated
length and an advancing index reaches at most 256. The controls retain
both loops and report exact visits. Overlength returns InputLimit before
any visit. No arithmetic or fuel fault is reachable on this domain.

All three implementations passed 1536 records, including each nonempty
length and every octet immediately after a digit or a suffix letter.
The interpreter and profiler check results and visits, and an independent
ASCII prefix match checks the endpoint. Five oversized lengths per set
and truncated frames are rejected. All 768 timing records have length
101..256, where the original lexer allows one token per page. Its actual
interpreter resume result also matched the endpoint, or zero at end.
Native text 1844 bytes, pinned ELF SHA-256
`5cd77d7b9b0092ba94d93c7d06f8a7b93b9b0f10612009508ca22010295f5d65`.
The driver checks allocation, GNU as, object, linked function bytes,
nonvolatile registers, stack restoration and snapshot immutability.

## Reproduction from this directory

    node check.js
    taskset -c 2 node check.js pilot > /tmp/endpoint.csv
    python3 stats.py pilot.csv

[Six pilot rounds](pilot.csv) use all permutations in shuffled order and
the [original driver](../compare/README.md). Linux 6.18.64 x86-64 Xeon
Platinum 8573C VM, CPU 2, GCC 14.2 -O3, rustc 1.85 -O overflow checks
yes panic abort, Node 24.22.3, binutils 2.44. Mixed varies digit and
letter lengths with an optional dot and arbitrary remaining bytes.
Digits contains only digits. Suffix starts with one to four digits
then mixed-case letters. Each uses 256 runtime records and 65536 calls
per phase. Changing includes normal by-value transport, staged amortizes
the copy over 256 repeated calls per record. Both consume the value and
fuel. Setup and startup are measured separately. No discards. Pilot
medians [minimum, maximum] follow.

| Distribution | Implementation | Changing ns | Staged ns | ABI ns | Snapshot ns | Startup ms |
|---|---|---:|---:|---:|---:|---:|
| mixed | Runelle | 1251.576 [1197.811, 1304.758] | 1011.320 [987.680, 1016.552] | 24.927 [22.897, 30.556] | 32.043 [31.498, 36.252] | 1.734 [1.567, 2.743] |
| mixed | C | 351.371 [340.566, 357.892] | 329.684 [302.021, 341.524] | 24.318 [22.882, 26.130] | 33.998 [31.419, 41.710] | 1.753 [1.661, 2.196] |
| mixed | Rust | 510.404 [493.622, 592.198] | 330.520 [323.674, 362.510] | 23.538 [23.071, 27.029] | 35.012 [33.039, 38.873] | 2.232 [1.787, 2.630] |
| digits | Runelle | 1516.229 [1465.049, 1527.121] | 1473.036 [1417.378, 1509.412] | 25.249 [23.056, 30.455] | 33.177 [31.999, 42.357] | 1.708 [1.615, 1.862] |
| digits | C | 336.041 [313.027, 539.339] | 303.235 [291.284, 324.414] | 25.734 [22.917, 28.087] | 34.354 [31.559, 38.730] | 1.886 [1.729, 4.170] |
| digits | Rust | 393.502 [364.996, 496.932] | 404.943 [391.992, 453.761] | 27.630 [23.296, 50.176] | 36.495 [31.915, 67.535] | 2.066 [1.855, 2.435] |
| suffix | Runelle | 1744.669 [1718.316, 1809.055] | 1233.402 [1219.662, 1333.067] | 23.469 [22.744, 26.343] | 32.850 [31.887, 36.534] | 1.847 [1.647, 1.989] |
| suffix | C | 293.504 [280.987, 309.886] | 268.900 [262.163, 321.882] | 23.721 [22.953, 24.529] | 34.054 [32.209, 42.627] | 1.750 [1.603, 1.911] |
| suffix | Rust | 1101.997 [1065.259, 1158.354] | 437.158 [431.031, 474.434] | 23.939 [22.813, 27.846] | 33.966 [31.993, 37.957] | 1.941 [1.843, 2.478] |

Each peer won 6/6 in every distribution and mode. In the emitted plan
the first finished test at instruction 21 leads to individual charge
operations. Only the second at 109 gets the guarded maximum of 23.
A follow-up could prove separate bounds and low-fuel fallback for
multiple sequential loops. No candidate gain to confirm here.

## Rejected scanner candidate

The [separate negative pilot](rejected-scanner.csv) used the unchanged
scan.runelle, #313 driver and controls on this same host. Prior is #313.
Runelle here is the discarded candidate, not the endpoint above. It
fused two comparison/result-store/reload/visit/false-branch sequences
with direct signed jge and jne after checking both successors for live
results. This left all reads, guards, visits and fallback intact.
Its 1700-byte text saved 28 bytes but lost 35/36 pairs to #313 and
36/36 to each control. The first cmp/jne spanned a 32-byte boundary in
the measured executable. The cause of the slowdown is unproven.
No confirmation, no candidate code included. Summarize the six paired
rounds with python3 ../fuel/stats.py rejected-scanner.csv.
