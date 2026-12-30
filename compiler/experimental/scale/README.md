# Runtime scales on private SysV pairs

Base #356 at 577eed2a6d8eb62cc1e3310c937067a3d454f928. Only
`compilePairTerminal(source,'linux-x64')` enables this experiment.

## Scope and diagnosis

The pair profile refuses three runtime inputs. Use the second operands from
[the library tests](../../../stdlib.test.js#L304-L307) with runtime signed
operand and scale in both languages and Runelle. The wrappers call
`fixedMul(a,2400,scale)` and `fixedDiv(a,1250,scale)`. The harness pins
[math.runelle](../../../stdlib/math.runelle) and extracts the four exact
transitive declarations for each, dropping export visibility. No general
module support, arbitrary third input, or runtime-scale specialization.

#356 resolves neither dynamic scale test. Its object equals compilePairBranch.
The baseline has 70 static fuel decrements per function and calls through
the scale ladder because both error arms contain a repeat. Successful
execution costs 26 + 4 * min(scale,8) visits. The new lowerer retains all
runtime tests but inlines the checked tree including terminal faults.
Both functions shrink from 1383 to 536 text bytes. GCC uses an unsigned
bounds test and indexed factor load, with reciprocal arithmetic for division
by 1250. The controls use the equivalent ten-entry factor table and checked
Int32 product in source order. Runelle still has the branch ladder, operand
copies and checked IDIV. No individual instruction cost was isolated.

## Proof and verification

* Try the original literal pass first. On refusal retry the original verified
  tree with a single extra rule. A literal repeat count outside [0,10000]
  requires zero step calls. Evaluate count and seed in order, then return
  the Limit tag directly from the leaf. A seed fault takes precedence.
  The leaf never adjusts RSP or writes callee-saved registers. Other counts
  retain the old fallback. No scale or function name enters the rule.
* The 1024-node expansion budget counts both arms, expanded calls, repeat
  node and both operands. This bounds the original path below 10000 visits.
  A dynamic choice still evaluates only its selected arm. The private ABI
  exposes value or first fault only. Larger expansions retain metering.
* Per operation check 252 edge pairs against the imported interpreter,
  independent visit counts, BigInt and extracted interpreter, plus 512
  synthetic records against BigInt and extracted interpreter. Verify every
  record on both Runelle objects, GCC and Rust with ABI probes. Mixed rows
  include 63 Overflow and 18 Limit for multiplication, 31 and 41 for division.
  The valid sets have zero faults. Check independent symbolic GNU assembly,
  ELF and linked bytes, rejects for mutations, signature and target.
* Independent multi-function holdout tests negative and oversized counts,
  Division and MIN/-1 Overflow in seeds, lazy alternatives and valid-count
  fallback. A large call tree tests fuel exhaustion and prior faults.
  All twenty scale-literal objects (0–9, both operations) match #356.

## Reproduction

From this directory with a permitted core, run

```sh
node qualify.js
for mode in baseline pilot confirm; do
  taskset -c 2 node qualify.js "$mode" >"/tmp/scale-$mode.csv"
done
python3 stats.py /tmp/scale-confirm.csv
```

Linux x64 Xeon Platinum 8573C, core 2, Node 24.22.3, binutils 2.44,
GCC 14.2 -O3, rustc 1.85.0 -O -C overflow-checks=yes -C panic=abort.
Same -O2 driver without LTO. Each timed batch repeats 256 stdin pairs
16384 times with result checks and checksum. Separate spawn-ready-exit
medians include Node overhead and range from 1.75 to 2.77 ms. Build,
input setup and warmup excluded. This measures repeated cache-hot calls.

Raw CSVs contain the initial six-round baseline, six randomized paired
pilot rounds (24/24 wins vs #356) and twelve confirmation rounds with
shuffled then reversed orders. Pilot and confirmation emit identical
objects for the timed cases. Confirmation medians in ns/call follow.

| Case | #356 | New (range) | GCC | Rust | New wins vs prior / GCC / Rust |
|---|---:|---:|---:|---:|---|
| Mul valid | 12.422 | 6.229 (6.049–7.115) | 2.282 | 2.020 | 12 / 0 / 0 |
| Mul mixed | 14.218 | 5.431 (5.111–8.122) | 2.030 | 1.720 | 12 / 1 / 0 |
| Div valid | 12.724 | 6.627 (6.284–7.254) | 1.711 | 2.183 | 12 / 0 / 0 |
| Div mixed | 22.067 | 8.495 (6.416–12.132) | 2.540 | 2.673 | 12 / 0 / 0 |

Mixed division was noisy across all implementations. The single GCC win
coincided with a 14.956 ns outlier. Both optimized controls remain ahead.
