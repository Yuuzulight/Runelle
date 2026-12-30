# Share identical rejection exits in a checked decision chain

Opt-in compilePairGuard above #273 eb79853270120518a217761a580f436bd27e521a.
[Source and domain](PARTITION.md), [classifier](RANK.md), [range proof](RANK-RANGE.md),
driver, inputs, C and Rust programs are unchanged. This covers the
[Mnimi run_parameter helper](https://github.com/Yuuzulight/Mnimi/blob/6d6e39ea317c0a3368337811d35259af4497eb78/src/variable.rs#L6-L12)
on synthetic inputs, without codec or application execution.

## Evidence and scope

For a valid pair #273 takes two JGE branches across literal exits and a
JMP after signed IDIV. Four copies of the same sign-extended return are
present. GCC formula uses a common invalid exit with three guard branches,
unsigned DIV and a branch around BSR for small quotients. Rust formula
also combines the divisor range, checks ordering and uses unsigned DIV,
BSR and saturating subtraction. The candidate keeps all four original
comparisons, IDIV, OR and BSR. On valid pairs it falls through to RET
without a taken branch. Its invalid path can now take a branch where
the original fell through. Timings only cover valid pairs.

Only verified pair decision entries ending in one unary call qualify.
Every preceding if must have exactly one literal arm, always returning
the same signed Int32. Each CMP remains in source order. The branch
goes to that exit on LT/EQ when the left arm returns and GE/NE when
the right arm returns. Inductively the continuation receives exactly
the same inputs and divisor hazard facts. Rejected inputs never execute
arithmetic. The terminal call has no continuation so execution can
fall through to classification. Lazy evaluation, overflow and division
exits, the 264-visit decision bound and register convention are unchanged.
Different literals, multiple calls, nonliteral exits or unsupported
arithmetic retain #273. No function names, constants or sample bounds
are used in recognition.

The test assembler independently enumerates all terminal paths before
rebuilding the listing. With exactly one call, the number of other
leaves must equal the call depth for each sibling to be a leaf. All
must be the same literal. It reuses the independently derived checked
arithmetic listing. Assembly, ELF mutation checks, linked bytes and
dirty-register probe passed. All six implementations matched 2,056,575
valid pairs, 282 edges and 256 dynamic pairs. Both revisions passed
2,376 range and 2,025 new guard cases, including negative and zero exits,
checked multiply/add/subtract/divide, lazy rejection and fallback.
Existing rank, fuel and competing fault tests passed. The previous
--range qualification and disassembly log was identical before and after.

## Timings

Linux 6.18.64 x86-64 Xeon Platinum 8573C VM pinned CPU 2, Node 24.22.3,
binutils 2.44, GCC 14.2.0 -O3, rustc 1.85.0 -O checked overflow and
panic abort. Seeded random order reversed in paired rounds. Each batch
checks 256 runtime pairs over 2048 passes. All 108 checksums matched
1853440. No discarded samples. Separate ready-and-exit startup includes
parent launch overhead. Wins count candidate faster in the same round.

| Implementation | Bytes | [Pilot](guard-triage.csv) ns | [Confirmation](guard-confirm.csv) ns median ± MAD | Range ns | Startup ms | Wins / 12 |
|---|---:|---:|---:|---:|---:|---:|
| #273 | 109 | 2.2232 | 2.3596 ± .1601 | 2.0279–3.0180 | 1.7114 | 12 |
| Shared exit | 80 | 1.8340 | 1.8257 ± .0638 | 1.7567–2.1265 | 1.6667 | — |
| GCC tree | 212 | 2.2498 | 2.3016 ± .1151 | 2.0516–2.8116 | 1.7100 | 11 |
| Rust tree | 174 | 2.3620 | 2.4800 ± .1403 | 2.2252–3.5073 | 1.6621 | 12 |
| GCC formula | 65 | 1.9268 | 1.8747 ± .1434 | 1.7069–2.5618 | 1.6789 | 6 |
| Rust formula | 91 | 1.7907 | 1.8205 ± .0823 | 1.7252–2.5000 | 1.8969 | 6 |

Candidate won 6/6 then 12/12 against #273, with median paired ratio
1.220 and 22.6% lower confirmation median. The paired formula ratios
were 1.004 and 1.001 respectively. Neither formula comparison supports
a winner. No startup, hardware counter, application or universal claim.

## Reproduction from trusted checkout root

    node --test --test-concurrency=1 compiler/experimental/linux-x64.test.js compiler/experimental/pair.test.js m1-m2-parity.test.js
    taskset -c 2 node compiler/experimental/pair.test.js --guard
    for phase in triage confirm; do
      taskset -c 2 node compiler/experimental/pair.test.js --guard-$phase >/tmp/guard-$phase.csv
      python3 compiler/experimental/rank-stats.py /tmp/guard-$phase.csv
    done
