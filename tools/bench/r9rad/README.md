# R9 nested word reads

Base #426 bc967165af42896b299926c8bb619f938a198587. Compiler and independent
test 492915c8396adb27c71a675f2a7c6f57c3215882. The benchmark suite stays at
efa0cad18184b7f8f891e2ee9ebaf85c07c49106 with identical sort, CSV,
linalg and vheap sources. Results apply to one Linux x64 host.

## Evidence and decision

Disassembling R9 radix_sort_u64 showed spills immediately after input
and histogram loads, then reloads for shift, mask and checked addition.
Static whole-function counts from the four linked binaries follow.

| Code | Bytes | Instructions | Stack references | Branches |
|---|---:|---:|---:|---:|
| R9 | 1663 | 361 | 154 | 46 |
| Candidate | 1529 | 347 | 131 | 46 |
| GCC | 694 | 175 | 26 | 24 |
| Rust | 794 | 202 | 16 | 26 |

From header through backedge the histogram drops from 25 to 16 frame
references (b9f–c9c → bbd–c8d) and scatter from 30 to 19 (de6–f19 →
d96–e91). Both keep their original unsigned branches (4 and 5) and one
signed overflow branch each. Frame allocation stays 288 B. The gain here
comes with reduced spill traffic. Neither loop used a scaled SIB transfer.

CSV spills a byte for repeated comparisons. R9 csv_count_rows has 38
stack references and 37 branches against GCC 7/25 and Rust 0/20.
An exploratory removal of the vector gate left the radix shift and bucket
on the stack. The initial measured version admitted scalar loads of all
widths. It cut CSV stack references to 34 but kept all 37 branches and
spilled the row counter. Plain CSV lost 5/6 pairs (+12.9% paired time).
We rejected that version. all-loads.patch against R9 and all-loads-pilot.json
record the negative. The source of the CSV slowdown is uncertain.

The retained rule admits scalar intervals starting at their own word
load with scale 3. Such loads can also qualify for indexed transfers when
base and index are in registers. Byte reads already permit indexed access
into scratch. The rule depends only on checked IR and pressure. It leaves
the existing vector policy intact. Only optimized non-debug GPR intervals
read at nesting depth ≥2 and not spanning calls can displace a strictly
shallower reader at saturation. Existing four-transfer limit, target pools,
save masks, interval endpoints and dedicated whole-lifetime spill slots
remain. All allocation precedes emission. The IR order, aliasing, unsigned
wrapping address arithmetic, bounds guards, signed overflow traps and
tether lifetimes stay intact. Low-trip loops may still pay extra outer
traffic. This is a priority heuristic.

## Measurement

Xeon Platinum 8573C CPU 2, Linux 6.18.64, GCC 14.2 -O3 -ffp-contract=off,
rustc 1.85.0 opt-level=3 panic=abort. Balanced randomized rounds use the
same seed, checked algorithms and independently validated outputs per peer.
Both radix implementations in C and Rust retain checked signed addition,
bounds, eight histograms, uniform-byte skips, stable scatter and scratch
management. Eight arrays of 28672–36864 keys per batch. CSV covers plain
and quoted inputs including embedded newlines and escapes. Matrix keeps
the two-lane reduction and tails. Each driver separates setup, warmup,
compute and full validation. Kernel-side scratch and tethers are timed.

The restricted six-round pilot won all 12 radix pairs. Below are 12
fresh rounds with median ns/key, byte or term, median paired time change
against R9 and wins out of 12 against R9/GCC/Rust. See confirm.json for
individual measurements, ranges, build flags, hashes and ordering.

| Case | R9 | Candidate | GCC | Rust | Change | Wins |
|---|---:|---:|---:|---:|---:|---:|
| Radix 24-bit | 33.712 | 28.883 | 20.276 | 21.010 | −17.31% | 12/0/0 |
| Radix 64-bit | 51.962 | 42.951 | 24.515 | 23.310 | −16.97% | 11/0/0 |
| Plain CSV | 3.115 | 3.164 | 1.129 | 1.145 | +0.24% | 5/0/0 |
| Quoted CSV | 2.538 | 2.592 | 1.239 | 1.332 | +2.43% | 5/0/0 |
| Matmul even | 1.612 | 1.570 | .233 | .315 | +0.49% | 6/0/0 |
| Matmul odd | 1.538 | 1.553 | .271 | .303 | −0.03% | 6/0/0 |
| Matvec even | .681 | .654 | .357 | .371 | −6.40% | 8/0/1 |
| Matvec odd | .663 | .664 | .342 | .341 | −0.28% | 6/0/0 |

Wide-key candidate range 40.64–60.67 vs R9 49.13–58.05. Narrow keys
27.38–33.27 vs 31.47–36.40. Both peers still lead. CSV and matrix
objects are byte-identical to R9. Treat their fluctuations as noise.

Radix compile/link/no-work process startup medians (ms, warm OS caches)
were R9 6.858/19.632/1.377, patch 7.386/17.732/1.353,
GCC 42.165/18.121/1.775 and Rust 45.031/18.749/2.176.
Only three builds each, candidate built after controls. No build-time claim.

## Verification

44 focused tests passed including the DSA and MT suites (local paths to
the candidate and available Clang 19), event filters, vector pressure,
new nested sums, foundation and language parity. The new test covers
54 round and length combinations and competing bounds/overflow exits in optimized,
-g and -O0 modes. Fuzz passed 52 differential, 16 traps, 163 parser,
24 double compiles and six ARM text pairs. Four peers each checked 1806
radix cases plus short, negative and wrapping traps, 19531 CSV cases
including malformed input, 90 matrix shapes, five invalid dimensions and
three traps. Linux x64 execution only. Four-target repeat compiles for
sort, CSV, linalg and the independent sum were deterministic. All four
sources matched R9 in -g and -O0. Optimized CSV and linalg matched on
all four targets.

Stage 2 and 3 object SHA-256
7f7fb3b452116054dc737ca5f5b7a918c7c7b761adc2f4f07d6bdd6383bf0931.
Compiler text plus rodata 367225 → 367484 B. Foundation 391232 B and
package 391440 B under 393216 B. The executable segment has 635 B to
the next page. Recheck integrated size and regalloc_class on R10.

## Replay

Use this evidence checkout with the trusted R9 and codex/r5-cpu commits
available locally. Select an available logical CPU if 2 is unavailable.

```sh
set -eu
d=$(mktemp -d)
git worktree add --detach "$d/ref" efa0cad18184b7f8f891e2ee9ebaf85c07c49106
git worktree add --detach "$d/r9" bc967165af42896b299926c8bb619f938a198587
for side in base final; do
  mkdir "$d/$side"
  (if test "$side" = base; then cd "$d/r9"; fi
   node -e 'const e={PATH:"/usr/bin:/bin",LC_ALL:"C"}; require("./tools/ci/package-stage6-release").bootstrapHostRc6(process.argv[1],e,e)' "$d/$side")
  cmp "$d/$side/rc6_2.o" "$d/$side/rc6_3.o"
  test "$(stat -c%s "$d/$side/rc6_3")" -lt 393216
  "$d/$side/rc6_3" stdlib/stage6/sort.runelle --lib -o "$d/$side/sort.o"
  objdump -d -Mintel --no-show-raw-insn "$d/$side/sort.o" > "$d/$side/sort.asm"
done
node --test --test-concurrency=1 tests/stage6-loop-pressure.test.js tests/stage6-word-pressure.test.js tests/stage6-event-filter.test.js tests/stage6b-full-foundation.test.js tests/stage6c-lang-parity.test.js
node tools/verify/stage6-fuzz.js --rc6 "$d/final/rc6_3" --rt6 "$d/final/rt6.o" --json
for n in 6 12; do
  taskset -c 2 python3 -B tools/bench/r9rad/paired.py "$d/ref/tools/bench/r5cpu" "$d/base/rc6_3" "$d/final/rc6_3" "$d/$n.json" --trials "$n"
done
```
