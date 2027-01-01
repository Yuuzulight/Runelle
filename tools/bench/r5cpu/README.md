# R5 checked CPU comparison

Frozen Runelle b92b1cde8921d9492ecb47c4d5e1c13dd96b78eb, Linux x86-64
Xeon Platinum 8573C logical CPU 2, kernel 6.18.64, GCC 14.2.0 -O3
-ffp-contract=off, Rust 1.85.0 opt-level 3 panic abort. No LTO,
fast math, native-CPU flags or library BLAS. The Runelle modules are
unchanged. This is a diagnostic with synthetic inputs, no acceptance gate.

## Compute

Medians of 12 paired rounds in ns per scalar product term, sorted key,
input byte or RMS sample. The last two columns are medians of paired
Runelle/peer time ratios. All launches use the same runtime and a common
driver per family. Pilot and confirmation use distinct seeds. Every
order of the three implementations occurs twice per new case in
confirmation. Pilot had one of each. Inputs vary between rounds. Each
driver verifies results independently and the runner requires identical
input/output digests and work counts. JSON records include individual
measurements, min/max, tool and source identities and static profiles.

| Case | Runelle | GCC | Rust | vs GCC | vs Rust |
|---|---:|---:|---:|---:|---:|
| Matvec 1024 × 1023 | 1.696 | 0.347 | 0.359 | 4.86 | 4.54 |
| Matvec 1024 × 1024 | 1.677 | 0.361 | 0.378 | 4.52 | 4.30 |
| Matmul 128 × 128 by 128 × 127 | 2.843 | 0.253 | 0.315 | 10.85 | 8.99 |
| Matmul 128 × 128 by 128 × 128 | 2.821 | 0.262 | 0.299 | 10.80 | 9.26 |
| Radix 64-bit | 52.652 | 25.495 | 23.602 | 2.06 | 2.24 |
| Radix 24-bit | 34.193 | 18.660 | 21.934 | 1.81 | 1.60 |
| Plain CSV | 3.214 | 1.133 | 1.191 | 2.87 | 2.74 |
| Quoted CSV | 2.636 | 1.256 | 1.347 | 2.11 | 1.92 |

Runelle was faster than GCC once in 96 (narrow radix) and Rust zero
times. Separate existing opt381 randomized 12-round comparison on the
same machine and compiler (loops.json) gave Runelle/GCC/Rust medians
0.877/0.635/0.624 for squared error, 0.670/0.353/0.354 for event counting
and 0.496/0.343/0.334 for RMS. Both peers won all 36. See that driver's
own methodology and inverse ratio convention. Do not average different units.

### Coverage and timing boundaries

* Matrix routines follow the source two-lane reduction and i-p-j update
  order, scalar tails and output initialization. SSE2, separate multiply
  and add, seeded finite doubles, distinct buffers. Compare every output
  bit against independent scalar i-j-p products or even/odd dot sums.
  Check 90 small shapes, five invalid dimensions and three exit-2 probes
  (short matrix, short vector, wrapped shape). A successful nonwrapping
  capacity product proves row * width + lane < extent for each in-range
  row and lane. For wrapped products, peers retain per-access guards.
  Check both lanes before each load. No claim of equivalence for aliasing,
  concurrent mutation, nonfinite inputs or observable state after process
  exit. Matvec has eight timed passes and matmul three, sharing input
  within a batch with a fresh prefaulted output per call.
* Radix sorts eight arrays of 28672–36864 keys per round. Same eight
  histograms, uniform-byte skip, stable scatter, checked signed count,
  scratch allocation/free and odd-pass copy. Eight or three scatters.
  Full qsort and sentinel checks outside timing. Check 1806 cases and
  negative, short, and wrapping size traps.
* CSV counts records in 32 documents of 192–312 rows, 16 timed passes.
  Includes escaped quotes, embedded commas and CRLF, variable endings.
  Independent state machine and generator expectations, read-only
  snapshot check, 19531 words of lengths 0–6 including malformed strings.
* Timed intervals include kernel-side tethers and scratch management.
  Driver setup, one warmup, full result validation and teardown are
  outside compute. Wall time includes them. No-work process startup
  medians were 1.463/1.445/1.491 ms. Warm OS caches, no cold boot claim.

### Build diagnostics

Three fresh compiler invocations per module and language per run, in
randomized order, requiring repeatable object hashes. Confirmation medians
in ms for compile/link, with the common driver and runtime built separately.

| Module | Runelle | GCC | Rust |
|---|---:|---:|---:|
| linalg | 20.77/19.07 | 105.63/18.17 | 103.24/20.32 |
| sort | 7.13/18.04 | 45.57/18.89 | 42.62/20.05 |
| csv | 6.39/19.17 | 33.93/19.33 | 25.53/19.65 |

These include compiler launch. Runelle compiles whole modules, peers
compile just the measured functions. Excludes bootstrapping and common
objects. This cannot establish general build-time superiority.

## Diagnosis

Static inspection of direct objects with GNU objdump -d -Mintel
--no-show-raw-insn. Counts are instructions in the indicated loop,
not hardware counters or measured cycle attribution.

* linalg.o 0x91d–0xb55 matmul has 108 instructions per pair, 51 frame
  memory operands and six bounds branches. GCC and Rust fast loops have
  9 and 10 instructions. Matvec 0x3f6–0x532 has 65 instructions, 27 frame
  operands and four bounds branches vs 7 and 9 instructions. All use
  MULPD and ADDPD. Peers load lane pairs directly.
* guards.py separately forces each peer's existing checked fallback
  on six identical confirmation datasets, retaining the primary fast
  control as a paired reference. It verifies original object hashes,
  reruns probes and checks results against confirm.json. In guards.json
  each summary is fast ns/term, forced ns/term, paired forced/fast ratio.
  Even matmul rose from 0.259 to 0.526 (GCC) and 0.320 to 0.541 (Rust).
  This measures peer specialization including layout effects. Bounds
  proof alone is unlikely to close the entire gap.
* First candidate for coordinated work is a bounded adjacent-f64 load
  lowering when both lanes refer to the same stable base, the second
  index is proven nonwrapping and both checks dominate the load.
  Preserve fallback for effects, mixed bases, joins or insufficient
  proof. Do not fuse stores across a possible second-lane trap. Then
  profile spills and consider row range proofs with a checked slow path.
* sort.o 0xb9f–0xc9c histogram has 48 instructions, 25 frame operands and
  two checks for an unchanged bucket around a checked increment. GCC
  has 15 instructions and Rust 14. Reuse checked addresses only with
  identical dominating base/index/cap identities and no intervening
  mutation, retaining the signed overflow trap. csv.o 0x346–0x358
  compares position and length twice and spills the byte at 0x364.

## Replay

Use only the trusted checkout and locally built compiler. Run from the
repository root on Linux x64 with Node, Python 3, GNU binutils, GCC and
Rust on PATH. Adjust CPU 2 to an available isolated logical CPU if needed.

~~~sh
set -eu
p=tools/bench/r5cpu
d=$(mktemp -d)
node -e 'const env={PATH:"/usr/bin:/bin",LC_ALL:"C"}; require("./tools/ci/package-stage6-release").bootstrapHostRc6(process.argv[1],env,env)' "$d"
cmp "$d/rc6_2.o" "$d/rc6_3.o"
sha256sum "$d/rc6_3.o" "$d/rc6_3"
taskset -c 2 python3 tools/bench/opt381/run.py "$d/rc6_3" --trials 12 > "$d/loops.json"
taskset -c 2 python3 -B "$p/compare.py" "$d/rc6_3" "$d/pilot.json"
taskset -c 2 python3 -B "$p/compare.py" "$d/rc6_3" "$d/confirm.json" --trials 12
# Uses the checked-in confirmation for exact object and input parity.
taskset -c 2 python3 -B "$p/guards.py" "$d/guards.json"
for m in linalg csv sort; do
  "$d/rc6_3" "stdlib/stage6/$m.runelle" --lib -o "$d/$m.o"
  objdump -d -Mintel --no-show-raw-insn "$d/$m.o" > "$d/$m.asm"
done
~~~

Pinned stage 2 and 3 object SHA-256
6c66d3e8b651f0f0c63c14561f98803902cb43a51c510c4642f9829a8ba8249a.
Package compiler 391440 bytes. The optional forced-guard diagnostic
requires an identical peer toolchain for the original object hash gate.
