# Share terminal decision subtrees on Linux x64

Experimental compilePairShare above frozen #275
219c9eaf30fe2c24b587a07c3fb6890fd4fe6b74.
[Argos Media::command](https://github.com/Yuuzulight/Argos/blob/1a8a4fdcfd736e316175eda1edcb5b0214e44971/src/drawers/Drawers.h#L185-L194)
is called from [Popup.h](https://github.com/Yuuzulight/Argos/blob/1a8a4fdcfd736e316175eda1edcb5b0214e44971/src/drawers/Popup.h#L367).
See [the original study](README.md) for the pin, [license](../calendar/Argos.LICENSE)
and [notice](../calendar/Argos.NOTICE). Unchanged numeric adaptations,
generator and driver. No Argos execution, UI action or media input.

## Selection and safety

Only verified standalone Int32 pair decisions qualify. Tests compare
immutable parameters with literals or parameters by equality or signed
less-than. Each arm terminates in a parameter or literal return. Collect
the true arms of the outer if/else-if chain in source order. Only change
layout if a nontrivial conditional arm occurs twice, comparing entire
typed subtrees including parameter indices, operations and literals.
Each distinct true arm gets one label. A match branches to that label.
Misses fall through to the next original comparison or default return.

By induction the first matching test is unchanged. The chosen subtree
reads the same parameters in the same order, starts with its own CMP
and returns without a continuation. No path executes an extra test or
evaluates an unchosen arm. The original bound of 3 root visits, at most
32 tests costing 4 each and one selected leaf still holds. No operation
can fault or access a capability in the selected subset. Calls, arithmetic,
repeats, nonidentical arms without a duplicate and repeated literals alone
retain #275 output. The ABI and target checks are unchanged.

The independent listing oracle first emits the original symbolic tree,
then compares instruction spans after renaming local labels. GNU as,
ELF mutation checks, linked bytes and dirty-register ABI probes verified
the fixed Runelle objects before timing. All four implementations passed
105 boundary and 256 dynamic rows, with interpreter and profiler checks
(8–28 visits). Both Runelle revisions passed 911 extra rows including
nonadjacent matches, signed boundaries, changed constants, swapped
parameters, unselected faults, first fault, overflow and fuel fallback.
The original cross study qualification, #275 guard grid and eight scalar,
pair and parity regression tests passed. CLI check/run of command(32,2)
returned OK and 2. The new native API is private.

## Measurements

#275 emits the same 38-byte focus check twice at +0x2b and +0x5a.
Sharing reduced static instructions from 41 to 29 and conditional jumps
from 8 to 6. Of 256 input pairs, 139 miss every key test, 55 select the
shared check and 62 match earlier literals. Misses now take no jumps
before RET. The measured effect combines sharing and layout. It cannot
be attributed to code size alone.

Linux 6.18.64 x86-64 Xeon Platinum 8573C VM CPU 2, Node 24.22.3,
binutils 2.44, GCC 14.2.0 -O3, rustc 1.85.0 -O with overflow checks and
panic abort. Build once per variant per study. One unrecorded warmup
batch per variant. Seeded shuffle and reversed order on alternate rounds.
Each timed batch checks 2048 passes of 256 runtime pairs and the checksum
18446744073709488128. No discarded samples. Spawn/ready/exit is timed
separately and includes parent overhead. No build time claim.

| Implementation | Bytes | [Pilot](share-pilot.csv) ns | [Confirmation](share-confirm.csv) ns median ± MAD | Range ns | Startup ms | Candidate wins |
|---|---:|---:|---:|---:|---:|---:|
| #275 | 136 | 2.7897 | 2.7262 ± .1996 | 2.4313–3.1290 | 1.5486 | 12/12 |
| Shared | 98 | 2.1145 | 2.2073 ± .0690 | 2.0187–2.5462 | 1.7050 | — |
| GCC | 54 | 1.9967 | 2.0134 ± .1518 | 1.7854–2.3094 | 1.7065 | 3/12 |
| Rust | 52 | 2.2161 | 2.2024 ± .1354 | 2.0167–2.5634 | 1.7184 | 4/12 |

Candidate beat prior 5/6 then 12/12. Median paired prior/candidate
ratio 1.234. Median execution time fell 19.0%. GCC led on this distribution.
Rust medians were close. No superiority, startup or application claim.
Only this fixed synthetic distribution was timed.

## Reproduce in compiler/experimental/cross

    taskset -c 2 node qualify.js share
    for phase in pilot confirm; do
      taskset -c 2 node qualify.js share-$phase >/tmp/share-$phase.csv
      python3 share-stats.py /tmp/share-$phase.csv
    done
