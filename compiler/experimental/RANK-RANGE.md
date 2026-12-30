# Use proven quotient bounds before a logarithmic classifier

Opt-in compilePairRankRange on frozen #271 at
431fd62a9f8a86c02fd4f43708508495a1f60deb.
The [classifier proof](RANK.md), [partition domain](PARTITION.md),
[Mnimi source](https://github.com/Yuuzulight/Mnimi/blob/6d6e39ea317c0a3368337811d35259af4497eb78/src/variable.rs#L6-L12),
Runelle fixture, controls, driver and dynamic sequence are unchanged.

## Instruction selection and proof

In linked pairi32 at +0x55, #271 issues two dependent MOV/CMP/CMOV
groups between the quotient and BSR. GCC instead branches for small
quotients and Rust saturates after BSR. Neither formula control needs
the upper clamp. This experiment changes only the two clamp groups,
retaining signed IDIV and all checked entry code.

Let L and H denote the powers of two bounding the verified classifier.
Every incoming call must compute a/b with the original immutable
parameters. Each path must prove b >= 1, a >= 0 (directly or via a >= b)
and a < 2H. Signed literal comparisons intersect the appropriate bounds.
A false a < b supplies the relation. All other tests preserve facts.
Each sibling receives its own facts. Failure on even one call falls
back to the original shared classifier. No inference uses timed inputs.

Thus q = trunc(a/b) satisfies 0 <= q <= a < 2H. For q < L, q OR L
lies in [L,2L). For q >= L, setting that bit leaves the leading bit
unchanged. Above H but below 2H, that leading bit is precisely H.
Consequently BSR(q OR L) always has a nonzero operand and equals
BSR(clamp(q,L,H)). The original bias and sign extension still apply.
Only caller-saved EDI changes before BSR. Existing decision eligibility
and 264-visit upper bound, lazy guards, arithmetic, fault order, ABI,
capability exclusions and fallback are preserved.

The test oracle searches each recorded root-to-call path for independent
BigInt bound witnesses. It retains the interval proof for the tree and
uses GNU assembly. ELF, mutation, linked-byte, dirty-register probe,
interpreter and fallback checks passed. All six implementations passed
the 2,056,575 valid grid, 282 edges and 256 dynamic records each.
2,376 further cases per Runelle version cover signed extremes, both OR
encodings, zero, 2H-1 and 2H, multiple incoming paths, wrong relations,
missing bounds and competing faults. Existing 145 classifier cases and
fuel/first-fault tests also passed. The --rank log including disassembly
matched the unmodified checkout byte for byte.

## Measurements

Linux 6.18.64 x86-64 Xeon Platinum 8573C VM CPU 2. Node 24.22.3,
binutils 2.44, GCC 14.2.0 -O3, rustc 1.85.0 -O checked overflow and
panic abort. Same seeded shuffled orders reversed on alternate rounds
as #271. Each batch times 2048 passes over 256 runtime pairs including
output checks. All 108 batches matched checksum 1853440. No discarded
samples. Separate startup includes spawning the ready-and-exit process.

| Implementation | Bytes | [Pilot](range-triage.csv) ns | [Confirmation](range-confirm.csv) ns median ± MAD | Range ns | Startup ms | Candidate wins / 12 |
|---|---:|---:|---:|---:|---:|---:|
| #271 | 126 | 3.2944 | 3.2394 ± .1265 | 2.8285–3.3894 | 1.7831 | 12 |
| Range | 109 | 2.1480 | 2.2256 ± .1668 | 1.9910–2.7158 | 1.6379 | — |
| GCC tree | 212 | 2.5560 | 2.1855 ± .1007 | 2.0699–2.6668 | 1.5550 | 7 |
| Rust tree | 174 | 2.3397 | 2.4676 ± .1121 | 2.1759–3.3752 | 1.8366 | 10 |
| GCC formula | 65 | 1.9500 | 1.8765 ± .1343 | 1.6701–2.1762 | 1.7301 | 2 |
| Rust formula | 91 | 1.8229 | 1.9984 ± .0973 | 1.7323–2.3551 | 1.8823 | 2 |

The candidate won 6/6 then 12/12 over #271. Median paired prior/candidate
ratio 1.428. Confirmation medians differed by 31.3% relative to #271.
GCC tree comparison is inconclusive. Rust tree trailed on this sequence.
Both formula controls remain faster. No startup or application speed
claim. No hardware-counter attribution or cross-host comparison.

## Reproduction from the trusted checkout root

    node --test --test-concurrency=1 compiler/experimental/linux-x64.test.js compiler/experimental/pair.test.js m1-m2-parity.test.js
    taskset -c 2 node compiler/experimental/pair.test.js --range
    for phase in triage confirm; do
      taskset -c 2 node compiler/experimental/pair.test.js --range-$phase >/tmp/range-$phase.csv
      python3 compiler/experimental/rank-stats.py /tmp/range-$phase.csv
    done
