# Checked adjacent reads with repeated unsigned indices

Base b92b1cde8921d9492ecb47c4d5e1c13dd96b78eb (#417). Compiler and
regression test 91859e6415abd27a4175229013a92ae726b98d0a.
The unchanged benchmark and peer implementations live on the separate
benchmark commit efa0cad18184b7f8f891e2ee9ebaf85c07c49106.

## Why this change

On the frozen matrix objects, each two-lane iteration built two vectors
from four scalar reads. R5 measured 51 matmul and 27 matvec frame-memory
operands. Separately, the frozen guards.json experiment forcing checked
per-access fallback on even matmul slowed GCC by 1.93× and Rust by 1.69×
(median paired ratios). Those peers still took about 0.53–0.54 ns/term.
The guard experiment measures peer loop versioning, including code layout.
It does not isolate the cost of an individual Runelle check.

This patch leaves every guard intact and changes read selection alone.
Consecutive unsigned adds of the same operands can supply the same index
when separated only by the first check and load. The initial row sum can
wrap. The first successful unsigned comparison proves index + 1 cannot
wrap. The second comparison still traps if the high lane falls outside the
same capacity. The matcher checks immutable capacity and its source
length / 8, the exact pointer/length pair from the same tether, and a
bounded lookback allowing nested acquisition helpers before division.
Ordinary calls, indirect calls and service calls block the proof. The
recomputed index must die at its sole consumer and both lane temporaries
must end at the pack. No labels, stores or other effects may intervene.
A single unaligned MOVUPD reads exactly those bytes only after both
checks. No changed store, alias assumption, floating-point contraction,
loop scheduling, or row extent arithmetic. Other targets use their own
emitters. Debug and -O0 keep the old recognition window.

Static counts from objdump -d -Mintel --no-show-raw-insn on linalg.o
(inclusive offsets, loop test through back edge). Frame counts include
operands containing [rbp-]. These are static counts, not hardware samples.

| Kernel | R5 → candidate offsets | Instructions | Frame operands | Bounds branches | Function bytes |
|---|---|---:|---:|---:|---:|
| Matmul | 91d..b55 → 87e..9f8 | 108 → 72 | 51 → 31 | 6 → 6 | 1641 → 1451 |
| Matvec | 3f6..532 → 3f6..493 | 65 → 33 | 27 → 11 | 4 → 4 | 998 → 839 |

Each now uses two packed reads. Removing address temporaries reduces
spills too. The timing below measures both together. A future independent
optimization should address remaining scalar output stores only with proof
that the second store cannot trap after the first succeeds.

## Paired results

Linux x64 Xeon Platinum 8573C CPU 2, GCC 14.2 -O3 -ffp-contract=off,
Rust 1.85 opt-level 3. No fast math or LTO. Reused the frozen input seeds,
output checks and controls. Six pilot rounds (24/24 matrix wins), then 12
confirmation rounds per case. Each compiler occupied each position three
times in confirmation. Medians in ns per scalar product term, key or byte.
Percentages are medians of within-round candidate/R5 ratios minus one.

| Case | R5 | Patch | GCC | Rust | Paired change | Wins vs R5 |
|---|---:|---:|---:|---:|---:|---:|
| Matmul even | 2.809 | 1.778 | 0.257 | 0.305 | −36.9% | 12/12 |
| Matmul odd | 2.730 | 1.796 | 0.253 | 0.311 | −34.3% | 11/12 |
| Matvec even | 1.631 | 0.918 | 0.363 | 0.379 | −42.4% | 12/12 |
| Matvec odd | 1.593 | 0.889 | 0.355 | 0.343 | −45.0% | 12/12 |
| Wide radix | 53.179 | 52.030 | 24.728 | 22.301 | −3.4% | 9/12 |
| Narrow radix | 33.757 | 35.305 | 19.305 | 21.475 | +5.0% | 3/12 |
| Plain CSV | 3.115 | 3.174 | 1.145 | 1.141 | +2.1% | 5/12 |
| Quoted CSV | 2.611 | 2.593 | 1.207 | 1.298 | −1.0% | 7/12 |

Both peers won every matrix comparison. Radix and CSV produced identical
R5 and patch objects, so their measured changes indicate noise. Setup,
warmup, validation, startup and compilation are excluded from compute.
Pooled no-work startup medians were 2.168/1.891/1.659/1.393 ms in table
order. Matrix module compile/link medians in ms were 19.86/19.64,
19.88/18.80, 104.09/18.26 and 94.34/19.13. Build order was not balanced,
and Runelle compiles more functions. No startup/build claim.

## Replay

Use locally trusted checkouts of the candidate and frozen benchmark.
From the candidate root with Rust, GCC, GNU binutils, Node and Python 3
available, run the following. Choose a permitted logical CPU if needed.

~~~sh
set -eu
p=tools/bench/r5pair
d=$(mktemp -d)
git worktree add --detach "$d/reference" efa0cad18184b7f8f891e2ee9ebaf85c07c49106
bench="$d/reference/tools/bench/r5cpu"
for side in base new; do
  mkdir "$d/$side"
  (if test "$side" = base; then cd "$d/reference"; fi
   node -e 'const e={PATH:"/usr/bin:/bin",LC_ALL:"C"}; require("./tools/ci/package-stage6-release").bootstrapHostRc6(process.argv[1],e,e)' "$d/$side")
  cmp "$d/$side/rc6_2.o" "$d/$side/rc6_3.o"
  "$d/$side/rc6_3" stdlib/stage6/linalg.runelle --lib -o "$d/$side/la.o"
  gcc -DR6_NO_MAIN -O2 -std=c11 -c bootstrap/linux/x64/stage6/runtime-stage6-vheap.c -o "$d/runtime.o"
  gcc -std=c11 -O3 -ffp-contract=off -Wall -Wextra -Werror -no-pie -Wl,-z,noexecstack "$p/alias.c" "$d/runtime.o" "$d/$side/la.o" -lm -o "$d/alias"
  "$d/alias"
done
node --test --test-concurrency=1 tests/stage6-{row-pairs,pair-loads}.test.js tests/stage6{b-full-foundation,c-lang-parity}.test.js
node tools/verify/stage6-fuzz.js --rc6 "$d/new/rc6_3" --rt6 "$d/new/rt6.o" --json
for n in 6 12; do
  taskset -c 2 python3 -B "$p/paired.py" "$bench" "$d/base/rc6_3" "$d/new/rc6_3" "$d/$n.json" --trials "$n"
done
~~~

Each peer passed 90 small matrix shapes, five invalid dimensions and three
exit-2 probes including 2^32 cubed wrapped extents. Bitwise checks cover
every timed output. Separate alias.c checks 90 cases against scalar source
order including shared input/output handles. Regression tests include
wrapped indices, raw NaNs, signed zero, crossed capacity, store effects and
division vs bounds first fault. Three additional native suites for linalg,
media and ML used temporary copies pointing their shared compiler/runtime
paths at this candidate. Stage-6d initially lacked clang on its fixed PATH,
then passed with a temporary PATH to existing Clang 19 and RUNELLE_RC6.
51 other tests plus 7 Stage-6d passed. Fuzz passed 52 differential,
16 trap, 163 parser, 24 double compiles and six ARM text comparisons.
Both linalg and the old pair fixture matched R5 under -g, -O0, win64-coff,
arm64-elf and arm64-macho. Native execution was Linux x64 only.

Stage 2 and 3 object SHA-256
413b350ed322e4e54a681fff0cba500dd53c26ce647f4c34bb0c27caa01319ea.
Compiler text plus rodata increased 1270 B. Foundation 391232 B and
package 391440 B pass the 393216 B cap. The latter executable segment
has only 227 bytes to the next page. Check the combined build separately.
Dry merge-tree against #421 e7d8ab832a74e6df54453e73538d93470c34c959
shows two conflicting hunks in has_double_tether and emit_double_pair.
Preserve the candidate's shifted indices and consumed count, replace
vr_mutable with R6's identical vr_read_mut, and omit the duplicate helper.
No R6 checkout was edited or qualified.
