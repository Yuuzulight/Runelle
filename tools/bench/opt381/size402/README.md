# Linux x64 compiler size on the standalone integration snapshot

Base 8507d341c1ac73fac46745d008864f4598452a54 (#402).
Candidate compiler and host link rules 54c47633466b9ac8c51e799adec6493c42ae7e3d.
The compiler executable must be **strictly below 393216 bytes**.

| Artifact in bytes | Base | Candidate |
|---|---:|---:|
| Self-host object text and read-only data | 412031 | 356720 |
| Complete relocatable object | 420720 | 365456 |
| GCC -O2 runtime, ordinary non-PIE link | 482288 | 424944 |
| Sectioned runtime, GC non-PIE link preserving services | 436360 | 383112 |

The original link still fails the gate. The native compiler build uses
function and data sections for the runtime and linker section collection
when linking the compiler. All service entry points remain explicit roots.
The complete runtime source still ships, and the build does not apply
linker GC to user programs. The packaged Linux PIE was 383320 bytes.
Both explicit package builds reproduced the same manifest and binary.
The packaged compiler reproduced self-host object SHA-256
`bd529b7788e7570bf9eccc83721eb272910c90c918d0ad11d0b208f6afce0ef1`.

## Why the smaller encoding is valid

* Dead immutable call results with a definition-only interval require no
  register copy. Calls, argument evaluation and failure checks remain.
* Local branch measurement uses full-length jumps. Forward offsets cannot
  grow. A backward jump also recovers its own 3 or 4 bytes, hence the
  conservative -131 and -132 limits. Re-emission checks the final signed
  byte range. A JMP to the very next instruction can disappear. There is
  no variable alignment padding within a function.
* Replay restores the allocator map, label state, text position and all
  fixup counts. Interned constants and symbols remain available. The
  second emission produces the actual call, RIP, LEA and trap offsets.
  Floating unordered parity skips retain their six-byte JE. Division's
  literal skips still cross full-size JE instructions.
* For consecutive pairs of signed overflow checks, the first JO goes to
  the original nonreturning trap. An in-range second JO can target the
  first JO because the taken branch leaves OF set. This adds at most one
  taken jump on failure. Pair numbering is fixed across passes even on a
  miss. No branch grows. Debug, -O0 and foreign emitters bypass relaxation.

The same-source object audit gives 10036 direct calls, 305 ordered
external relocations, 7029 short conditional branches, 4032 short JMPs,
3309 near conditional branches and 650 near JMPs. All 1951 paired JO
targets were earlier near JOs. The script checks direct branch landing
points and external call locations. It does not prove semantic equivalence
of arbitrary control flow. See tests/stage6-short-branches.test.js for
executable boundary, trap, NaN, effect and relocation checks.

## CPU cost

Xeon Platinum 8573C, Linux x86-64, logical CPU 2, GCC 14.2.0 -O3,
rustc 1.85.0 opt-level 3. Both trusted compiler binaries used the
same GC link, the same #402 runtime source and the same service roots.
The four timed programs link the full runtime without GC. The unchanged
parent driver checks matching dynamic outputs, error cases and checksums.
See [pilot](run6.json) and [confirmation](run12.json) for all rounds, seeds,
flags, hashes, startup, warmup, build and execution timings.

Confirmation medians in ns/element. Change is median of paired ratios
minus one. The ratio of separate medians may differ, particularly for
events. Wins count faster candidate measurements than #402 for the
same seed. Six pilot pairs and twelve confirmation pairs.

| Workload | #402 | Compact | GCC | Rust | Wins | Change | Pilot change |
|---|---:|---:|---:|---:|---:|---:|---:|
| Event records | 0.8184 | 0.8056 | 0.3736 | 0.4141 | 5/12 | +7.21% | +2.90% |
| Audio RMS | 0.5231 | 0.5530 | 0.3756 | 0.3721 | 2/12 | +6.71% | +10.43% |
| Squared error | 0.9847 | 1.0331 | 0.6810 | 0.6521 | 4/12 | +0.85% | −6.61% |

The event, RMS and squared-error symbols shrank from 178/394/192 to
164/369/174 bytes. The evidence supports a size reduction only. RMS
slowed in both runs. The other timings are noisy. Both peers led on
all three confirmation medians. Candidate startup medians for events,
RMS and squared error were 1.37, 1.58 and 1.38 ms.

A separate [six-pair compilation diagnostic](compiles.json) used identical
candidate compiler source for both inputs and checked each build's output
against its first digest. Process wall time including startup and object
output, excluding link, rose from 464.18 to 511.54 ms (paired +12.43%).
Replay performs extra emission work. Timing does not establish the cause
of the individual workload differences.

## Local replay

Run from the candidate repository root in Linux x64 with GCC, Rust,
binutils, Node and Python installed. Use a trusted natively bootstrapped
#402 compiler as BASE, or use the helper below. Existing tests have no
relaxed thresholds. Choose an allowed CPU if CPU 2 is unavailable.

```sh
set -eu
d=$(mktemp -d)
f=bootstrap/linux/x64/stage6/runellec6-selfhost.runelle
p=tools/bench/opt381/size402
git show 8507d341c1ac73fac46745d008864f4598452a54:"$f" > "$d/base.runelle"
node -e 'const env={PATH:"/usr/bin:/bin", LC_ALL:"C"};require("./tools/ci/package-stage6-release").bootstrapHostRc6(process.argv[1],env,env)' "$d"
# Recreate the baseline with two generations, then measure both inputs
# under matching link flags. Only the locally built compiler is executed.
gcc -std=c11 -O2 -ffunction-sections -fdata-sections -c "${f%/*}/runtime-stage6-vheap.c" -o "$d/runtime.o"
build() {
  "$1" "$2" -o "$d/$3.o"
  gcc -no-pie "$d/$3.o" "$d/runtime.o" -Wl,--gc-sections,-u,r6_svc_push,-u,r6_svc_get,-u,r6_svc_pop -o "$d/$3"
}
build "$d/rc6_3" "$d/base.runelle" seed
build "$d/seed" "$d/base.runelle" base
build "$d/base" "$d/base.runelle" repeat
cmp "$d/base.o" "$d/repeat.o"
build "$d/base" "$f" one
build "$d/one" "$f" two
build "$d/two" "$f" three
cmp "$d/two.o" "$d/three.o"
size "$d/base.o" "$d/two.o"
stat -c '%n %s' "$d/base" "$d/two"
python3 "$p/audit.py" "$d/one.o" "$d/two.o"
taskset -c 2 python3 "$p/compile.py" "$d/base" "$d/two"
for n in 6 12
do
  taskset -c 2 python3 tools/bench/opt381/run.py "$d/base" "$d/two" --trials "$n"
done
node --test tests/stage6-short-branches.test.js tests/stage6b-full-foundation.test.js
node tools/ci/stage6-cross-verify.js --target linux-x64 --json
```
