# Select a valid zero-based Int32 index or its literal default

Opt-in compilePairIndex above frozen #276
71df619dbc814e3eb1b0dfc416fce419321f9de5. See [the sharing study](SHARE.md)
for provenance, [Argos Media::command](https://github.com/Yuuzulight/Argos/blob/1a8a4fdcfd736e316175eda1edcb5b0214e44971/src/drawers/Drawers.h#L185-L194),
[license](../calendar/Argos.LICENSE) and [notice](../calendar/Argos.NOTICE).
The numeric witness, C/Rust controls, driver and inputs are unchanged.

## Evidence and proof

Both controls lower the focus check with unsigned CMP and a conditional
move. At pairi32+0x3c #276 uses two signed branches and two copies of
the same literal return. Only 55 of 256 timed pairs reach this block.
The four key comparisons and their targets are unchanged. The new block
is CMP ESI,3 / MOV EAX,1 / CMOVB EAX,ESI / RET. Linked size falls from
98 to 72 bytes and conditional jumps from six to four.

Only verified standalone pure decision trees qualify. Recognize
`if x < 0 then d else if x < k then x else d`, with the same parameter
x throughout, identical Int32 literal d and positive Int32 literal k.
For negative x the unsigned representation is at least 2^31, above k.
Otherwise the representations agree. Thus the carry flag after CMP
implements both tests. MOV preserves flags. The selected parameter is
nonnegative and a negative default requires CDQE to preserve signed
ABI results. Only EAX/RAX and flags change. The two possible values
are already available as an immutable parameter and immediate. No
unselected computation runs. The original bound is at most 132 visits
and every removed test is total. There are no observable fuel, fault or
capability changes. Other shapes retain the previous selection rules.

The test oracle matches the complete signed instruction sequence after
assembly layout, independently of typed IR recognition. GNU as, ELF
mutation tests, linked-byte checks, dirty-register probes, interpreter
and profiler checks passed. Both native revisions and both controls
passed 105 edges and 256 dynamic rows (8–28 visits). Each Runelle
revision passed 3165 holdouts including either parameter, negative
defaults, immediate boundaries, swapped parameters, nonpositive bounds,
unequal defaults, lazy faults, overflow and fuel limits. The old share
qualification log matched byte for byte. The cross-workload suite,
#275 partition grid (2056575 valid pairs per variant) and eight scalar,
pair and parity tests passed. An additional local comparison found
identical #276 and candidate objects for Mana, Aether, calendar and
partition. CLI check/run on command(13,2) returned OK and 2. The
CLI uses the interpreter and the experimental native API is separate.

## Paired results

Linux 6.18.64 x86-64 Xeon Platinum 8573C VM pinned CPU 2, Node 24.22.3,
binutils 2.44, GCC 14.2.0 -O3, rustc 1.85.0 -O checked overflow and
panic abort. Each study used one unrecorded warmup batch per variant,
seeded shuffled order reversed on alternate rounds, 2048 passes of
256 runtime pairs with per-call checks and checksum 18446744073709488128.
All 72 timed batches retained. Separate median ready-and-exit startup
includes parent launch overhead. Wins count candidate faster in round.

| Implementation | Bytes | [Pilot](index-pilot.csv) ns | [Confirmation](index-confirm.csv) ns median ± MAD | Range ns | Startup ms | Wins pilot / confirm |
|---|---:|---:|---:|---:|---:|---:|
| #276 | 98 | 2.1053 | 2.3551 ± .3384 | 2.0070–4.1812 | 1.6863 | 6/6 · 11/12 |
| Index | 72 | 1.8737 | 1.8319 ± .0715 | 1.7484–2.0986 | 1.5807 | — |
| GCC | 54 | 1.8455 | 1.9751 ± .1112 | 1.7892–2.5454 | 1.7208 | 3/6 · 7/12 |
| Rust | 52 | 2.2427 | 2.1951 ± .1647 | 2.0125–2.6088 | 1.6413 | 6/6 · 12/12 |

Confirmation median time fell 22.2% against #276. Median paired ratios
(previous or control divided by candidate) were 1.240, 1.042 and 1.188
respectively. The pilot improvement against prior was smaller (11.0%).
The candidate lost to #276 in zero-based confirmation round 2 and to
GCC in pilot 0–2 and confirmation 2, 8–11. GCC led on pilot median and
the comparison remains inconclusive. No losses to Rust here. Rust uses
a jump table, so its symbol size omits table storage. These timings
cover one repeated synthetic distribution on one host. No startup,
application, universal or hardware-counter claim.

## Reproduce in compiler/experimental/cross

    taskset -c 2 node qualify.js index
    for phase in pilot confirm; do
      taskset -c 2 node qualify.js index-$phase >/tmp/index-$phase.csv
      python3 share-stats.py /tmp/index-$phase.csv
    done
