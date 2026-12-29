# Quiet and late WAV input costs

The existing owned batch is already prepared and validated once per host
dispatch. Keep that boundary. The measurements give little reason to change
its representation for quiet or late clips. No kernel, frame, ABI or wrapper
implementation changed in this follow-up.

## Six paired rounds

Run from this directory with the [same pinned external helper](README.md).

    taskset -c 2 node run.js --input-profile < /path/to/pinned/whisper-guards.js

[Raw data](input-profile.csv) came from cloud CPU 2 on AMD EPYC 9V74, Linux
6.18.64, Node 24.22.3, GCC 14.2.0 and GNU binutils 2.44. The diagnostic adds
the compact wrapper to the [existing controls](RESULT.md). The order column
indexes the eight timing columns from zero. Methods warm up first, then run
in seeded randomized order within each round. Each WAV contains 8192 PCM
bytes alternating -1 and +1. Early and late replace one sample with +2 at
byte 0 or 8190. All three submit 32 frames. Early executes only the first.

Each timing column below is a median in ns per WAV or equivalent payload.
The last two columns are medians of ratios within each round.

| Case | View | Prepare | Kernel prefix | Mana | Compact | Prepare / compact | Compact / Mana |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Quiet | 83 | 377 | 25838 | 11841 | 30254 | 1.26% | 2.81 |
| Late | 107 | 401 | 28609 | 7145 | 28903 | 1.54% | 4.01 |
| Early | 69 | 442 | 230 | 400 | 2379 | 19.99% | 3.76 |

Prepare includes the typed-view dispatch, owned frame copy, headers, padding,
validation and numeric count return. It was below 3% of compact time in
every quiet and late round. Kernel prefix measures native calls and checksum
over prevalidated frames. It exceeded the entire Mana decision in all 12
quiet and late comparisons. The controls overlap and have different loops.
Their ratios indicate scale, not an additive cost decomposition. Early is
a separate workload. It prepares 32 frames to execute one, so its larger
preparation ratio cannot justify changing the long-scan path. No optimization
candidate or confirmation run followed.

## What remains in the loop

The witness rechecked the allocated and baseline objects, independent
source assembly and linked function bytes before execution. It passed the
76 decisions with 65754 reached frames and 2099 batch dispatches, plus the
four cross-batch checks. The allocation, explicit V3 and frame suites passed
13 tests. All timing data above comes from this run only.

For each full frame in quiet and late, V3 replay reports 4244 visits and
256 successful reads. The last loud sample takes the same path as +1 until
the comparison result. The verified source assembly for one enabled iteration
has these fuel increments in execution order.

| Sample | Increments | Visits | Signed overflow checks | Byte bounds checks |
| --- | --- | ---: | ---: | ---: |
| +1 or final +2 | 2, 7, 6, 1, 4, 5, 4, 3 | 32 | 5 | 2 |
| -1 | 2, 7, 6, 1, 4, 6, 1, 4, 3 | 34 | 6 | 2 |

Thus the 4096 enabled iterations account for 34816 in-loop fuel comparisons
and 8192 byte checks. Adding 20 outer visits per frame gives 135808 visits,
reset at each frame. These are structural counts, not cycle attribution.
The input copy does not explain the scalar work.

A substantial general next step would need verified loop range and effect
analysis over the immutable input. For example, proving both indices valid
requires relating the selected length guard, division, loop count and index
to the same snapshot. Decoding two bytes together must still account for
the first read when fuel expires before the second. Grouping iterations
would need a proven sufficient-budget path and ordered scalar fallback for
tight fuel, earlier faults and the first false accumulator. A wider frame
alone changes the per-frame budget boundary and supplies none of these
proofs. Existing source semantics could be retained with such internal IR
proofs. No language or API extension was established as necessary.
