# Private batch result experiment

From this directory, use the [pinned external file](README.md). The tests
use synthetic data only. No uploaded WAVs or Mana checkout changes are
required. The allocated kernel and all frame validation are unchanged.

    taskset -c 2 node run.js --diagnose < /path/to/pinned/whisper-guards.js
    taskset -c 2 node run.js --result < /path/to/pinned/whisper-guards.js
    taskset -c 2 node run.js --result-confirm < /path/to/pinned/whisper-guards.js

## Where the time goes

[Six randomized diagnostic rounds](diagnose.csv) used the existing
allocated V3 wrapper with full records. Each row's order indexes the seven
timing columns from zero. These are medians in ns per WAV or equivalent
payload. Kernel prefix measures only the executed chunks. Dispatch and
preparation cover the submitted data regions, even on early exit.

| Case | Dispatch | With preparation | Export and read | Read only | Kernel prefix | Mana | Full records |
|---|---:|---:|---:|---:|---:|---:|---:|
| Quiet | 75 | 514 | 1674 | 35 | 29242 | 10865 | 46778 |
| Early | 67 | 433 | 773 | 32 | 200 | 424 | 3469 |
| Late | 65 | 378 | 708 | 33 | 22567 | 6045 | 27069 |
| 254 | 65 | 90 | 866 | 36 | 663 | 595 | 2751 |
| 256 | 64 | 79 | 619 | 35 | 696 | 637 | 2985 |
| 258 | 64 | 174 | 792 | 33 | 889 | 684 | 4097 |
| Multi | 124 | 304 | 2320 | 76 | 1622 | 1216 | 7170 |

Dispatch checks the typed view and returns a count. Preparation also copies
the data, builds owned frames and validates them. Export and read replays
a copy of the actual output records through Node-API, then checks the last
word in JS. Read only uses a preexisting buffer. These isolated controls
overlap and cannot be summed or subtracted to attribute exact costs. Raw
timing covers calls and checksum over already validated frames. The full
measurements include WAV parsing, input slicing and the guard decision.
They exclude disk, upload and decoding.

The kernel dominates long quiet and late inputs. For early false and short
regions the output copy and buffer allocation cost was comparable to or
greater than the scalar work. This motivated one change to result transport.

## Scope and correctness

The private Boolean consumer needs only a decision. The host returns
2 times the executed count plus the final Boolean, an exact integer from
2 to 65. Every preceding record must have been true because the existing
loop stops immediately on the first other value. Thus the number encodes
the complete Boolean prefix. This deliberately omits successful counters
from transfer to the Boolean consumer. The diagnostic batch entry continues
to return every record. Any non-Boolean word takes the existing full-buffer
path and JS raises an error with the records attached. No language fault
is reachable on valid pinned PCM frames, so that fallback was not exercised
by the WAV corpus.

The host chooses the representation only after the same dispatch loop.
It still validates the complete owned batch, resets fuel per kernel entry,
preserves call order and stops on false. Both paths use the same linked
allocated symbol checked against the independent assembler and ELF gates.
The 32-frame cap, 8 MiB outer bound and 256-byte scalar ABI stay unchanged.
Checks compare the numeric result with the full records per submitted batch,
including all 32 first-false positions and all true. Both also match the
original 76 WAV decisions and four cross-batch cases. The compact entry
rejects detached, shared, empty, odd, oversized and wrong-type inputs.

## Randomized comparison

One cloud AMD EPYC 9V74 Linux 6.18.64 host ran all three variants on
CPU 2, using Node 24.22.3, GCC 14.2.0 -O3 and GNU binutils 2.44. Each
six-round block shuffles all six method orders with a deterministic seed.
Order digits denote Mana (0), allocated full records (1) and compact
decision (2). Each method first ran a warm-up batch. Every pair used the
same in-memory input. Quiet, early and late use 8192 PCM bytes alternating
±1, with +2 at 0 or 8190 in the loud cases. The shorter inputs are quiet.
Multi contains 254 and 258 byte regions separated by padded metadata.

The [quick run](result-quick.csv) favored compact output in all six pairs
for early, 254 and 256 bytes. The table uses only the subsequent
[12-round confirmation](result-confirm.csv). Times are medians in ns per
WAV and ratios are medians of paired compact/baseline times. Wins compare
compact with full records.

| Input | Mana | Records | Compact | vs records | Wins | vs Mana |
|---|---:|---:|---:|---:|---:|---:|
| Quiet | 10186 | 43125 | 36141 | 0.948 | 7/12 | 3.226 |
| Early | 685 | 3207 | 1621 | 0.537 | 12/12 | 2.214 |
| Late | 10130 | 36142 | 36730 | 1.032 | 5/12 | 3.471 |
| 254 | 1026 | 4965 | 2893 | 0.557 | 11/12 | 2.745 |
| 256 | 927 | 4797 | 2997 | 0.704 | 12/12 | 3.106 |
| 258 | 1107 | 4667 | 3497 | 0.753 | 12/12 | 3.403 |
| Multi | 1937 | 8698 | 5953 | 0.760 | 12/12 | 3.052 |

Compact output won 59 of 60 comparisons on the early, short and multi
cases. Quiet and late together split 12/24, with no consistent improvement.
Mana beat compact output in all 84 comparisons. This is evidence for
avoiding unnecessary diagnostic export in a private Boolean consumer.
It does not justify migration or a general runtime speed claim. All 63
experimental regression tests passed in addition to the separate guard
witness. No production code or public ABI changed.
