# Register allocation for bounded local loops

Separate opt-in `compilePairRegisters(source,'linux-x64')` above #361
b2a2d5c97b98ad312c609623a211601d433a2c6f. The benchmark keeps [the
existing inputs, source, validation, driver and controls](../README.md).
Both signed arguments vary at runtime. No new source shapes or record ABI.

## Proof and evidence

The prior loop reloads both fields and index from the frame, even in the
identity arm. The pass reuses the private leaf allocator. Only fully bounded
numeric loops qualify. A backward fixed point computes live slots across
both branches and loop back edges. Stores and increments conflict with
other live-out slots. Division reads its divisor slot. The allocator prefers
frequently used words, weighting references inside repeat bodies by eight.
This heuristic has no bearing on correctness. Unassigned words stay in
memory. Analysis failure, unbounded execution and non-loop sources retain
#361 bytes.

An independent forward analysis starts with distinct incoming argument
identities in EDI and ESI. Every assigned register read must find the
expected identity on every incoming path. A store replaces the identity,
an increment reads and retains it, and joins intersect identities. A new
back edge can invalidate an earlier assumption, forcing rechecking. Fault
exits observe no local words. Only EDI, ESI and R8D through R10D can
hold locals. EAX remains scratch, ECX holds the divisor, EDX and R11D
remain available for the division sequence. Incoming argument reads must
still see their original identity. All five candidate registers are volatile
under SysV. No frame changes, calls or operation reordering.

The harness asserts identical checked operation streams and original fuel
bounds (965 and 1210), pins both #361 object hashes, checks 656 records per
function and reuses the ABI probe, independent GNU assembly, ELF and linked
byte checks. The assembler shares the checked operation list and mapping.
Additional tests reject bad colors, divisor aliases, incoming argument
clobbers, branch-join conflicts and loop-back conflicts. Native holdouts
exercise a field swap followed by signed division and a nested repeat,
including competing faults. The prior 9999/10000/10001 and invalid-count
seed tests remain active. Prior Euclid, dense, scanner immediate, remainder
and eight serial Linux/pair/parity tests passed. Interpreter module CLI
returned 1 and 420 for the documented GCD and LCM examples.

Disassembly counts static RSP memory operands, not dynamic cache misses.
GCD falls from 79 to 3 (788 to 452 text bytes), LCM from 145 to 16
(1462 to 879 bytes). The checked quotient, product and subtraction, loop
branches, register copies and all source iterations remain.

## Reproduction

Run from compiler/experimental on Linux x64 with an allowed core.

```sh
node euclid/qualify.js registers
taskset -c 2 node euclid/qualify.js registers pilot >/tmp/register-pilot.csv
taskset -c 2 node euclid/qualify.js registers confirm >/tmp/register-confirm.csv
python3 euclid/stats.py /tmp/register-confirm.csv
```

Xeon Platinum 8573C core 2, Node 24.22.3, binutils 2.44, GCC 14.2 -O3,
Rust 1.85.0 -O with overflow checks and panic abort. Same separately
linked -O2 driver without LTO. Each timed sample checks and consumes
64 passes over 256 runtime records. Separate Node spawn/ready/exit
medians span 1.66–2.64 ms. Timed work excludes build, startup, setup
and warmup. Order shuffled and reversed in alternate rounds.

Six pilot rounds won 23/24 vs #361 (one mixed GCD loss). Twelve
confirmation rounds follow. Times are medians in ns/call with candidate
ranges. Reduction is median of 1 minus candidate/prior within each pair.

| Work | #361 | Registers (range) | GCC | Rust | Reduction | Wins vs prior / GCC / Rust |
|---|---:|---:|---:|---:|---:|---|
| GCD regular | 185.58 | 146.90 (131–376) | 47.83 | 51.87 | 20.1% | 10 / 0 / 0 |
| GCD mixed | 148.74 | 119.18 (101–283) | 31.80 | 43.67 | 19.0% | 10 / 0 / 0 |
| LCM regular | 310.81 | 118.89 (106–265) | 39.65 | 50.13 | 49.5% | 12 / 0 / 1 |
| LCM mixed | 224.87 | 137.88 (115–321) | 49.13 | 60.84 | 33.6% | 10 / 0 / 0 |

All raw observations retained in pilot.csv and confirm.csv. There was
substantial host variability. Regular LCM prior ranged from 171 to 491 ns
and its pilot paired reduction was 30.9%. The single Rust win coincided
with an outlier. Both controls remain substantially faster overall.
