# Synthetic WAV guard witness

This Linux x64 test compares the current Mana silentPcm16 decision with the
same container checks around the explicit V3 native #83 kernel. All WAV bytes
are generated in memory. The test does not invoke a decoder, access customer
audio, change Mana or add a production entry point.

## Reproduction

Use a trusted checkout and a local copy of the pinned Mana
node-bot/ai/whisper-guards.js blob from main. The file stays outside Runelle.
Git blob ID 12a4ea94cb5407d5a2028177e145bb059a38d71c was inspected for
this run. The runner reads at most 2706 bytes from a redirected regular file,
requires the original 2705-byte length and checks SHA-256 before loading the
isolated synchronous function. Other module code and dependencies never run.
From this directory, the second command also collects timings.

    node run.js < /path/to/pinned/whisper-guards.js
    taskset -c 2 node run.js --measure < /path/to/pinned/whisper-guards.js

The test makes a temporary module containing the pinned function and a
second copy with just the sample loop replaced by a synchronous chunk scan.
Both receive the same in-memory size gate from silentUpload. This preserves
the exact RIFF/WAVE signatures and size, padded chunk traversal, unique PCM
format, channel alignment, sample rate, byte rate and nonempty aligned data
checks. A false result leaves the ordinary decoder path available. The
witness compares that decision only. It does not exercise filesystem races,
upload handling or decoder behavior.

Each data region starts a new sequence of even slices up to 256 bytes.
The first false kernel return stops scanning, including later data regions.
The kernel itself still visits false arms for the remainder of its repeat.
The test checks the exact lengths submitted per case. For every call it
compares the packed decision, visits and successful reads with the signed
PCM oracle. Each distinct block also runs through the interpreter and V3
replay. The bridge accepts only a bounded nonshared Uint8Array, copies the
frame into owned storage, then checks version, positive even length and
padding. Missing and odd scalar inputs remain covered by the separate native
suite. No pointer, dynamic symbol or executable input is supplied by a WAV.

Before loading the temporary Node-API module, the harness pins the source
and wire, assembles independent source-tree references for both backends,
checks relocation-free text, validates both complete generated ELF objects,
then verifies the linked function ranges and bytes. A renamed symbol allows
side-by-side linking. Mutated linked copies must fail validation. The minimal
C declarations target the Linux x64 Node-API runtime used here.

## Decisions

All 76 cases agreed, with 10 bypasses and 66 ordinary-decoder decisions.
The witness checked 65754 V3 chunk calls and 16 distinct blocks. Cases
include alternating -1 and +1, loud -2 and +2 at offsets 0, 254, 256 and
the final sample where present, 254/256/258-byte payloads, stereo alignment,
multiple data chunks, odd metadata with and without padding, partial headers,
bad rates, invalid sizes, empty or odd data, exact 8 MiB quiet and late-loud
files and a valid file two bytes above that bound. The oversized case tests
the surrounding size gate, not the isolated synchronous helper.

## Six alternating pairs

[Raw samples](quick.csv) came from one cloud Linux x64 run on CPU 2, AMD
EPYC 9V74, kernel 6.18.64, four-CPU cgroup quota, Node 24.22.3, GCC 14.2.0
with -O3, GNU binutils 2.44. Each case used the same 8192-byte mono PCM
payload for both wrappers and both kernels. Quiet alternates ±1. Early
and late replace the sample at byte 0 or 8190 with +2. Each method gets
one warm-up batch. AB runs the prior method first and BA runs V3 first.
The table gives median times and the median of within-pair V3/prior ratios.

| Case | Mana µs/WAV | V3 µs/WAV | Paired ratio | Reusable ns/call | V3 ns/call | Paired ratio |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Quiet | 8.23 | 238.11 | 28.42 | 888.71 | 887.81 | 1.04 |
| Early | 0.47 | 5.73 | 12.31 | 124.93 | 192.37 | 1.48 |
| Late | 7.45 | 191.68 | 28.61 | 926.18 | 842.38 | 0.94 |

Wrapper timing includes container processing and the decision. The V3 path
also includes slicing, snapshot allocation, canonical frame encoding,
Node-API crossing, receiver copy and validation, the kernel and result
packing. Synthetic construction, verification and disk I/O are excluded.
The native clock measures 65536 calls with checksum accumulation on already
owned frames. Each batch repeats the same consumed prefix in order, one
frame for early and 32 for quiet or late. Both kernels must agree on the
complete result before each timed batch.

V3 lost every wrapper pair and every early kernel pair. Quiet kernel ratios
ranged from 0.67 to 1.22 and late from 0.57 to 2.09. No reliable speedup
justified confirmation or tuning. The wrapper gap is much larger than the
raw kernel gap. These measurements do not isolate individual bridge costs.
A future architectural experiment could move the bounded chunk loop and
frame construction into one host call over an owned snapshot, preserving
the original guard, per-chunk fuel and first-false behavior. That needs a
separate ownership proof and matched test before adoption. No application
or end-to-end performance claim follows.
