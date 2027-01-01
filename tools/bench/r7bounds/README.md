# Nested vector loop register pressure on R7

R7 #423 at 6b1bdd16566abd1f7ecb9f056a3a95175e19db45, compiler/test
patch 53a9298991048c81a3e0941a916d4a97632db45a. Compare the same four
peers per round on one Linux x64 Xeon Platinum 8573C (CPU 2), GCC 14.2
-O3 -ffp-contract=off and rustc 1.85.0 opt-level=3 panic=abort. No
fast math or LTO. See pilot.json and confirm.json for flags, hashes,
inputs, launch order, outputs, profiles, build and individual timings.

## Scope and safety

After optimizer use counts have expired, live_intervals reuses their
arena for the deepest structural read of each virtual register. This is
only a priority estimate. Definitions and reads retain their original
interval endpoints, including backedge extension. In optimized vector
functions a saturated GPR pool can transfer a register from a strictly
shallower reader to a nested reader whose interval does not cross a call.
Ties keep the current holder. At most four transfers per function bound
the number of private slots. A victim uses a fresh slot throughout its
interval, including before the transfer point. Reusing a slot free at
the transfer could overwrite a value live earlier. These slots never
enter the recycling list. Allocation completes before code emission.
Registers stay in the existing target pool with existing save masks.
Call-crossing vector values go directly to the ordinary spill path,
sharing the previously duplicated slot allocation logic.

The transformation moves no IR instructions. Unsigned wraps, scalar and
paired bounds comparisons, load/store order, tails and arithmetic remain
unchanged. In matmul two store guards repeat earlier load checks on
recomputed indices. Removing them would require proving the same capacity
and same row and mutable column definitions along every incoming path,
including the high lane. A wrapped shape need not imply valid offsets.
Keep the checks and first-store ordering. Peers use the frozen checked
nonwrapping extent proof with per-access fallback on wrapped products.

Linux x64 disassembly of stdlib/stage6/linalg.runelle --lib, from the
pair-loop header through its backedge (static counts, no hardware counters)

| Loop | Inclusive offsets R7 → patch | Instructions | rbp memory operands | jae | Symbol bytes | Frame bytes |
|---|---|---:|---:|---:|---:|---:|
| matmul | 87e–9f8 → 84d–98c | 72 → 66 | 31 → 20 | 6 → 6 | 1451 → 1336 | 400 → 400 |
| matvec | 3f6–493 → 419–489 | 33 → 29 | 11 → 2 | 4 → 4 | 839 → 807 | 320 → 320 |

For example, matmul now increments r10 and holds capacities in rbx and
r12. Colder handle accesses move to memory. Other programs can trade more
frame space or outer-loop traffic for fewer hot accesses. Loop depth
alone cannot predict trip counts.

## Paired results

Six-round pilot won 18/24 matrix pairs. Twelve new balanced randomized
rounds per case follow. Medians are ns per term, key or byte. Change is
the median paired time ratio minus one. Wins compare the patch to each
peer separately out of twelve.

| Case | R7 | Patch | GCC | Rust | Change vs R7 | Wins R7/GCC/Rust |
|---|---:|---:|---:|---:|---:|---:|
| matmul even | 1.830 | 1.570 | .244 | .327 | −12.7% | 10/0/0 |
| matmul odd | 1.870 | 1.623 | .263 | .317 | −12.1% | 10/0/0 |
| matvec even | .930 | .695 | .366 | .387 | −25.1% | 11/0/1 |
| matvec odd | .863 | .738 | .380 | .359 | −11.4% | 10/1/0 |
| radix narrow | 36.508 | 36.749 | 20.379 | 21.472 | −2.0% | 6/0/0 |
| radix wide | 54.537 | 53.508 | 26.456 | 25.046 | +0.2% | 6/0/0 |
| plain CSV | 3.288 | 3.261 | 1.224 | 1.206 | ~0% | 6/0/0 |
| quoted CSV | 2.642 | 2.773 | 1.227 | 1.365 | +1.8% | 5/0/1 |

The quoted CSV pilot lost 5/6 (+6.3%). Both CSV and radix have
byte-identical R7 and patch objects. Treat their differences as noise.
Both peers still lead all eight medians. Inputs, checked peers, independent
oracles and timing boundaries come unchanged from the frozen benchmark
below. Matrix uses finite distinct inputs, separate multiply and add,
matching reductions and tails. Each timed result is checked. No inference
about peer alias behavior, concurrent mutation or nonfinite inputs.

Matrix median compile/link/no-work startup in ms (warm host caches)
was 23.350/19.613/2.177 R7, 20.532/19.816/2.026 patch,
118.784/19.925/1.331 GCC and 113.170/26.247/1.348 Rust.
Build samples are separate and too few for speed claims. Timed kernel
work includes tethers and scratch, excludes driver setup, warmup and
validation.

## Verification and replay

Stage 2 and 3 identical object SHA-256
9dd395ce1e2e7a9e163685743dca3ff060bb5d3ed1828fca5b6ba07cbe3a149d.
Object text plus rodata 367145 → 367817 B. Foundation 391232 B and
package 391440 B under 393216 B. Only 299 B remain to the next executable
segment page. Recheck any combined snapshot, especially changes near
vr_touch, regalloc_class or live_intervals.

59 focused tests passed including 90 shared/distinct handle cases each
at -O0 and optimized against a scalar order oracle. Three local numerical
suites redirected shared temp paths to the candidate and Stage 6d used
the available Clang 19 on PATH. Fuzz passed 52 differential, 16 traps,
163 parser inputs, 24 repeat compiles and six ARM text pairs.
The matrix preflight per peer includes 90 small shapes, five invalid
dimensions and three short/wrap exit-2 probes. Radix includes 1806 cases
and three traps, CSV 19531 cases. linalg -g and -O0 match R7, optimized
linalg changed deterministically on all four targets. opt381 kernels
matched R7 on all four. Native execution only on Linux x64.

From this evidence checkout with trusted reference commits available
(fetch codex/r5-cpu and refs/pull/423/head if needed), use an available
logical CPU in place of 2 as necessary.

```sh
set -eu
d=$(mktemp -d)
git worktree add --detach "$d/ref" efa0cad18184b7f8f891e2ee9ebaf85c07c49106
git worktree add --detach "$d/r7" 6b1bdd16566abd1f7ecb9f056a3a95175e19db45
for side in base final; do
  mkdir "$d/$side"
  (if test "$side" = base; then cd "$d/r7"; fi
   node -e 'const e={PATH:"/usr/bin:/bin",LC_ALL:"C"}; require("./tools/ci/package-stage6-release").bootstrapHostRc6(process.argv[1],e,e)' "$d/$side")
  cmp "$d/$side/rc6_2.o" "$d/$side/rc6_3.o"
  test "$(stat -c%s "$d/$side/rc6_3")" -lt 393216
  "$d/$side/rc6_3" stdlib/stage6/linalg.runelle --lib -o "$d/$side/la.o"
  objdump -d -Mintel --no-show-raw-insn "$d/$side/la.o" > "$d/$side/la.asm"
done
node --test --test-concurrency=1 tests/stage6-loop-pressure.test.js tests/stage6-row-pairs.test.js tests/stage6-pair-loads.test.js tests/stage6b-full-foundation.test.js tests/stage6c-lang-parity.test.js
node tools/verify/stage6-fuzz.js --rc6 "$d/final/rc6_3" --rt6 "$d/final/rt6.o" --json
for n in 6 12; do
  taskset -c 2 python3 -B tools/bench/r7bounds/paired.py "$d/ref/tools/bench/r5cpu" "$d/base/rc6_3" "$d/final/rc6_3" "$d/$n.json" --trials "$n"
done
```
