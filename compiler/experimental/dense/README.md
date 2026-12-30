# Dense literal decisions in the private SysV pair inliner

Stacked on #358 at 95681cbf988fd815bb579fc3158d7f1321ccc88e. Only
`compilePairDense(source,'linux-x64')` selects this pass. The two-input
profile still rejects a third argument. Reuse [the exact scale study](../scale/README.md)
with its pinned library declarations, examples, loader, data, controls and
ABI. Both the signed operand and scale come from runtime records. The
other operand remains 2400 for multiplication or 1250 for division.

## Observation and scope

Disassembly of #358 shows up to nine equality tests after the two scale
guards. Each test reloads the same parameter, saves a temporary on the
stack, materializes a key, restores the temporary and compares. GCC instead
loads an indexed power. A candidate replaces a pure equality chain with
a bounded constant lookup. It retains both outer signed guards, each seed
and terminal Limit path, checked product and checked division. No scale
value, function name or particular table is assumed. Both functions fall
from 536 to 263 text bytes including 40 bytes of table. Remaining costs
include stack temporaries for the guards and IDIV even for a constant
divisor. Instruction costs were not isolated.

## Proof

* On verified trees recognize at least four consecutive ascending Int32
  literals compared for equality against one immutable parameter. All
  selected values and the default must be Int literals. Every omitted
  comparison is total. An argument expression still runs once before the
  call. Outer branches retain lazy order. The original literal pass gets
  first choice and the new pass retries the original tree only on its
  refusal or no selection.
* For n keys, subtract the first in a 32-bit register. An unsigned result
  i below n means the input equals first+i modulo 2^32. Each first+i is
  representable because the matcher checks ascending keys without wrapping.
  Thus each hit has one exact signed preimage. CMOVAE maps every other
  input to the default at n. EAX writes zero-extend. Depth bounds n to
  at most 32, within a positive signed byte. RIP-relative LEA and one
  indexed load read exactly one of n+1 immutable words after the return
  paths. No data-dependent code address or external pointer. EAX and ECX
  are existing scratch registers.
* Charge n times five original nodes (if, eq, parameter, key, result)
  plus the default to the expansion bound, including the already visited
  first if and single parameter visit. The 1024 budget still bounds all
  original paths below the 10000 fuel limit. Unsupported shapes keep
  ordinary lowering. Large expansions return the metered fallback.

## Evidence

From compiler/experimental on Linux x64 with an allowed core run

```sh
node scale/qualify.js dense
taskset -c 2 node scale/qualify.js dense pilot >/tmp/dense-pilot.csv
taskset -c 2 node scale/qualify.js dense confirm >/tmp/dense-confirm.csv
python3 scale/stats.py /tmp/dense-confirm.csv
```

The study pins both #358 objects and runs 764 records per operation per
implementation. Includes imported module checks, original visit counts,
BigInt, ABI probe, independent symbolic GNU assembly with fixture-specified
tables, object and linked bytes, and mutation checks. Additional tests
cover signed endpoint keys, immediate encoding boundaries, repeated tables,
checked sums, fuel exhaustion, early overflow and refusal of gaps,
duplicates, dynamic operands and faulting leaves. Prior fixed, scale and
remainder qualification and serial Linux/pair/parity tests passed.

Xeon Platinum 8573C core 2, GCC 14.2 -O3, Rust 1.85.0 -O with overflow
checks and panic abort, Node 24.22.3, GNU as 2.44. Same separately linked
-O2 driver, 256 records repeated 16384 times per sample with result checks
and checksum. Randomized order reversed in alternate rounds. Startup
medians (Node spawn through ready and exit) range 1.70–2.13 ms separately.
Raw pilot.csv gives 24/24 wins vs #358. Raw confirm.csv gives the following
medians in ns per checked call, candidate ranges and wins out of 12.

| Case | #358 | Dense (range) | GCC | Rust | Wins vs #358 / GCC / Rust |
|---|---:|---:|---:|---:|---|
| Mul valid | 6.389 | 3.121 (2.910–3.719) | 2.393 | 2.042 | 12 / 0 / 0 |
| Mul mixed | 5.774 | 3.357 (2.749–3.893) | 1.988 | 1.641 | 12 / 0 / 0 |
| Div valid | 6.764 | 3.394 (3.078–3.998) | 1.618 | 2.171 | 12 / 0 / 0 |
| Div mixed | 6.120 | 3.838 (3.456–5.221) | 1.898 | 2.123 | 12 / 0 / 1 |

Both controls remain faster overall. Results apply only to this cache-hot
private two-input workload. No application, production or three-input claim.
