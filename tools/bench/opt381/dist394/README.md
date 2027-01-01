# Sensitivity of checked event counting to size and selectivity

The same `count_events` export and matching C and Rust controls from the
parent benchmark run on independently generated flag buffers. Only the driver
and sample schedule differ. This is an isolated sensitivity diagnostic.

| CSV name | Source |
|---|---|
| branch | #386 at 2bb0ca1e45019bf94e7a76019a88e9fd7f379de9 |
| select | #394 at 7aadb25089e5a18f931c9fab1649955dc1314e6c |
| candidate | 91d4c530ac5613cffc48788f124d49e773c88c3c |
| GCC | GCC 14.2.0 with -O3 |
| Rust | rustc 1.85.0 with opt-level 3 |

All five builds use the #394 runtime, parent driver trap probes, compiler
flags, Runelle source and control implementations. Before timing, the
harness verifies exact kernel object identity against loop386/confirm.json
for both older compilers and the peers. The new compiler reproduced its
self-host object SHA-256
`0762131216c73e394f5ef05fe851d48558c1d36e80846bce53d0b9fda5826fa3`.
The count symbol shrank from 186 to 178 bytes versus #394. Both versions
have four jumps, and the candidate has two fewer instructions.

## Method

Each round uses a fresh runtime seed shared by every executable. The harness
randomizes the 27 combinations and shuffles all five builds within each.
One required flag is selected per buffer, with no forbidden flags. The driver
sets or clears that bit using a separate random draw per byte. It counts
the intended matches as an oracle before calling any kernel. Rate codes
0/1/10/50/90/99/100 are nominal percentages. Code 101 alternates runs of
32 identical decisions. Code 102 alternates every byte. Each patterned
buffer starts at a random phase. The raw CSV records the realized match
count and bytes, including all timed repetitions.

| Bucket | Bytes per record | Records | Timed sweeps |
|---|---:|---:|---:|
| short | 1–63 | 1,024 | 48 |
| medium | 128–512 | 256 | 32 |
| long | 2,048–8,192 | 128 | 8 |

Every process prepares one batch, validates one warm sweep, times the
specified sweeps and then validates every output and checks for live
allocations. Timings include the calls, tether handling and result stores.
Setup, warmup and whole process wall time are separate columns. The two
runs checked 47,278,080 timed call results including repetitions. The
shared harness also checked six negative probes per build in each run.
Setup sizes deliberately vary, so do not pool nanoseconds across buckets.

## Results

See [pilot](pilot/table.md) and [confirmation](confirm/table.md).
Compiler columns show median ns/byte. Changes use the median of same-seed
candidate/reference time ratios minus one, with candidate wins in parentheses.
The ratio and the change between independent medians can disagree under noise.
All samples are included. Host was Linux x86-64 Xeon Platinum 8573C, CPU 3.

* The six-round pilot saw 26/27 lower paired medians against #394. Long
  alternating records had +1.0% with only 3/6 wins. In the independent
  12-round confirmation, all 27 paired medians fell against #394. Wins were
  68/108 short, 96/108 medium and 93/108 long. Several short cases are
  inconclusive, including no matches at −0.1% with 6/12 wins.
* For all matches the changes against #394 were −7.2%, −13.6% and −14.1%
  respectively. Against #386 they were +0.6%, −5.7% and +0.1%, with only
  5, 9 and 6 wins out of 12. The pilot saw +5.7% on medium buffers against
  #386. The evidence does not establish that the candidate beats a predictable
  branch. Short 99% matches also had +2.2% against #386.
* GCC and Rust had lower individual medians than the candidate in every
  confirmation cell. Candidate wins were 3/324 against GCC and 9/324
  against Rust. These diagnostics do not establish application speedups.

## Replay

Use trusted local compiler binaries from the revisions above. The parent
loop386 README gives the bootstrap procedure. Use the same GCC and Rust
toolchains to reproduce pinned objects. From this directory run the commands
below. Choose a permitted logical CPU if 3 is unavailable.

```sh
work=$(mktemp -d)
taskset -c 3 python3 -B distribution.py "$BRANCH_RC6" "$SELECT_RC6" "$NEW_RC6" "$work/pilot" --trials 6
python3 summary.py "$work/pilot"
taskset -c 3 python3 -B distribution.py "$BRANCH_RC6" "$SELECT_RC6" "$NEW_RC6" "$work/confirm" --trials 12
python3 summary.py "$work/confirm"
```

For a read-only audit run `python3 summary.py confirm`. Each output folder
contains ordered raw.csv rows and build.json with hashes, toolchain,
compile/link observations and static symbol counts. Single compile samples
are included for provenance only.

## Decision and primary workload

Keep the conditional counter for the eligible IR from #394. No sampling,
data-dependent dispatch or new vector ISA is required. The old hot path
stored a just-computed mask from RAX to the frame and immediately loaded it
back into RAX. The new rule forwards the immutable left input only when its
entire live interval is the producing ALU instruction and the adjacent
same-type compare. The checked overflow branch still precedes the compare.
An intervening operation, later use or reversed operands retains the spill.
The frame and public calling convention stay unchanged.

The original parent driver also ran against #394 on CPU 3 for six pilot
rounds and CPU 2 for twelve confirmation rounds. Replay with
`taskset -c 2 python3 ../run.py "$SELECT_RC6" "$NEW_RC6" --trials 12`.
See [pilot](pilot/primary.json) and [confirmation](confirm/primary.json)
for per-process measurements including separate startup and build costs.
Confirmation ns per element and candidate wins against #394 follow.

| Workload | #394 | New | GCC | Rust | Wins | Paired change |
|---|---:|---:|---:|---:|---:|---:|
| Event filter | 0.9531 | 0.8383 | 0.3571 | 0.3663 | 11/12 | −12.61% |
| Squared error | 1.0346 | 0.9828 | 0.6810 | 0.6619 | 8/12 | −2.99% |
| Audio RMS | 0.5338 | 0.5648 | 0.3429 | 0.3579 | 5/12 | +8.75% |

Event filtering won 6/6 in the pilot (−15.33%). The secondary results are
inconclusive. Squared error has identical object instructions. The RMS
function moved 14 bytes earlier in the audio object, with the same 98
instructions and changed trap displacements. The pilot also saw +1.7%
on RMS with 3/6 wins. Code layout may matter, and an RMS loss remains
possible. No whole-application gain follows from these measurements.

## Original regression replay

The subsequent table relocation at d769d65 separates the leaf analysis
from pending diagnostics storage. Its compiler emits exactly the same two
benchmark objects as 91d4c53. The [original selectivity replay](confirm/original.json)
used this relocated compiler against #386, with the same stress driver,
seeds and CPU 2 as the earlier +26.64% result. These are paired within
the new run only. The two historical timing series are separate.

| Match | #386 | New | GCC | Rust | Wins | Paired change |
|---|---:|---:|---:|---:|---:|---:|
| None | 0.9454 | 0.7809 | 0.3599 | 0.3662 | 11/12 | −16.12% |
| All | 0.8238 | 0.8215 | 0.3749 | 0.3726 | 6/12 | −1.02% |
| Random bit | 5.7860 | 0.7960 | 0.3602 | 0.3664 | 12/12 | −86.36% |

Replay from this directory with a private copy of the unchanged diagnostic.
Supply the new pinned candidate hashes while preserving every other pin.

```sh
work=$(mktemp -d)
cp ../loop386/selectivity.py "$work/"
python3 - "$work" <<'PY'
import json, pathlib, sys
ref = json.load(open('../loop386/confirm.json'))
ref['builds']['candidate'] = json.load(open('confirm/primary.json'))['builds']['candidate']
(pathlib.Path(sys.argv[1]) / 'confirm.json').write_text(json.dumps(ref))
PY
PYTHONPATH="$(cd .. && pwd)" taskset -c 2 python3 -B "$work/selectivity.py" "$BRANCH_RC6" "$NEW_RC6" 12
```
