# Bounded Rice partition parameter

## Public source and semantics

[Mnimi variable::run_parameter](https://github.com/Yuuzulight/Mnimi/blob/6d6e39ea317c0a3368337811d35259af4497eb78/src/variable.rs#L6-L12)
at 6d6e39ea317c0a3368337811d35259af4497eb78 returns a u8 with no side
effects. It takes the integer quotient of atom count and group count,
computes its floor base-two logarithm and subtracts one with saturation
at zero. The [encoder](https://github.com/Yuuzulight/Mnimi/blob/6d6e39ea317c0a3368337811d35259af4497eb78/src/rice.rs#L432-L444)
uses it for run lengths. The [packed decoder](https://github.com/Yuuzulight/Mnimi/blob/6d6e39ea317c0a3368337811d35259af4497eb78/src/rice.rs#L1867-L1883)
computes the same quantity before decoding the groups.

This witness covers the entire helper domain of that packed decoder.
The [block bound](https://github.com/Yuuzulight/Mnimi/blob/6d6e39ea317c0a3368337811d35259af4497eb78/src/lib.rs#L151)
is 65536 bytes for these [record kinds](https://github.com/Yuuzulight/Mnimi/blob/6d6e39ea317c0a3368337811d35259af4497eb78/src/lib.rs#L1394-L1427).
[Channels and width are positive and count is a nonzero byte](https://github.com/Yuuzulight/Mnimi/blob/6d6e39ea317c0a3368337811d35259af4497eb78/src/rice.rs#L1806-L1824).
After warmup, eight frames per atom imply at most 8192 atoms. The decoder
rejects groups greater than atoms. Therefore 1 <= groups <= 255 and
groups <= atoms <= 8192. This envelope can include combinations that
never occur in a complete archive. The helper has no other observables.
No archive or audio data was used and no application speedup is inferred.

[partition.runelle](partition.runelle) checks this domain and divides
once. A balanced tree counts thresholds 4, 8, ..., 8192 reached by the
quotient. That equals max(0, floor(log2(q))-1) with range 0..12. Positive
division agrees with usize. The original Rust expression is compiled
in [partition.rs](partition.rs). Both languages also have the matched
threshold tree and [C](partition.c) has a leading-zero formula. All share
an adapter returning -1 outside the domain before division. This sentinel
represents rejection in the witness only. No claim is made about raw
Rust helper calls with invalid arguments or arbitrary usize values.
No valid input can divide by zero, overflow, or exhaust fuel.

## Private decision tree optimization

The [profile](partition-profile.csv) used the #192 compiler. Its median
was 13.644 ns/call vs 2.747 for the C tree and 2.748 for Rust. Linked
disassembly has 85 static dec/js pairs, 41 pushes, 38 pops and two calls
in 1574 function bytes. These are static counts, not per-call events.

The separate compilePairDecision API verifies the same private root
as compilePair, then admits exactly two declared functions, a unary Int
helper and the pair entry. A tree may test a parameter against an Int
literal or parameter with signed lt or eq and return an Int literal or
parameter. The entry may also tail-call the helper on a checked binary
operation over the two parameters in order. The code generator has no
kernel constants or name checks. Rejected shapes use the original pair
emitter. Existing entries remain unchanged.

* The verifier enforces depth <= 32, type, arity and backward-only calls.
  On a path each tree can perform at most 32 lazy tests costing four
  visits each. Three root visits, four for one terminal call including
  its binary argument, and one leaf give a conservative bound of 264.
  No repeats, recursion or continuation can observe unused budget.
* Tests and operand loads are total. Only the selected branch runs.
  Add, subtract and multiply check signed overflow immediately. Division
  checks zero then INT_MIN / -1 before signed idiv. An arithmetic failure
  returns the existing fault word before the classifier can run.
  Successful values are sign extended. Only volatile registers are used.
* The symbolic assembler independently matches complete typed nodes.
  GNU assembly, full ELF checks and linked-byte comparisons precede
  Runelle execution. Both versions passed direct calls and dirty-register
  ABI probes. The optimized function is 359 bytes with no pushes, pops,
  calls or fuel decrements. The prior witness object matched #192 exactly.
* The remaining gap is visible in the 98 static instructions vs 63 and
  46 for the C and Rust trees. The emitter retains general division
  guards despite dominating range checks, uses signed division and
  branches at every tree level. Formula controls use bsr. No hardware
  counter attribution or claim that a particular branch mispredicts.

## Verification and timing

Each version passed all 2,056,575 valid pairs by both direct call and
ABI probe against a multiplication-only threshold oracle. Another 282
boundary records and the 256 timed records agreed with BigInt halving
and the Runelle interpreter. The tested domain includes every power-of-two
transition, invalid signed extremes and zero denominators. Separate
cases exercise all four arithmetic operations, lazy arms, first faults,
reversed inputs, unsupported shapes, fuel, bad IR and target rejection.
The original 26 pair corpus objects match on fallback. The two default
native suites plus parity unit tests passed 8/8 without skips and the
#192 cursor qualification passed. No foreign-host or full CI run.

Debian 13.7 Linux 6.18.64 x86-64 VM, Xeon Platinum 8573C CPU 2,
Node 24.22.3, binutils 2.44, GCC 14.2.0 -O3, rustc 1.85.0 -O with
overflow checks and panic abort. Rust uses staticlib to retain the
standard ilog2 panic path. The common host receives 256 distinct synthetic
pairs over stdin, then times 2048 passes, 524288 calls per sample. Each
return is checked. All 138 samples including the profile returned checksum
1853440. The order rotates and reverses. Compilation, startup, input
transfer and qualification are excluded. Times include host checks and
the function call. Results are medians ± MAD in ns/call.

| Implementation | [6 rounds](partition-triage.csv) | [12 rounds](partition-confirm.csv) |
|---|---:|---:|
| #192 | 18.454 ± 2.178 | 19.749 ± 4.984 |
| Decision tree | 8.238 ± 1.382 | 8.670 ± 1.980 |
| GCC tree | 3.088 ± 0.282 | 3.333 ± 0.862 |
| Rust tree | 2.766 ± 0.053 | 3.996 ± 0.615 |
| GCC formula | 2.388 ± 0.201 | 3.396 ± 0.962 |
| Rust source formula | 3.992 ± 1.383 | 2.647 ± 0.514 |

The candidate won 12/12 over the prior emitter, median paired ratio
2.411x. It won 0/12 against either matched tree, 1/12 against GCC's
formula and 0/12 against Rust's formula. VM timing varied considerably.
The synthetic distribution carries no production-frequency weighting.

## Reproduce the original comparison

Use the clean 28700c2 worktree for the timing commands below. Later
revisions of the decision emitter also implement the [divisor proof](DIVISOR.md).
From the review checkout, create the sibling as described in the
[review guide](README.md) and change into it first.

    cd ../Runelle-cost

    node --test --test-concurrency=1 compiler/experimental/linux-x64.test.js compiler/experimental/pair.test.js m1-m2-parity.test.js
    node compiler/experimental/pair.test.js --partition
    for mode in profile triage confirm; do
      (ulimit -c 0 -t 100 && timeout 110 taskset -c 2 node compiler/experimental/pair.test.js --partition-$mode > /tmp/partition-$mode.csv 2> /tmp/partition-$mode.asm)
    done

The profile calls the unchanged entry under the name Runelle. In the
two candidate series Prior denotes that entry and Runelle denotes the
new entry. The witness is fixed and hash checked before compilation.
