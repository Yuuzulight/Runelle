# Opt-in lowering for logarithmic integer classifiers

Frozen parent bb6698236fbaaaa114b3d74bc09186924a4113b1. Only the
experimental compilePairRank API requests this optimization. It starts
from compilePairDecision. No source changes to [the partition witness](partition.runelle),
driver, numeric inputs or C/Rust controls. See [the domain proof](PARTITION.md)
and [Mnimi run_parameter](https://github.com/Yuuzulight/Mnimi/blob/6d6e39ea317c0a3368337811d35259af4497eb78/src/variable.rs#L6-L12).
This measures one bounded numeric operation on synthetic data.

## Proof

After scalar verification and decision eligibility, inspect only a terminal
unary Int helper. Its tests must all be signed q < literal, with the same
immutable q. In-order traversal must contain at least four cuts starting
at a power of two >=2, doubling exactly each time. Leaf literals must
increase by one. Thus at every split all cuts in the left subtree are
smaller and all in the right subtree larger. Induction gives the leaf
index as the number of thresholds <= q, irrespective of tree balance.

Set L to half the first cut and H to the last. For every Int32 q, including
negative inputs and zero, the index is floor(log2(clamp(q,L,H))) - log2(L).
Signed CMOVs clamp before BSR, whose operand is now strictly positive.
The bias (first result minus log2(L)) must fit Int32. Adding it to BSR
can only produce one of the verified Int32 leaf literals. CDQE returns
the signed result. Only caller-saved EAX and EDI change in the replacement.

The entry tree, checked argument and fault exits precede this code unchanged.
The classifier contains no calls, faults, arithmetic, capabilities or
observable effects. The existing verified decision depth bound of 264
visits still fits the fixed 10000 budget. No metered or repeat path gains
eligibility. All other shapes use the previous code. The test oracle
independently partitions the entire signed domain, checks both endpoints
of each interval against a monotone BigInt bit-length formula and requires
the exact count of transitions. Empty intervals fail. GNU as supplies
instruction encodings independently of the byte emitter.

## Qualification and results

Linux 6.18.64 x86-64 Xeon Platinum 8573C VM pinned to CPU 2. Node 24.22.3,
binutils 2.44, GCC 14.2.0 -O3, rustc 1.85.0 -O with overflow checks
and panic abort. All six versions passed 2,056,575 valid pairs via an
independent doubling loop, 282 edge records and 256 distinct dynamic
pairs. Direct and ABI-probe calls, interpreter differential, object and
linked-byte validation, mutation checks, 145 extra cases per Runelle
revision and the existing fault/fuel fallbacks passed. All three runs
had identical qualification and disassembly logs.

The original function had 12 conditional threshold sites after signed
division. The replacement uses two conditional moves and one BSR.
Both versions retain the same entry checks and signed IDIV. Linked
pairi32 fell from 92 to 39 instructions. GCC and Rust can use unsigned
division after domain checks. Their formula controls also use BSR.
The remaining cost has not been isolated.

Six variants in seeded random order reversed every other round. Each
batch reads the unchanged 256 records before timing 2048 passes, including
output checks and checksum (1853440). All 108 timed batches passed.
Separate ready-and-exit startup medians include the parent process launch
overhead. No compiler build or link time is included. No outliers removed.

| Variant | Bytes | [Pilot](rank-triage.csv) ns | [Confirmation](rank-confirm.csv) ns median ± MAD | Range ns | Startup ms |
|---|---:|---:|---:|---:|---:|
| Prior | 330 | 3.7834 | 3.9134 ± .2941 | 3.6086–9.0227 | 1.6772 |
| Rank | 126 | 3.1517 | 3.2256 ± .2766 | 2.7974–7.2576 | 1.6971 |
| GCC tree | 212 | 2.1155 | 2.1559 ± .1080 | 2.0165–6.1575 | 1.7689 |
| Rust tree | 174 | 2.4018 | 2.5625 ± .2561 | 2.2073–4.1591 | 1.5809 |
| GCC formula | 65 | 1.8750 | 2.0399 ± .2962 | 1.6701–5.5805 | 1.8507 |
| Rust formula | 91 | 1.9292 | 1.9322 ± .1694 | 1.7474–5.4360 | 2.0391 |

Rank beat prior 6/6 and 11/12. Confirmation median paired prior/rank
was 1.226 and the two medians differed by 17.6% relative to prior.
Both languages remain faster on median for both algorithms. No startup,
codec, application or cross-machine improvement is claimed.

## Reproduce from the trusted checkout root

    node --test --test-concurrency=1 compiler/experimental/linux-x64.test.js compiler/experimental/pair.test.js m1-m2-parity.test.js
    taskset -c 2 node compiler/experimental/pair.test.js --rank
    for phase in triage confirm; do
      taskset -c 2 node compiler/experimental/pair.test.js --rank-$phase >/tmp/rank-$phase.csv
      python3 compiler/experimental/rank-stats.py /tmp/rank-$phase.csv
    done
