# Stage-6 checked loop comparisons

Use Linux x86-64, Python 3.9+, GCC, binutils and rustc. Pass trusted, locally
bootstrapped Stage-6 compilers built from the revisions being compared. See
`tests/stage6b-full-foundation.test.js` for the three-stage bootstrap and
fixed-point check. From the repository root run

```sh
taskset -c 2 python3 tools/bench/opt381/run.py "$BASE_RC6" "$NEW_RC6" --trials 6 > pilot.json
# Only confirm after a meaningful pilot. This uses fresh seeds.
taskset -c 2 python3 tools/bench/opt381/run.py "$BASE_RC6" "$NEW_RC6" --trials 12 > confirm.json
```

Choose a permitted logical CPU if 2 is unavailable. Omit the candidate for
a baseline diagnosis. Each harness invocation compiles the fixed inputs with
`--lib` and links each alternative separately with one C driver and the same
Stage-6 runtime built with `R6_NO_MAIN`. There is no LTO, native-CPU flag,
fast math or external benchmark dependency. Runelle compiles two modules,
including the whole audio library. C and Rust compile one file each with
only the three measured functions. The one-off compile, link and binary size
observations in the JSON do not establish toolchain performance parity.

## What is measured

* Squared error is a new byte-array loss reduction around a variable signed
  level. A small private checked product is called on each residual. C uses
  overflow builtins and Rust uses checked operations. Invalid capacity takes
  precedence over arithmetic. Arithmetic traps use exit 3.
* Event selection is a new byte-record scan with disjoint required and forbidden
  flags selected at runtime. Unsigned masks are constant within a call. The
  independent driver predicate checks one required bit and no forbidden bits.
* Audio is the existing `stdlib/stage6/audio_dsp.runelle` export
  `dsp_rms_f64`. All implementations use two accumulators plus an odd tail.
  The oracle sums squared integer numerators before scaling and taking the
  root. The dyadic sample domain keeps all squared sums exactly representable.
  The driver compares the final double's bits, with no tolerance.

All kernels tether and release the same kinds of initialized handles and
check capacity before access. Driver allocations are exclusive. Peers may
prove safety from the capacity check. The six negative probes check three
overlength errors (one competing with signed overflow), subtraction, product
and accumulation overflow. These native exports have no fuel parameter.

For each seeded round the harness shuffles workload and executable order,
passing the same seed to every implementation. Each fresh process prepares
128 records, lengths 0–9 and 2048–8192, including underfilled buffers. A
warm sweep checks every result before timing 16 sweeps over those buffers.
Timed work includes tethering, all calls and output stores. Every result is
verified again after timing. No process returns success with live handles
or bytes. Pairs additionally compare counts and checksums. The driver and
kernel reside in separate translation units to prevent elision across calls.

`compute_ns` is monotonic elapsed time. Divide by `units` for ns per byte
or audio sample. `startup_ns` is a separate no-work spawn through exit.
`wall_ns` covers the entire workload process, including allocation, warmup,
checks and cleanup. Raw rows preserve run order. Static counts cover full
linked function symbols, including exit paths, and are not hardware counters.

## Frozen diagnostic

Baseline e98869b1a2b1d29daa6fb685ebefdeb685814f08 and candidate
56a8326d19fdcf13bdb68d62314a0a2d08c80a03. Candidate compiler re-linked
identically and compiled its source to the same object as stages 2 and 3
(SHA-256 c6e5c326486b331044acbe60f0dcd028ea2d8c7796037be1cc7d1b16398d785b).
Xeon Platinum 8573C, logical CPU 2, GCC 14.2.0 -O3, rustc 1.85.0 opt-level 3.
See pilot.json and confirm.json for inputs, hashes, timing ranges and flags.

Confirmation medians in ns per element, with paired wins and median of
candidate/base ratios. Ratio below 1 means less elapsed time.

| Workload | Base | Candidate | GCC | Rust | Wins vs base | Ratio |
|---|---:|---:|---:|---:|---:|---:|
| Squared error | 2.442 | 1.001 | 0.651 | 0.700 | 12/12 | 0.406 |
| Event selection | 1.914 | 1.781 | 0.382 | 0.367 | 10/12 | 0.936 |
| Audio RMS | 0.829 | 0.807 | 0.348 | 0.363 | 5/12 | 1.040 |

Squared error won 6/6 pilot pairs. Its linked symbol shrank from 222 to
192 bytes and the loop call became an inline checked multiply. Event selection
won only 4/6 pilot pairs. The mask moved above the loop and the symbol shrank
from 218 to 187 bytes. Both byte loops lost a redundant per-byte guard.
These observations cover the combined changes. They do not isolate each pass.
Audio objects were byte-identical, so the mixed timing result supplies a
noise check. Both peers won all 36 confirmation comparisons against the new
compiler. Pooling the 36 no-work startup samples per compiler gives medians
2.253 ms baseline and 2.236 ms candidate. No startup improvement is inferred.

### Replay the recorded source revisions

The timing builds used the runtime at e98869b for **all** implementations,
before the separate runtime dispatch change. The final combined compiler
emitted identical kernel and audio objects. Its runtime conversion timings
are a separate experiment in `tests/stage6-runtime/`. For the recorded input
files use the following in a full trusted git checkout with Node available.
The release helper below only bootstraps the compiler in scratch space. Its
link options can change executable hashes. Compare the self-host object and
workload object digests for codegen reproducibility.

```sh
set -eu
work=$(mktemp -d)
for ref in e98869b1a2b1d29daa6fb685ebefdeb685814f08 56a8326d19fdcf13bdb68d62314a0a2d08c80a03
do
  mkdir "$work/$ref" "$work/$ref/build"
  git archive "$ref" | tar -x -C "$work/$ref"
  (cd "$work/$ref" && node -e '
    const env = {PATH:"/usr/bin:/bin",LC_ALL:"C"};
    const {bootstrapHostRc6} = require("./tools/ci/package-stage6-release");
    bootstrapHostRc6(process.cwd()+"/build",env,env);')
done
base="$work/e98869b1a2b1d29daa6fb685ebefdeb685814f08"
new="$work/56a8326d19fdcf13bdb68d62314a0a2d08c80a03"
cp -R tools/bench/opt381 "$new/tools/bench/"
sha256sum "$new/build/rc6_3.o"
taskset -c 2 python3 "$new/tools/bench/opt381/run.py" "$base/build/rc6_3" "$new/build/rc6_3" --trials 6 > "$work/pilot.json"
```
