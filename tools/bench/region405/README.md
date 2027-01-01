# Stage-6 region scratch diagnostic

This Linux x86-64 harness extracts the **unchanged** region_scratch_loop
Runelle program and original C source from ../stage6-bench.mjs. Source
digests guard both extractions. Runelle compiles through the normal executable
path. All tested implementations fill and sum 32 signed 64-bit words for
each successive seed from 0 through n−1. The original quick and full counts
are 80,000 and 1,000,000. A separately labeled sensitivity case varies only
the command-line count between 50,000 and 150,000. Buffer length and seed
progression remain fixed by the original workload.

* The principal controls are GCC_region and Rust_region. They call the same
  region enter, allocate and exit operations as the lowered Runelle program.
  The outer mark, eight-byte slab pin and release are timed in every checked
  implementation. No forced noinline, volatile access or disabled optimization
  is used in these peers. Both implement checked signed sums with exit 3 on
  overflow. All 32 slots are initialized before the first read. Loop bounds
  guarantee indices below 32 and prevent counter overflow.
* GCC_stack and Rust_stack let the optimizer choose the representation of
  the fixed 256-byte temporary. They keep the outer slab protocol but omit
  per-step region operations. This is a separate storage-policy comparison.
* The unchanged malloc control retains the original C noinline directive,
  volatile allocation size, malloc/free and unchecked arithmetic. Its fixed
  inputs fit signed 64-bit arithmetic. It has no Runelle runtime, telemetry or
  outer slab. It is a historical comparison only.

The stage timer covers a full loop, including outer region setup and teardown
where applicable. It excludes argument parsing, output and process startup.
The CSV separately records external elapsed time and a paired zero-iteration
process measurement including argument handling, fixed setup and output.
The latter is a startup proxy, never subtracted from the computation.
All measured loops run in fresh processes. Each trial shuffles the three
cases and then all seven implementations in each case. Trial counts 6 and
12 use distinct deterministic schedules. The same n is used across all
implementations within each pair.

The oracle independently sums one period with Python integers and uses the
seed mask to validate every result. Only this untimed oracle exploits the
period. Additional checks cover counts bracketing 32 and 1024, and a decimal
argument overflowing i64 on every checked path. Each checked executable
enforces zero new virtual-heap allocations within the measured loop.
A linker wrapper around the entry verifies exactly one allocation for argv
and zero live handles and bytes on successful return. Virtual-heap counts
exclude backing memory for the separate region allocator.

From the repository root, use two trusted locally bootstrapped compilers,
GCC, GNU binutils, rustc and Python 3. The output directories must be new.
Choose an available logical processor.

```sh
work=$(mktemp -d)
taskset -c 3 python3 tools/bench/region405/run.py "$BASE" "$NEW" "$work/pilot"
# Confirm only if the pilot warrants it.
taskset -c 3 python3 tools/bench/region405/run.py "$BASE" "$NEW" "$work/confirm" --trials 12
```

Pass --build-only to compile and link without launching benchmark binaries.
One-off compile/link observations and symbol sizes cover different translation
units. They cannot establish compiler or binary size superiority across languages.

## Frozen measurements

Base 98e1d2053d3f0b4e02bdfd06f821a3efb018feea and candidate
0aef4919575c25f3e3d8cff1bdfaf5a3847a70d2. Linux 6.18.64 x86-64 Xeon
Platinum 8573C, CPU 3, GCC 14.2.0 -O3 and rustc 1.85.0 opt-level 3.
The original C source also uses -O3 in this comparison. Pilot and
confirmation are separate. A session reconnect occurred between the two,
before the confirmation process launched. CPU model, kernel, affinity,
compiler, source and object digests match across runs. Each paired
comparison uses one uninterrupted run.

The pilot won 6/6 pairs in all three count profiles. Confirmation medians
below are elapsed ns per step. The last column reports the median of
candidate/base paired ratios minus one and candidate wins.

| Count | Base | Candidate | GCC region | Rust region | GCC stack | Rust stack | Original malloc | Paired change |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 80,000 | 63.492 | 54.066 | 26.046 | 14.980 | 24.058 | 5.304 | 20.189 | −17.21% (11/12) |
| 1,000,000 | 64.716 | 53.847 | 26.410 | 15.282 | 22.125 | 5.497 | 20.928 | −16.42% (12/12) |
| Varying | 64.811 | 54.600 | 25.546 | 15.057 | 22.840 | 5.287 | 22.195 | −14.48% (11/12) |

All five controls beat the candidate in all 36 confirmation comparisons
each. Full-loop candidate observations ranged from 51.717 to 55.324 ns
per step. Median full-process wall times were 65.903 ms base and 55.465 ms
candidate. Pooled zero-count medians were 2.305 and 2.040 ms respectively.
No startup effect is inferred. The candidate's scratch_step symbol shrank
from 260 to 219 bytes. Inspection shows scaled qword loads and stores with
both bounds checks and the signed addition trap still present.

Raw data and build identities are in pilot/ and confirm/. Both runs together
checked 378 timed results, 378 zero-count runs, 126 additional boundary
results and 12 overflow probes. The fixed scratch size and sequential seed
sequence limit inference to this workload.

## Compiler scope and five-workload check

The optimized x86-64 Linux path requires an adjacent matching bounds
record, optional store-value record, and 64-bit integer access at scale 8.
All address and data registers must already be assigned. The compare can
use its existing immediate form. It still branches on unsigned index ≥
length to the same trap. The effective address is the same 64-bit sum
modulo 2^64 as the previous shift and add. No code is moved across the
guard, and MEM_VAL has no machine instruction or intervening definition
before STORE. Constant, spilled, differently typed, debug, -O0 and
non-Linux accesses retain their prior paths. The test exercises R12 as
index and R13 as base, aliasing, post-state, unaligned length and fault
ordering. No loop invariance, non-aliasing or input distribution assumption
is needed.

The unchanged scratch_step falls from 70 to 57 static instructions.
Both loops retain their independent bounds checks. The fill loop still
executes two integer multiplies per word. GCC's matched region control
uses induction increments of 7 and 13 and an indexed pointer walk. Rust
unrolls the reduction with 32 signed overflow branches. Both optimize
across the step within the outer loop. Their emitted code differs from
the Runelle loop without changing its value contract for these inputs.

The separate [baseline](suite/base.json) and [candidate](suite/new.json)
suite reports use the existing CLI on CPU 2 with six full samples and
one warmup. These runs were sequential, so use the paired diagnostic
above to assess the change. The suite uses the original GCC -O2 malloc
control. Its ratio is distinct from the checked region comparisons.

| Workload | Base ms | New ms | GCC ms in new run | Runelle object |
|---|---:|---:|---:|---|
| SIMD f32 dot | 51.077 | 48.039 | 48.876 | identical |
| SIMD f64 AXPY | 46.930 | 47.048 | 47.319 | identical |
| Vec3 transform | 94.978 | 95.551 | 88.092 | identical |
| Region scratch | 67.790 | 53.222 | 26.358 | changed |
| Tether byte scan | 48.497 | 48.905 | 48.426 | identical |

See [object digests](suite/objects.json). Unchanged objects make those
timing differences unsuitable as evidence of gains or regressions.
The same scratch source also reproduced baseline objects for -g, -O0,
Win64 COFF, ARM64 ELF and ARM64 Mach-O. These are emission checks only.

From each checkout, use a new directory for the normal local bootstrap
and keep both compilers for comparison. No release packaging is needed.

```sh
d=$(mktemp -d)
node -e 'const env={PATH:"/usr/bin:/bin",LC_ALL:"C"}; require("./tools/ci/package-stage6-release").bootstrapHostRc6(process.argv[1],env,env)' "$d"
cmp "$d/rc6_2.o" "$d/rc6_3.o"
taskset -c 2 node tools/bench/stage6-bench.mjs --rc6 "$d/rc6_3" --rt6-obj "$d/rt6.o" --trials 6 --json "$d/suite.json"
```

The measurement used the same object for both CLI runtime links and a
non-PIE relink of the candidate compiler. Its emitted kernel object matches
the candidate bootstrap used for the paired comparison. The candidate
self-host object SHA-256 is
`d7ff3cc9fd835f22470e4b089aa9656e674b6754f067f8c2a3fc18bec2785793`.
The strict foundation link measured 391232 bytes and the package helper's
bootstrap measured 391440 bytes. These leave limited space for integration.
