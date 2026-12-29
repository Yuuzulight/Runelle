# Checked padding with equivalent controls

[One Windows job](https://github.com/Yuuzulight/Runelle/actions/runs/52547366996/job/162580474445)
used benchmark commit 544aa5eb599f615d68c11ad9de74adfe626f0127.
The compiler checkouts were #210 at fda820a87b0801b57ecf38a1d6d7f017c0b18116
and #209 at c71c44515e2cc3131b43779fa197aca53b2cce5f. Only documentation
followed the tested #210 commit. This benchmark branch changes neither
compiler. Both scans have pinned COFF hashes and independent ML64 and
linked PE byte checks.

[The generator](word-controls.js) copies the original C and Rust scan
functions, changing only the symbol and the padding loop. Starting at
the validated length, each consumes individual bytes until the offset
is divisible by eight. The next multiple is at most 256. Each subsequent
load starts at most at byte 248 and ends at most at 255. C uses memcpy
to a local u64 and Rust uses read_unaligned. Each optimized control shares
the original language's formatter. All six paths use a common caller.
The linked controls use MSVC /O2 and rustc -O in both versions.

The [guard test](guarded.h) positions every preflight input frame against
each edge of a read-only page with inaccessible neighbors. All valid and
malformed calls check the complete scan history and status. Separately
the harness corrupts each bit of each padding byte for each input length
at zero and full fuel. Full records check the formatter, exact results,
padding, fuel and faults. Output verification is outside the warm timer.

The six initial trial orders balance position and immediate predecessor.
Each row is followed by its reversal. The full 15-input workload alone
can trigger 12 more trials, if either optimized control or #210 is more
than 5% faster by median elapsed time than its counterpart and wins at
least five of six pairs. The same run logs every trial. Timings omit build,
launch, input preparation and validation of the returned records. The
compiler's own frame checks and fuel charges remain inside timing.

## Result

Optimized Rust led the complete workload across all 18 pairs against
#210. Six screening trials gave 95.57 ns for Rust with word checks,
117.94 ns for #210 and 119.24 ns for C with word checks. Rust met the
confirmation threshold. The optimized C and #210 results are close.
C had a 0.94 ns lower confirmation median but #210 finished first in
eight of their twelve pairs. Neither has a reliable overall lead over
the other here.

Warm confirmation medians in ns per complete call follow. The first
row uses the original 15 inputs. The others repeat individual inputs.

| Workload | #210 | #209 | C byte | Rust byte | C word | Rust word |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Corpus | 119.57 | 179.88 | 180.67 | 139.14 | 118.63 | 96.31 |
| Empty | 54.64 | 152.28 | 125.57 | 111.60 | 43.73 | 45.28 |
| 35 bytes | 76.87 | 164.98 | 150.98 | 122.50 | 76.52 | 64.30 |
| Mixed 256 | 234.91 | 232.99 | 301.57 | 190.89 | 271.40 | 188.32 |
| 256 nines | 199.82 | 196.15 | 254.38 | 184.68 | 218.98 | 183.86 |

[All trials](equal-padding.csv) include independent scan and format
timings. The complete corpus median paired gap from #210 to Rust with
word checks was 22.36 ns. The isolated median paired gaps were 11.62 ns
scanning and 10.20 ns formatting. Separate timings need not add exactly.
The empty case favored optimized C. Full 256-byte frames have no padding,
so any timing differences there cannot be credited to fewer padding reads.

One Intel Xeon 6973P-C Windows VM ran MSVC 14.52.37025 and rustc 1.100.1.
All 21 native tests passed without skips. Each campaign checked 50,892
guarded calls, 3,158,016 single-bit refusals and 4,313 preflight cases
per implementation. Timed records totaled 84,934,656 across both campaigns.
These data cover one fixed bounded workload, repeated calls and one VM.
They cannot establish a language-wide ranking or CLI startup performance.
