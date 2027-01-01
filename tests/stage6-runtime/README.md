# Stage 6 runtime byte scan

From the repository root, run `node --test tests/stage6-runtime-dispatch.test.js`
on Linux x86-64 with Node 24, GNU binutils, GCC and the Stage 6 bootstrap prerequisites.
The test builds the three-stage fixed point and compiles a Runelle file lookup.
Both a file and its prefix exist. An embedded zero at their boundary must fail,
including with the wide paths compiled out. The C fixture checks all lengths
through 257 against a guard page, all possible single-zero positions and
zero-free buffers, plus CPU and OS state masks. Synthetic masks only select
widths. Actual wide code runs only on capable hosts.

The runtime keeps its scalar path on other platforms and with `-DR6_DISABLE_AVX`.
Compile the translation unit with the normal baseline target, without global
AVX flags. On Linux x86-64 GCC/Clang, the runtime scans short buffers and an
eight-byte prefix before querying thread-local dispatch. XGETBV requires
OSXSAVE. An AVX-512 byte compare also requires BW and opmask and ZMM state.
Only full chunks are read while the existing shard lock is held. Tail checks,
length and handle validation, allocation and byte copying remain in the runtime.
This change neither adds language vector types nor widens user arithmetic loops.

## Optional timing

With the baseline commit in local git history, run these from the repository
root, replacing CPU 3 with an available core if necessary.

    taskset -c 3 python3 tests/stage6-runtime/conversion.py 6
    taskset -c 3 python3 tests/stage6-runtime/conversion.py 12

The second command confirms a promising pilot. The raw samples in
`conversion.txt` came from Linux x64 Xeon Platinum 8573C, GCC 14.2.0,
`-O2 -march=x86-64`, CPU 3, auto width 64. Each process tests all six
shapes in table order over 256 handles, five warmup rounds and 1,600
measured rounds. Access order rotates across rounds. Timing covers
handle resolution, locking, validation, allocation/copy where successful,
output consumption and free. It excludes startup, handle preparation,
first CPU detection and OS file operations.

| Bytes and contents | Baseline ns | Dispatch ns | Faster pairs |
|---|---:|---:|---:|
| 1–31 valid | 24.247 | 24.683 | 2/12 |
| 32–127 valid | 50.422 | 32.197 | 12/12 |
| 128–255 valid | 90.790 | 40.503 | 12/12 |
| 1–256 valid | 69.497 | 35.613 | 11/12 |
| 64–255 zero at offset 1 | 11.015 | 11.865 | 1/12 |
| 64–255 zero at end | 72.019 | 28.752 | 12/12 |

Short and early-invalid inputs cost more here. The first pilot without
a scalar prefix had larger losses for these cases (23.801 to 25.102 ns
and 10.959 to 15.236 ns). The table measures a standalone runtime
conversion and cannot establish an application or compiler speedup.
