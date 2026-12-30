# Checked signed remainder in a register loop

Frozen base #282 d441122ef7ab0b5c573d02174688dca6c57d3b64.
The [synthetic scalar recurrence](kernel.runelle) uses the unchanged body
and signature of [Runelle rem_int](https://github.com/Yuuzulight/Runelle/blob/d441122ef7ab0b5c573d02174688dca6c57d3b64/stdlib/math.runelle#L22)
without the module export annotation. It does not represent an application
or an array benchmark. It takes a signed count and seed at runtime, updating
the state on step i to the signed remainder of (37x+i) by (10000019+i).
Each step needs the previous signed result. No closed form or step skipping
is used. The earlier #282 result eliminated repeated zero work on a different
input program and cannot be extrapolated to this loop.

The synthetic divisor offset was chosen before timing to avoid early
convergence. An initial offset of 257 left just four distinct states at
step 369. With the pinned offset all 256 states were distinct at the
common checkpoints of 20 and 369 steps respectively. The independent
BigInt oracle checked that all 15342 short and 127104 long updates per
pass changed the state. Fixed input sequences are repeated for timing.

## Eligibility and exact behavior

Only compilePairRemainder requests the new encoder. Start with #282's
validated pair result. The typed entry must return a repeat on separate
parameters, in either order. Its step must call a two-Int helper exactly
equivalent in typed structure to a - (a / b) * b. Its two eager operands
can each be a left-associated tree of checked add/subtract/multiply with
literal or parameter leaves and atomic right operands. No test of source
names, offsets or coefficients. Reject other shapes to unchanged bytes.

Six visits cover the root and repeat inputs. Each successful step costs
one call visit plus both operand tree sizes plus seven helper visits.
In this fixture the total is 16. The unsigned count guard enters the
register loop only when the full count fits (at most 624 here). Negative
and larger counts use the literal original machine code before arguments
change. This also retains partial-step fault order and the 10000 repeat
bound. No continuation reads remaining fuel. Zero iterations return
the seed. Evaluate numerator before denominator, checking each operation
before the next. Check zero divisor and INT_MIN divided by -1 before
signed IDIV. For the remaining inputs, truncation toward zero means the
quotient times divisor lies between zero and the dividend, inclusive.
Its subtraction also fits Int32 and equals EDX. Use this remainder as
the next state. Only caller-saved registers change. The stack and input
records stay untouched on the fast path.

Both controls use checked multiply and add, signed remainder and the
same fault codes. They reject invalid counts before looping. After
624 steps ten visits remain, enough for the next call and both operands
but insufficient to reach division. Both controls return Limit at that
point after checking arithmetic. Boundary holdouts also cover an overflow
in this partial step and a zero divisor that fuel prevents reaching.

## Evidence

The original pairi32 has two calls per step, sixteen fuel decrements,
IDIV, then checked multiply and subtraction to reconstruct the remainder.
The candidate retains IDIV on every step but uses its remainder register,
without calls, stack traffic or per-node fuel checks on the fast path.
Both GCC and Rust also use IDIV, encode the multiplier directly, form
the divisor with LEA and eliminate provably impossible division faults.
The candidate still materializes constants and retains generic guards.
All three have a division dependency across iterations. This is disassembly
evidence, without a hardware-counter attribution.

Each implementation passed 2507 records (117 boundary, 1878 prefix sweep
and 512 timed). Independent BigInt signed remainder supplies expected
results. The interpreter checks boundary and dynamic rows. A further
614 rows per Runelle revision cover swapped inputs, signed extremes,
zero and negative divisors, partial fuel and invalid shapes. Fixed
eligibility expectations, independent assembly with a recursive visit
oracle, ELF and linked-byte mutation checks and dirty-register ABI probes
passed. The six previous objects (calendar, Media, Aether, Mana, partition
and #282 accumulator) matched byte for byte. The previous cross study,
index, guard and accumulator gates and eight regression tests passed.
The CLI interpreter returned -4368900 for count 624 and seed -421.

## Timing

Linux 6.18.64 x86-64 Xeon Platinum 8573C VM CPU 2, Node 24.22.3,
binutils 2.44, GCC 14.2.0 -O3 and rustc 1.85.0 -O checked overflow
and panic abort. Random seeded shuffle then reverse each pair. One
warmup batch per variant and distribution. Each timed batch checks
256 passes over 256 runtime pairs including per-call validation and
checksum, excluding input transfer and process startup. All 144 batches
retained. Short counts 20..100 average 59.93 steps. Long counts 369..624
average 496.5. Startup is separate ready-and-exit wall time including
parent spawn overhead.

| Shape | Variant | Linked bytes | [Pilot](pilot.csv) ns/call | [Confirmation](confirm.csv) ns/call median ± MAD | Range ns | Startup ms | Candidate wins pilot / confirm |
|---|---|---:|---:|---:|---:|---:|---:|
| Short | #282 | 490 | 418.37 | 430.50 ± 14.43 | 405.13–462.78 | 1.851 | 6/6 · 12/12 |
| Short | Candidate | 625 | 317.98 | 337.16 ± 12.06 | 297.34–350.37 | 1.678 | — |
| Short | GCC | 81 | 316.77 | 317.99 ± 8.86 | 299.81–387.98 | 1.699 | 3/6 · 4/12 |
| Short | Rust | 89 | 314.99 | 331.06 ± 11.37 | 303.32–359.05 | 1.699 | 3/6 · 5/12 |
| Long | #282 | 490 | 3432.63 | 3456.46 ± 30.44 | 3408.66–3692.78 | 2.012 | 6/6 · 12/12 |
| Long | Candidate | 625 | 3093.13 | 3081.12 ± 36.41 | 3040.30–3297.60 | 1.884 | — |
| Long | GCC | 81 | 3086.04 | 3071.45 ± 40.22 | 3012.07–3250.10 | 1.879 | 4/6 · 4/12 |
| Long | Rust | 89 | 3020.99 | 3051.88 ± 20.29 | 3010.91–3310.40 | 1.993 | 2/6 · 3/12 |

Median time fell 21.7% short and 10.9% long against #282.
Long-run median ns per actual step including driver overhead were
6.962 prior, 6.206 candidate, 6.186 GCC and 6.147 Rust. Both controls
had lower medians in both distributions. No peer win, startup benefit
or application speed claim. Preserving fallback costs 135 extra bytes.

## Reproduction from a trusted checkout root

    node cli.js check compiler/experimental/remainder/kernel.runelle
    node --test --test-concurrency=1 compiler/experimental/linux-x64.test.js compiler/experimental/pair.test.js m1-m2-parity.test.js
    taskset -c 2 node compiler/experimental/pair.test.js --guard
    taskset -c 2 node compiler/experimental/cross/qualify.js
    taskset -c 2 node compiler/experimental/cross/qualify.js index
    taskset -c 2 node compiler/experimental/accumulator/qualify.js
    cd compiler/experimental/remainder
    taskset -c 2 node qualify.js
    for mode in pilot confirm; do
      taskset -c 2 node qualify.js "$mode" >"/tmp/remainder-$mode.csv"
      python3 stats.py "/tmp/remainder-$mode.csv"
    done
