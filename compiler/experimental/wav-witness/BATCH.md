# Bounded PCM batch witness

This Linux x64 experiment uses the [same external pin and temporary guard
copies](README.md). The Mana source and audio stay outside the repository.
Run from this directory with the exact pinned file redirected on stdin.

    node run.js < /path/to/pinned/whisper-guards.js
    taskset -c 2 node run.js --batch < /path/to/pinned/whisper-guards.js
    taskset -c 2 node run.js --confirm < /path/to/pinned/whisper-guards.js

## Dispatch and ownership

The original 8 MiB gate and all container checks remain in the JS guard.
The previous wrapper calls the host once per canonical snapshot. The new
wrapper submits at most 8192 even PCM bytes from one validated data region
per synchronous dispatch. It never combines distinct RIFF data regions.
The bridge rejects empty, odd, oversized, detached and shared views. A
private stack array holds up to 32 independent 264-byte frames, each with
a version, positive even length through 256, owned payload and zero padding.
The bridge performs no callback while copying and retains no borrowed view.
The kernel receives just one validated frame at a time. The independent
packed-frame control uses JS encodeFrame and the existing receiver copy.
The direct encoder, scalar ABI and generated code are unchanged.

The host can copy and validate the entire current batch before execution.
Malformed transport rejects the whole batch, including a bad suffix after
a loud frame. Malformed WAVs follow the pinned guard's decoder decision.
The kernel loop calls extract once per reached frame and appends its 16-byte
record. Only a true result permits the next call. False or a fault ends the
prefix immediately. Each call starts with fresh fuel and read counters.
The output contains only completed records, at most 512 bytes. A language
fault retains its exact word and counters and the wrapper raises an error.
The valid pinned PCM program has no reachable language fault on accepted
frames. Fault ordering for other programs belongs to the scalar suite.

The existing build verifies both reference assemblies, ELF objects and
linked symbol bytes before loading the host. Each checked batch compares
the returned records with both the packed-frame control and the signed
PCM oracle. The previous wrapper also checks the interpreter and explicit
model per distinct block. No application integration occurs.

## Acceptance

All 76 original decisions agreed across Mana, the prior wrapper and the batch
wrapper. The batch path issued 2099 dispatches for the exact same 65754
reached scalar frames, excluding oracle and control work. Checks include
all 32 possible first-false positions plus the all-quiet packed sequence,
mutation after return, malformed suffixes, count limits and invalid views.
Four additional 8194-byte WAVs check dispatch counts and executed prefixes
at offsets 0, 8190 and 8192 and on quiet input. No later batch was submitted
after false.

## Same-host results

[Six quick rounds](batch-quick.csv) and [twelve confirmation rounds](batch-confirm.csv)
ran on cloud CPU 2, AMD EPYC 9V74, four-CPU cgroup quota, Linux 6.18.64,
Node 24.22.3, GCC 14.2.0 -O3 and GNU binutils 2.44. Each round timed all
three wrappers on identical synthetic WAVs. Order rotates through all six
permutations of 0 Mana, 1 prior and 2 batch. Each had one warm-up batch.
The longer inputs have 8192 PCM bytes with alternating ±1 and optionally +2
at offset 0 or 8190. Multi contains padded metadata and quiet 254-byte and
258-byte regions. The wrapper excludes generation, I/O and decoding.

Batching won all 42 quick comparisons against the prior wrapper, warranting
confirmation. The following medians use only confirmation rounds. Values
are ns per WAV or equivalent payload. Ratios are medians of paired times.

| Input | Mana | Prior | Batch | Batch/prior | Batch/Mana | Transport | Raw prefix |
|---|---:|---:|---:|---:|---:|---:|---:|
| Quiet | 9313 | 261909 | 38458 | 0.156 | 4.366 | 514 | 35660 |
| Early | 456 | 8174 | 3954 | 0.471 | 8.393 | 389 | 183 |
| Late | 8651 | 245120 | 34620 | 0.125 | 3.872 | 453 | 32214 |
| 254 | 658 | 9207 | 4102 | 0.401 | 5.507 | 74 | 1021 |
| 256 | 1412 | 9697 | 6697 | 0.562 | 4.927 | 73 | 1271 |
| 258 | 897 | 25195 | 6509 | 0.273 | 5.340 | 152 | 1454 |
| Multi | 1723 | 24467 | 8367 | 0.359 | 4.541 | 295 | 1891 |

Transport separately times dispatch, host frame construction, copy,
validation and a numeric count return on preselected regions. Raw prefix
times the V3 kernel and checksum on already-owned frames, normalized per
executed prefix. Early prepares 32 frames and executes one. Multi uses two
host dispatches and three kernel calls. These controls exclude WAV parsing
and record buffer return. Their timings cannot be added or subtracted to
attribute individual costs. The wrapper comparison includes changes in
where frames are built and how results are returned.

Batching beat the prior wrapper in 80 of 84 confirmation comparisons.
Mana won all 84. The raw prefix accounts for substantial time on longer
quiet and late inputs. A future compiler experiment could test checked
register allocation for loop-carried values using the existing dominance
and independent assembly gates. Short inputs also warrant separately
measuring record export before changing any return convention. No migration
or workload speedup over Mana is supported by this evidence.
