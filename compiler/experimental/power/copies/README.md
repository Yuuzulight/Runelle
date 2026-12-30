# Removing redundant physical register copies

Opt in with `compilePairCopies(source,'linux-x64')` above #363
d34b1398c77d58466471ec4e68dc6b22f3b915f4. Same [power study](../README.md),
original checked multiplication algorithm, runtime base and exponent,
input distributions, controls and private ABI. No new source forms.

## Evidence and proof

The allocated loop repeatedly copied a register into EAX and back to
itself while staging both state fields. Prior disassembly has 23
instructions per successful iteration including the head test and back
edge. The candidate removes 11 moves per iteration, leaving 12 instructions.
The hot GCC and Rust loops have five and four respectively. Across the
whole function, 48 static moves disappear and text falls from 714 to 602
bytes. The remaining loop still copies operands, tests the index and jumps
back. No individual cycle attribution.

* Only run after verified register allocation. Within each contiguous
  sequence of register loads and stores, track registers already equal
  to EAX. Skip identities and loads overwritten before any use. Every
  label, branch, memory reference or other instruction ends the sequence.
* Independently replay the original and shortened sequence using distinct
  symbols for EAX, ESI, EDI, R8D, R9D and R10D. Accept only identical
  final assignments to all six at every boundary. Copies select one
  incoming symbol, so equality covers all input words. No skipped move
  changes flags. Numeric locals are 32-bit and the return explicitly
  sign extends EAX or writes a fault tag. No upper register bits are
  consumed by this profile. No jump enters a sequence. Reject invalid
  deletions and retain the prior object when unproved.
* Keep the original verified operation list, register assignment and
  281-visit proof. Omit instructions only at final encoding. The harness
  pins #363 object bytes and validates the new ELF and linked bytes using
  GNU as over the retained operations. The assembler shares the skip
  list. Separate checks include all 7776 five-move sequences on three
  registers, invalid deletions, a swapped-field division holdout, and
  the prior checked fuel, first-fault and overflow cases. All 1030 power
  records matched, including the 518 imported-module boundary comparisons.
  The interpreter CLI returned INT_MIN for pow_checked(-2,31). Prior power,
  Euclid registers, dense, scanner immediate, remainder and eight serial
  Linux/pair/parity tests passed.

## Reproduction

From compiler/experimental on Linux x64 with an allowed core run

```sh
node power/qualify.js copies
taskset -c 2 node power/qualify.js copies pilot >/tmp/copy-pilot.csv
taskset -c 2 node power/qualify.js copies confirm >/tmp/copy-confirm.csv
python3 power/stats.py /tmp/copy-confirm.csv
```

Xeon Platinum 8573C core 2, Node 24.22.3, GNU as 2.44, GCC 14.2 -O3,
rustc 1.85.0 -O with overflow checks and panic abort. Separate -O2
driver without LTO. Per timed sample 256 stdin records repeated 2048
times with checked results and checksum. Shuffled order reversed every
other round. Startup measured separately (Node spawn through ready and
exit, medians 1.85–2.08 ms). Build, input setup and warmup excluded.

Six pilot rounds won 12/12 against #363. Twelve confirmation rounds
per shape follow, in ns per checked call. Reduction is median of
1 minus candidate/prior within each pair.

| Shape | #363 | New (range) | GCC | Rust | Reduction | Wins vs prior / GCC / Rust |
|---|---:|---:|---:|---:|---:|---|
| Regular | 19.42 | 11.23 (10.23–21.64) | 5.67 | 7.43 | 41.9% | 11 / 0 / 0 |
| Mixed | 14.73 | 9.85 (8.78–17.12) | 5.01 | 6.47 | 30.2% | 11 / 0 / 0 |

Raw pilot.csv and confirm.csv retain both losses and all outliers.
Both peers remain faster. This evidence covers only these cache-hot
calls, without any production or general performance claim.
