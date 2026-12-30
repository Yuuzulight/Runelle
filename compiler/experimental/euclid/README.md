# Two-word local state and whole-function fuel bounds

Experimental Linux x64 pair profile above #359 (94edf1cf6df706412d3d9e55001552efb58f93c2).
The existing scalar compiler rejects the Pair accumulator. The benchmark
compares two **new** private APIs. Prior is the fully metered
`compilePairLocal` and Runelle is `compilePairBudget`. Neither replaces
an existing profile. No speed comparison against #359 is possible.

## Source and interface

Use the actual [math library](../../../stdlib/math.runelle) at this base.
The harness checks its SHA-256 and extracts the two-Int Pair declaration
and complete transitive function declarations, removing export visibility.
Both signed operands arrive independently at runtime via the existing
pairi32 ABI. The root call with two zero placeholders is validated before
substitution. Local records stay inside a 3072-byte leaf frame. The compiler
accepts no external assembly or IR. No general module, collection, record
ABI or third argument. The earlier byte leaf supplies the checked parse,
typed local layout, staging of simultaneous updates and branch machinery.
The numeric profile excludes Bytes, enums, contracts, and effects. It adds
checked signed division with explicit zero and MIN/-1 exits, saving and
restoring the visit counter around CDQ/IDIV.

* gcd_int checks both absolute values in order, seeds the pair, runs
  47 bounded Euclidean iterations and selects the first component.
* lcm checks zero before absolute value, computes gcd using negative
  magnitudes over 48 iterations, then divides before checked multiplication.
  The zero-divisor state is an identity step in both loops. The source
  retains those steps. No early-exit rewrite.
* GCC and Rust use the same signed domains, fixed loop counts and checks.
  Their remainder operator replaces x - trunc(x/y)*y. On the nonzero
  path the product magnitude is at most |x| with x's sign, and the
  remainder fits. The negative-domain loop explicitly handles y = -1.
  Nonzero operands guarantee a nonzero GCD by Euclid's bound for 32-bit
  inputs. Both controls return the same overflow tag. No extra checks
  for impossible faults or artificial barriers inside competitor loops.

## Proof and validation

An expression costs one plus its operands, plus the called body when
applicable. A lazy decision charges its test and the larger arm. A valid
literal repeat charges count, seed and count times its step bound. Costs
saturate at 10001. Unknown or invalid counts force the conservative path
when reachable. Analysis runs after the checked expansion limit. Only a
complete bound at most 10000 permits removing charge instructions. The
private result observes value or first fault, never remaining fuel. All
non-charge operations must match the metered stream exactly. The two
source bounds independently sum to 25 + 47×20 = 965 and 58 + 48×24 = 1210.
No changes to loop counts, divisions, overflow branches or seed evaluation.

Each operation has 144 boundary records including INT_MIN, zeros and
consecutive Fibonacci inputs, plus 512 runtime records. The harness checks
the imported interpreter on the boundary grid, the extracted interpreter
and BigInt oracle on all records and both direct and ABI-probed calls.
Tests cover 9999/10000/10001 visits, dynamic and invalid counts, faulting
seeds, signed division, swapped fields, lazy arms, signature and target
refusal. GNU as independently assembles the operation list. ELF structure,
linked bytes and mutation rejection are checked before execution. The
assembly oracle shares the typed operation list, so interpreter comparisons
and explicit visit sums are separate checks on source lowering.

## Timing

Xeon Platinum 8573C Linux x64 core 2, Node 24.22.3, binutils 2.44, GCC
14.2 -O3, rustc 1.85.0 -O with overflow checks and panic abort. Same -O2
driver without LTO, 64 passes over 256 stdin records with result validation
and consumed checksum. Regular GCD uses signed 32-bit draws. Regular LCM
limits magnitudes below 46000 so all products fit. Mixed sets interleave
boundary records with full-range draws. GCD mixed includes 27 overflows,
LCM mixed 211, many after the loop. These cache-hot batches exclude build,
input setup, warmup and process startup. Separate Node spawn/ready/exit
medians 1.69–1.89 ms.

Raw baseline.csv covers the metered study. Six shuffled, reverse-paired
pilot rounds won 22/24 vs metered. Twelve confirmation rounds follow in
ns per checked call, with candidate ranges. See pilot.csv and confirm.csv.

| Work | Metered | Bounded (range) | GCC | Rust | Wins vs metered |
|---|---:|---:|---:|---:|---:|
| GCD regular | 244.18 | 172.79 (146–219) | 46.02 | 50.98 | 12/12 |
| GCD mixed | 199.31 | 158.94 (127–215) | 31.65 | 39.88 | 10/12 |
| LCM regular | 223.61 | 180.54 (150–209) | 37.65 | 51.20 | 11/12 |
| LCM mixed | 227.35 | 181.41 (166–202) | 50.74 | 62.00 | 12/12 |

Both controls won all 48 comparisons. GCD text shrank 1460→788 bytes
and LCM 2722→1462. Disassembly shows 48 and 90 static charge sequences
removed. The bounded code still has 79 and 145 static RSP memory operands
respectively, including repeated loop-state copies, plus explicit checked
quotient/product/subtraction. These counts do not isolate cycle costs.

From this directory, using an allowed core, run

```sh
node qualify.js
for mode in baseline pilot confirm; do
  taskset -c 2 node qualify.js "$mode" >"/tmp/euclid-$mode.csv"
done
python3 stats.py /tmp/euclid-confirm.csv
```

The interpreter CLI also returned 1 for gcd_int(1836311903,1134903170)
and 420 for lcm(-84,30) via run-modules with stdlib/math.runelle.
Native evidence is limited to the private compiler API.
