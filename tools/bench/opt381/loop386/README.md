# Checked event counting and paired audio loads

The parent directory's benchmark, inputs, runtime and controls are unchanged
from baseline 2bb0ca1e45019bf94e7a76019a88e9fd7f379de9. Only the compiler
differs in candidate 4d2de7189427717fa54d12d8aefc2008d90db788. Both were linked
with the same Stage-6 runtime. A clean three-stage bootstrap reproduced
the baseline compiler and runtime byte for byte. The baseline compiled
the candidate, which reproduced the same self-host object across three
further compilations. That object has SHA-256
`272cbb8c1b97b4b9025284bbd1b025e95cd229dbac36718dfe4e1fde9547b633`.
Relinking this object also reproduced the measured compiler byte for byte.

## Results

Linux x86-64, Xeon Platinum 8573C, logical CPU 2, GCC 14.2.0 -O3,
rustc 1.85.0 opt-level 3. Six paired pilot rounds followed by 12
independently seeded confirmation rounds. Each binary checked every
output against the common oracle before and after the timed sweeps.
Across both runs that covers 470,016 output comparisons, including
repetitions, and 48 separate trap probes. The raw JSON files retain
all samples, flags, input hashes, object hashes and static symbol counts.

Confirmation medians in ns per input element. Wins count candidate times
below baseline for the same seed. Change is the median paired time ratio
minus one. The last column shows the pilot for context.

| Workload | Baseline | Candidate | GCC | Rust | Wins | Change | Pilot wins |
|---|---:|---:|---:|---:|---:|---:|---:|
| Event records | 1.7249 | 0.9294 | 0.4002 | 0.3765 | 12/12 | −44.28% | 6/6 |
| Audio RMS | 0.8331 | 0.5710 | 0.3831 | 0.3622 | 12/12 | −32.55% | 6/6 |
| Squared error | 1.0176 | 1.0507 | 0.6977 | 0.6819 | 5/12 | +3.69% | 2/6 |

Both peers won all 36 confirmation comparisons with the candidate. In the
pilot the candidate beat GCC once on audio and never beat Rust. Squared error
lost seven confirmation pairs despite identical linked code for that symbol.
Pooled no-work process startup medians were 1.557 ms baseline and 1.601 ms
candidate. These runs do not establish a startup or compilation gain.
The driver uses synthetic data. Only the audio workload is a full existing
standard-library function. No application timings were collected.

## What changed in the machine code

Static counts below come from GNU objdump on the linked x86-64 executables.
They describe the repeated path, excluding setup, loop exit and tails.
No hardware cycle or branch-miss attribution is implied.

* Event selection replaced a conditional jump over the increment with
  `sete`, zero extension and unsigned addition. The loop went from 14 or 15
  instructions to 16 per byte, with two jumps instead of three. The whole
  symbol shrank from 187 to 186 bytes. Both versions still reload the base
  pointer and spill and reload the masked byte. Rust uses an unrolled
  branchless loop of 27 instructions for four bytes. GCC uses 61 instructions
  per 16 bytes with packed masks and comparisons.
* Audio RMS retained both bounds checks and replaced two scalar loads,
  address computations and packing with one scaled-address `movupd`.
  The pair loop went from 31 to 18 instructions. The symbol shrank from 437
  to 394 bytes. GCC uses seven instructions per pair and Rust uses 16 per
  eight samples in the main unrolled loop. Both check capacity before the loop.
* The 192-byte squared-error symbol and its linked disassembly match exactly.

## Replay

Run in a trusted checkout with both revisions available, on Linux x86-64 with
Node, Python, GCC, GNU binutils and rustc available. Choose an allowed CPU.
The release bootstrap helper may use different compiler link flags. Compare
the generated workload objects to the JSON hashes. The first is the pair of
integer kernels, the second is the full audio module.

```sh
set -eu
work=$(mktemp -d)
base=2bb0ca1e45019bf94e7a76019a88e9fd7f379de9
new=4d2de7189427717fa54d12d8aefc2008d90db788
for rev in "$base" "$new"
do
  mkdir "$work/$rev" "$work/$rev/build"
  git archive "$rev" | tar -x -C "$work/$rev"
  (cd "$work/$rev" && node -e '
    const env = {PATH:"/usr/bin:/bin",LC_ALL:"C"};
    const {bootstrapHostRc6} = require("./tools/ci/package-stage6-release");
    bootstrapHostRc6(process.cwd()+"/build",env,env);')
done
sha256sum "$work/$new/build/rc6_3.o"
cd "$work/$base"
for trials in 6 12
do
  taskset -c 2 python3 tools/bench/opt381/run.py "$work/$base/build/rc6_3" \
    "$work/$new/build/rc6_3" --trials "$trials" > "$work/rounds-$trials.json"
done
```

## Separate sensitivity diagnostic

The primary input distribution is unchanged. An additional six paired
rounds used the same CPU and toolchain, matching **all** kernel object
hashes from confirm.json before sampling. The supplemental driver requests
bit 0 and forbids no bits. It clears, sets or leaves that bit random on
otherwise pseudorandom bytes. All three cases retain the independent oracle,
warmup and validations. No stress trial is pooled with the primary comparison.

| Match rate | Baseline | Candidate | GCC | Rust | Wins | Paired time change |
|---|---:|---:|---:|---:|---:|---:|
| None | 0.977 | 0.902 | 0.344 | 0.409 | 4/6 | −6.26% |
| All | 0.984 | 0.991 | 0.426 | 0.387 | 2/6 | +11.12% |
| About 50% | 6.540 | 1.220 | 0.424 | 0.389 | 6/6 | −81.96% |

The all-match case suggests a possible regression when the old branch is
predictable. Neither extreme establishes a reliable win. The random-bit
comparison is consistent with lower sensitivity to unpredictable branches.
Timing alone cannot quantify misprediction counts.

Replay from the evidence checkout with the same environment and compiler
paths as above. This diagnostic intentionally refuses a different kernel
object, including a change from a different GCC or Rust toolchain.

```sh
taskset -c 2 python3 -B tools/bench/opt381/loop386/selectivity.py \
  "$work/$base/build/rc6_3" "$work/$new/build/rc6_3" > "$work/selectivity.json"
```

A further 12 independently seeded rounds with the identical stress driver
and kernel objects confirmed an **all-match regression**. The candidate
lost 11 of 12 such pairs. The branchless code adds instructions even on the
previously predictable fall-through path. Use these cases alongside the
original distribution when deciding whether to enable this lowering.

| Match rate | Baseline | Candidate | GCC | Rust | Wins | Paired time change |
|---|---:|---:|---:|---:|---:|---:|
| None | 1.098 | 0.948 | 0.386 | 0.371 | 9/12 | −7.25% |
| All | 0.907 | 1.195 | 0.382 | 0.443 | 1/12 | +26.64% |
| About 50% | 6.849 | 1.165 | 0.399 | 0.522 | 12/12 | −82.78% |

Pass `12` as the last argument of the preceding command for the confirmation
recorded in selectivity-confirm.json. The default remains the six-round pilot.
