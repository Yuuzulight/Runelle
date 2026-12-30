# Calendar keyboard transition and bounded visit analysis

[Argos Calendar::key and helpers](https://github.com/Yuuzulight/Argos/blob/1a8a4fdcfd736e316175eda1edcb5b0214e44971/src/drawers/Drawers.h#L114-L152)
at 1a8a4fdcfd736e316175eda1edcb5b0214e44971 are called from
[WM_KEYDOWN](https://github.com/Yuuzulight/Argos/blob/1a8a4fdcfd736e316175eda1edcb5b0214e44971/src/drawers/Popup.h#L152-L162).
[Upstream tests](https://github.com/Yuuzulight/Argos/blob/1a8a4fdcfd736e316175eda1edcb5b0214e44971/src/drawers/DrawersTest.cpp#L22-L29)
cover leap day and century behavior. Header SHA-256
c4c669697379ecf2366ac7f9014345682e841af77db87cb34603917bb3bcb06d,
lines 114–152 SHA-256 9baa6034eff02dbcb3968d4f77686de3a842c034df8c21474486386c4284eed6.
Copyright (c) 2026 Mashiron Labs. [License](Argos.LICENSE) and [notice](Argos.NOTICE)
retained. These are separate numeric adaptations in Runelle, C and Rust.

## Exact workload and limitations

Input is a harness-validated Gregorian date (year 1 through 9999) encoded
as 512y + 32m + d and a signed Int32 virtual key. Return the packed
updated date for true and the negated original date for false. This is
injective even at year 0 and 10000 on output. Today is never modified.
Arrow keys 37..40 move by -1, -7, +1 or +7 days. Others leave state
unchanged. A move crosses at most one month. The helper's intermediate
clamp of the old selected day is unobservable because key immediately
overwrites it, and days reads only year and month. All packed values fit
Int32, day calculations stay within -6..38, all divisors are positive
and (y/k)*k <= y. Thus no source arithmetic fault is possible on this
domain. The C and Rust controls rely on the same input prevalidation.
Do not supply arbitrary packed dates to the private C test function.
The oracle uses UTC Date normalization including setUTCFullYear for
years 1..99. Neither app startup, event delivery, drawing nor Windows
execution is included.

## Compiler proof

Prior is #227 compilePairProduct at 7a4e492bc0bed51d42f7f460ee7d5055f7321ade.
The only candidate optimization is removal of per-node fuel checks on
the generic path of an opt-in multi-function compilePairBounded entry.
The checked IR permits only backward calls. In declaration order, take
one plus all argument costs plus the referenced body for every call.
For if take one plus condition plus the more expensive lazy branch.
Every repeat costs an unprovable 10001 and costs saturate at 10001.
An earlier arithmetic fault can only shorten execution. Root arguments
and every repeated call site are counted. An upper bound <=10000 proves
no fuel fault from a fresh private entry. Remaining fuel cannot escape
through this ABI. No arithmetic checks or evaluation order change.
Programs without proof retain checked code. Calendar root bound is 160.
An independent BigInt spending oracle drives the GNU assembler reference.

Qualification covers 3752 edge records and three sets of 256 changing
pairs per variant. The mixed keys are arrows on varied dates. Crossing
uses month endpoints. Ignored has seven other keys for each arrow.
These are synthetic, without production frequencies. Seventeen additional
records per Runelle revision cover shared calls, exactly 10000 visits,
a 10001-visit lazy path, overflow before exhaustion, competing faults,
and repeat. Over-budget and repeat objects match prior bytes. Checked
assembler, relocations, complete ELF, mutation refusals, linked function,
direct and dirty-register probes precede timing. The earlier product
and frame budget fixtures retain their object bytes.

## Results and reproduction

Run from compiler/experimental/calendar on Linux x64, with trusted checkout
and toolchain. No source or executable path is accepted by the driver.

    node qualify.js
    taskset -c 2 node qualify.js triage > /tmp/calendar-triage.csv
    taskset -c 2 node qualify.js confirm > /tmp/calendar-confirm.csv
    python3 stats.py confirm.csv

Xeon Platinum 8573C VM CPU 2, Linux 6.18.64, Node 24.22.3, GNU binutils
2.44, GCC 14.2 -O3, rustc 1.85 -O overflow checks and panic abort.
Rotating reversed pairs. Each sample includes 65536 calls with per-result
checks and a uint64 checksum. All 168 samples passed. Startup measures a
fresh ready-and-exit process via Node with warm caches. Compile/link,
startup and input transfer are outside the monotonic loop interval.
Wall times for qualification, triage and confirmation were 2.194,
2.154 and 2.271 seconds including builds. All three disassembly logs
matched. Units are median ns/call, with MAD on confirmation.

| Shape | Rounds | Prior | Bounded | GCC | Rust | Wins vs prior |
|---|---:|---:|---:|---:|---:|---:|
| Mixed | 6 | 25.0978 | 17.8076 | 3.4213 | 4.2752 | 6 |
| Crossing | 6 | 31.8034 | 20.4646 | 3.4128 | 3.1514 | 6 |
| Ignored | 6 | 7.0149 | 6.2660 | 1.6139 | 1.4154 | 3 |
| Mixed | 12 | 25.7514 ± 1.2670 | 18.2339 ± 1.9738 | 3.4250 ± 0.3241 | 2.7402 ± 0.0444 | 11 |
| Crossing | 12 | 32.8668 ± 2.1964 | 20.1735 ± 0.6607 | 3.2717 ± 0.2125 | 3.6669 ± 0.5548 | 12 |

[Raw pilot](triage.csv) and [confirmation](confirm.csv). Median paired
speedups were 1.5051× and 1.5877×. Mostly ignored keys remained inconclusive.
Candidate fresh process medians were 1.6781 and 1.6203 ms. Text fell from
3294 to 1728 bytes with 174 static decrement/branch pairs removed.
Both Runelle functions still have 127 pushes, 17 calls and five IDIVs.
GCC emits no pushes, calls or IDIVs. Rust emits one push, two calls
and no IDIVs. These are static counts, not hardware cycle attribution.
There is a substantial remaining gap to both controls.

## Follow-up experiment on signed division

The baseline for this second experiment is the bounded encoder at
df823017434557103a2c734a6367e7a64259b555. Compare within each run only.
The profile counts executed source divisions using the interpreter and
multiplies calls to shift by the four unconditional divisions in its
argument list. These account for 1024/1039 mixed, 1024/1046 crossing,
128/129 mostly ignored and 1024/1320 exterior divisions. The extra set
uses 16 years including 1 and 9999, January 1, the last day of February,
March 1 and December 31 with all four arrows. It includes transitions
out of the input year range.

The opt-in compilePairShift profile reuses the register loop emitter
in the generic expression encoder for verified multi-function programs.
It requires the same visit proof, counting the divisor literal in full.
For signed Int32 x and a literal d = 2^k, k in 0..30, d cannot be zero
or -1. The numerator executes once on its original path. For x < 0,
floor((x+d-1)/d) equals truncation toward zero and x+d-1 fits Int32.
Otherwise the shift uses x unchanged. LEA computes only a candidate
low word without trapping or changing sign flags from TEST. CMOVS
discards this word on nonnegative inputs even if the sum would overflow.
Division by one is identity. No arm is evaluated eagerly. Metered
programs and unproved divisors retain the bounded encoder's behavior.

The independent assembler enumerates powers and uses its own BigInt
budget. The signed oracle uses BigInt division. All 801 additional rows
passed per Runelle version, covering every power, adjacent multiples,
Int32 endpoints, dynamic and ineligible divisors, lazy arms, competing
faults, repeat fallback and the 10000/10001 visit boundary. The earlier
17 holdouts also passed. Each of four builds passed 4776 date/key rows
before timing. The previous division suite passed 11023 pairs per
revision with the shared emitter. The original qualification log
remained byte-identical. No changes to the controls or default CLI.

    node qualify.js shift
    taskset -c 2 node qualify.js shift-triage > /tmp/shift-triage.csv
    taskset -c 2 node qualify.js shift-confirm > /tmp/shift-confirm.csv
    python3 stats.py shift-confirm.csv

From repository root, the legacy test also needs the sibling Runelle-119
checkout at e60b4a3ee0951dcbc1960d07afdff7fd952d16c8.

    node compiler/experimental/pair.test.js --division

Same host configuration, compilers, input protocol and timing method
as above. [Pilot](shift-triage.csv) and [confirmation](shift-confirm.csv)
contain all 240 samples including ready-and-exit wall times. Driver wall
times including builds and checks were 5.869 and 5.834 seconds.
Median ns/call with confirmation MAD below. Wins compare shift to bounded.

| Shape | Rounds | Bounded | Shift | GCC | Rust | Wins |
|---|---:|---:|---:|---:|---:|---:|
| Mixed | 6 | 17.0270 | 14.8998 | 3.4151 | 2.7982 | 5 |
| Crossing | 6 | 21.3187 | 18.3940 | 3.5065 | 3.7685 | 5 |
| Ignored | 6 | 5.1277 | 4.7067 | 1.6348 | 1.4233 | 4 |
| Exterior | 6 | 22.5293 | 19.8905 | 3.8727 | 3.3700 | 4 |
| Mixed | 12 | 18.8271 ± 1.6110 | 15.7818 ± 1.4980 | 3.3645 ± 0.2444 | 2.7279 ± 0.0331 | 10 |
| Crossing | 12 | 19.8486 ± 1.0832 | 18.5317 ± 2.1665 | 3.5513 ± 0.2927 | 3.2086 ± 0.1300 | 9 |
| Exterior | 12 | 22.5263 ± 1.3472 | 21.8800 ± 0.3670 | 4.1040 ± 0.4296 | 3.5155 ± 0.1578 | 9 |

Median paired bounded/shift ratios were 1.2653, 1.0709 and 1.1006.
The strongest signal is mixed. Boundary results are modest and noisy.
Mostly ignored keys remain exploratory. Candidate startup medians were
1.7760, 1.6673 and 1.6917 ms. Disassembly matched across qualification,
pilot and confirmation. Static text shrank from 1728 to 1618 bytes,
five IDIV sites became one plus four SARs and pushes fell from 127 to
119. There are still 17 calls. The experiment measures the combined
change in division, stack traffic and guards. It cannot isolate CPU
cycles per instruction or establish an application speedup.
