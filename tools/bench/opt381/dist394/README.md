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
