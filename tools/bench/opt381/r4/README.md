# Linux x64 indexed bytes on R4

Base 9920747dd9ffd1dab79d3c8bad7e68671d51975f, patch 0c71ecb11d6298be221c946db73f9edcb3503f06.
The six-round diagnosis (broad.json) identified event filtering at 2.17×
both checked controls, compared with ~1.5× for squared error and RMS.
The separate five-workload suite uses a malloc control for region scratch
and has no Rust peer. Its ratios do not rank equivalent checked workloads.

The general byte load now uses a single MOVZX with base and index after
existing bounds processing. It consumes the same VRs and keeps spilled or
constant inputs in separate reserved scratch registers. Address generation
wraps like the former ADD. Each comparison and arithmetic trap retains
its original IR position. The allocated pool excludes RSP. REX.X enables
R12 and zero disp8 supports R13. The shared SIB encoder also implements
the existing qword transfer. No change to stores, branch decisions or loop
trip counts. Event code shrank 178 to 173 bytes and squared error 192 to
184. Remaining costs include a base reload, a scalar predicate per byte
and a residual spill in squared error. GCC vectorizes the event predicate
and Rust unrolls the loop.

## Paired evidence

Xeon Platinum 8573C Linux 6.18.64, GCC 14.2 -O3 -ffp-contract=off,
rustc 1.85 opt-level=3. See the parent README for exact checked semantics.
Each run verifies outputs and traps. Six pilot pairs then twelve fresh
pairs. CPU 2 confirmation medians in ns/element follow. The last column
uses median per-pair time ratios. Absolute timings varied substantially
between sessions, including for unchanged RMS. Compare within each run.

| Kernel | R4 | Patch | GCC | Rust | vs R4 |
|---|---:|---:|---:|---:|---:|
| Events | 1.324 | 1.127 | 0.413 | 0.622 | −14.34% (12/12) |
| Squared error | 1.674 | 1.476 | 1.090 | 1.067 | −11.28% (11/12) |
| RMS | 0.769 | 0.755 | 0.424 | 0.401 | unchanged audio object |

Separate no-work process medians were 1.785/1.875/1.889/1.909 ms in
column order. No startup or build improvement inferred.

CPU 3 event sensitivity used the existing dist394 driver with a random
required bit, zero forbidden mask, and independent output checks. See
[confirmation](confirm/summary.md) for ns/byte across all 27 cells.
All cell median paired ratios improved. Short (1–63 bytes), medium
(128–512) and long (2048–8192) pooled paired time reductions were
8.27%, 16.20% and 17.76%. Wins were 138/162 pilot and 287/324 confirmation
against R4, only 7/324 against GCC and 5/324 against Rust in confirmation.

Supplementary full Stage-6 suite (base.json and new.json) passed all
five workloads. Separate sessions showed scratch 57.784 to 69.770 ms.
To check variance we extracted the unchanged buildWorkloads(false)
sources from stage6-bench.mjs, compiled each with both compilers, linked
with the same base rt6.o using gcc -no-pie -Wl,-z,noexecstack and paired
the full iteration counts on CPU 4. One warmup then six and twelve pairs
in suite order with Python random.Random(414) and (41412) sampling
['base','new'] without replacement for every pair, including warmup.
Result words matched. See paired.json and sensitivity.json (time in ns).
In suite order, pilot median paired changes were −3.01%, +4.36%, +2.64%,
−5.86%, +5.08%. Follow-up changes were −1.42%, +2.52%, +1.12%, −7.88%,
+0.48% (8, 4, 6, 12, 4 wins out of 12). Small losses remain possible.
Scratch arithmetic was unchanged, so layout and host effects may matter.
No general speedup inferred.

## Replay

Build each checked-out revision separately using bootstrapHostRc6 in
tools/ci/package-stage6-release.js. Set BASE and NEW to their trusted
rc6_3 binaries. From repository root run the following.

~~~sh
p=tools/bench/opt381/r4
d=$(mktemp -d)
for n in 6 12
do
  taskset -c 2 python3 tools/bench/opt381/run.py "$BASE" "$NEW" --trials "$n" > "$d/$n.json"
  taskset -c 3 python3 "$p/distribution.py" "$BASE" "$NEW" "$d/$n" --trials "$n"
  python3 "$p/summary.py" "$d/$n"
done
node --test --test-concurrency=1 tests/stage6-byte-sib.test.js tests/stage6-sib64.test.js tests/stage6b-full-foundation.test.js tests/stage6c-lang-parity.test.js
node tools/verify/stage6-fuzz.js --rc6 "$NEW" --rt6 "$(dirname "$NEW")/rt6.o" --json
~~~

30 tests passed. Fuzz passed 52 differential, 16 trap and 163 parser
cases, 24 double compiles across four targets, six identical ARM64 text
pairs. The two opt381 modules and five suite sources matched R4 byte for
byte with --lib under -g, -O0, win64-coff, arm64-elf and arm64-macho.
Only Linux x64 executed. Compiler object text plus rodata grew 631 bytes
to 368078. Stage 2 and 3 objects matched SHA-256
23580bb9ba2ff48cbab926a74a8e2b09d67300dcd1d848d08faeb3d271bf0b85.
Foundation compiler size 391232 bytes, package bootstrap 391440 bytes
(1776 bytes below cap). Check alignment again when combining patches.
