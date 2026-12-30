# Unsigned product threshold via a guarded Int32 quotient

## Source and scope

The public [Aether large_q4k predicate](https://github.com/Yuuzulight/Aether/blob/41d81aa93c541a4acc14e6b65a3b3051b5bb940e/src/backend/cuda_backend.cpp#L35-L37)
computes whether two uint32 dimensions have a uint64 product of at least
12,582,912. [launch_projection](https://github.com/Yuuzulight/Aether/blob/41d81aa93c541a4acc14e6b65a3b3051b5bb940e/src/backend/cuda_backend.cpp#L425-L440)
uses this for projection index 1 (type 12), with nonzero dimensions, columns
divisible by 256 and a remaining batch of 32 to 63.
Revision 41d81aa93c541a4acc14e6b65a3b3051b5bb940e, file SHA-256
d762a1801e0ce41927751d2d366941c98b6a86815335d44b66a5af5567bfea23,
lines 35–37 with LF d8797df42bfa3538e98b6df5ae5ebaeb916a1d17bae014b1e31612c1f8499b2a.
Copyright (c) 2026 Mashiron Labs. See [Mashiron-1.0](Aether.LICENSE)
and [notice](Aether.NOTICE). Changes here are separate Runelle, C and
Rust numerical adaptations with the private pair ABI. No upstream file
was modified. No model, CUDA device, driver or application was run.

## Exact semantics

Use the same two 32-bit words in every variant, passed as signed Int32.
Return Int64 0 or 1. K is the inclusive threshold minus one. The optional
compilePairProduct path accepts only the complete verified typed structure
in large.runelle, with either parameter order and any literal 0 <= K <= INT_MAX.
All names are irrelevant. A zero factor returns 0 first. A negative signed
word represents at least 2^31, so with a nonzero partner it exceeds K.
Otherwise x and y are positive and floor(K/x) < y iff x*y > K. No division
by zero, signed overflow or effect is reachable. The longest path visits
3 root nodes, four tests at 4 each, a final test at 6 and one leaf, or 26
of 10,000 fuel. Every unproved shape goes to the previous checked emitter.

MOV into EAX and ECX clears both dirty upper halves. The low 64 bits of
IMUL give the complete unsigned product since (2^32-1)^2 < 2^64.
CMP overwrites multiplication flags, with an exact nonnegative immediate.
Unsigned SETA and MOVZX return the canonical result. No stack or preserved
register is touched. The prior 584-byte object text contains 28 static
fuel decrements, 17 pushes and IDIV. The 21-byte candidate uses seven
instructions. No default entry, CLI or scalar dialect change.

## Qualification and reproduction

From a trusted checkout rooted at this draft, use Linux x64 with the tools
below on PATH. The entry accepts only fixed modes and pinned fixtures.

    cd compiler/experimental/product
    node qualify.js
    taskset -c 2 node qualify.js triage > /tmp/product-triage.csv
    taskset -c 2 node qualify.js confirm > /tmp/product-confirm.csv
    python3 stats.py /tmp/product-confirm.csv

Before calls the test checks interpreter answers against BigInt products,
independent GNU assembly, absence of text relocations, full ELF layout,
mutation rejection and linked symbol bytes. Direct and dirty-register probes
test 873 edge records (19 squared extreme pairs plus four neighbors for 128
aligned widths) and 256 distinct dynamic inputs for each of six variants.
Six other constants including 0, 127, 128 and INT_MAX with reversed parameters
pass 2,166 more pairs. Nine byte-identical fallback objects pass 20 checks
including lazy faults, fault priority, overflow and fuel exhaustion. Invalid
IR, signature and foreign targets are rejected. No external object input.

Prior Runelle #218 92b0de46db56416e9e608d2897586eceaa50ccb7 object SHA-256
8332e4d0a27e2ea6f720dcf3f69d901d2419997449c2d301f962e8efc1ccc08b.
Candidate object 85b5e5b43677e88c6e39ddd629d2d659645bdf440bb4d343a33c85cc5b038c6e.
Qualification and both timing runs had byte-identical disassembly logs.

## Same-host measurements

Linux 6.18.64 x64 Xeon Platinum 8573C VM CPU 2, Node 24.22.3, binutils
2.44, GCC 14.2 -O3, Rust 1.85 -O with overflow checks and panic abort.
The C and Rust direct products implement the upstream algorithm. Quotient
controls implement the Runelle expression. Each sample passes 256 synthetic
dimension pairs through stdin, including 131 true results, then repeats
2,048 times checking every result. No production-frequency assumptions.
The common clock measures the checked call loop, excluding startup and I/O.
Spawn measures a fresh no-input ready-and-exit process from Node, including
launcher overhead with warm filesystem caches. No compiler latency inferred.

| Variant | [6 median ns](triage.csv) | [12 median ± MAD ns](confirm.csv) | Spawn ms | Candidate wins |
|---|---:|---:|---:|---:|
| Prior | 9.0190 | 8.6766 ± 0.1583 | 1.5638 | 12/12 |
| Runelle | 1.1891 | 1.2001 ± 0.0578 | 1.5432 | — |
| C | 1.1941 | 1.2640 ± 0.0864 | 1.4463 | 7/12 |
| Rust | 1.1922 | 1.2153 ± 0.0346 | 1.4585 | 4/12 |
| C quotient | 2.1102 | 2.0752 ± 0.0657 | 1.5244 | 12/12 |
| Rust quotient | 2.0908 | 1.8458 ± 0.1152 | 1.4661 | 12/12 |

All 108 checksums were 268288. Orders rotate and reverse, balancing all
positions every six rounds. Median paired prior/candidate ratio 7.2143,
from 115.25 to 833.24 million checked calls/s by reciprocal medians.
No clear advantage over equivalent direct products. Full qualification
wall time 1.440 s, triage 1.543 s and confirmation 1.670 s including builds.
The common loop matters at this scale. This cannot predict application
speedup, GPU throughput or inlined C++ performance.

See [additional qualification and mixed timing](audit/README.md).
