# Stage 6 compiler size review

The source-only change is a3becabc7c56bf6beb9ee2063cc63e1f981961bb on
8507d341c1ac73fac46745d008864f4598452a54 (#402). No link rules, size gates,
runtime sources, target instruction encoders or public interfaces changed.

The strict Linux x64 gate **still fails** with the normal link. The following
are byte counts on one Linux x64 AMD EPYC 9V74 cloud host with GCC 14.2.0.

| Measurement | #402 | Factored |
| --- | ---: | ---: |
| Object file | 420720 | 368696 |
| GNU size text including read-only data | 412031 | 363174 |
| Normal executable, cross-verify flags | 482464 | 433312 |
| Separate compiler-only section collection experiment | 436576 | 387424 |

The compiler object shrank by 48857 bytes of text. With a strict limit
below 393216, the ordinary link needs at least 40097 more bytes removed.
Section collection is a separate link experiment and requires its own
review before adoption. No application link should inherit these flags.

## Review boundaries

- Short names use exact unsigned ASCII bytes in source order, with zero
  and non-ASCII rejected for built-in recognition. Eight bytes fit a
  positive signed word. Longer built-ins and options check length before
  comparing each byte of two little-endian words. A longer identifier
  cannot match a prefix. Runtime suffixes preserve interning order.
- Fixed object data and diagnostic runs carry explicit lengths, including
  embedded zero bytes. No bootstrap string literals are required.
- RMI reads intern slices from the original buffer. Field, variant and
  service delimiters retain distinct rules. Decoded numbers and symbol
  IDs use one scratch cell that the caller consumes immediately.
- Copy propagation, CSE, DCE, coalescing and live intervals share the
  vreg operand classification. Unary negations inside the arithmetic
  interval take precedence. Indirect calls use one register, direct call
  IDs use none. Both DCE passes retain signed traps and Wasm memory loads.
  Each target retains its register pool, spill policy and prologue.
- Both parameter entry paths retain the caller's initial index, including
  hidden arguments. Vector operations retain coercion, source types and
  the existing auxiliary lane data.

## Reproduction

Use separate clean Linux x64 checkouts of the two commits. With an empty
temporary directory per checkout, the following shell builds the intermediate
objects for measurement. Use the normal CI command below to decide acceptance.

```bash
set -eu
dir=$(mktemp -d)
src=$PWD/bootstrap/linux/x64/stage6/runellec6-selfhost.runelle
p=$(node -e 'console.log(require("./tools/ci/stage4-cross-verify.js").bootstrapStage4Compilers(process.argv[1],["linux-x64"])["linux-x64"])' "$dir/boot"|tail -1)
d=$PWD/bootstrap/linux/x64
cc -std=c11 -O2 -Wall -Wextra -Werror -c "$d/stage4/runtime-stage4.c" -o "$dir/rt4.o"
cc -std=c11 -O2 -Wall -Wextra -Werror -Wpedantic -c "$d/stage6/runtime-stage6-vheap.c" -o "$dir/rt6.o"
for n in 1 2 3; do "$p" <"$d/stage4/runellec4-opt.runelle" >"$dir/a.o"; p="$dir/a$n"; cc "$dir/rt4.o" "$dir/a.o" -Wl,-z,noexecstack -o "$p"; done
"$p" <"$d/stage6/runellec6-ssa.runelle" >"$dir/ssa.o"; cc "$dir/rt4.o" "$dir/ssa.o" -Wl,-z,noexecstack -o "$dir/ssa"
p=$dir/ssa
for n in 1 2 3; do "$p" "$src" -o "$dir/$n.o"; p=$dir/rc$n; cc "$dir/rt6.o" "$dir/$n.o" -Wl,-z,noexecstack -o "$p"; done
cmp "$dir/2.o" "$dir/3.o"
sha256sum "$dir/3.o"; size "$dir/3.o"; stat -c '%s %n' "$dir/rc3"
echo "$dir"
cc -std=c11 -O2 -ffunction-sections -fdata-sections -c "$d/stage6/runtime-stage6-vheap.c" -o "$dir/gc.o"
cc "$dir/gc.o" "$dir/3.o" -Wl,-z,noexecstack,--gc-sections,-u,r6_svc_push -o "$dir/probe"
"$dir/probe" "$src" -o "$dir/rebuilt.o"
cmp "$dir/rebuilt.o" "$dir/3.o"
stat -c %s "$dir/probe"
```

The clean stage 2 and 3 objects matched with SHA-256
`6f4d96c7f34e825bd96ab3acbdd3b744345940bfc1c43ccb45572993955aabba`.
The section-collected compiler rebuilt that same object. Recompiling the
unchanged #402 source reproduced its original object
`09694af33ca13a5553a8f7fe2d33bfd0911d679505d05cd1f5054c7a3ce8b830`.

Run from the candidate checkout, setting BASE and NEW to the two directories
printed above and ORIGINAL to the original compiler source path.

```bash
node tools/ci/stage6-factor-compare.js "$BASE/rc3" "$NEW/rc3" "$ORIGINAL"
node tools/ci/stage6-factor-compare.js "$BASE/rc3" "$NEW/probe" "$ORIGINAL"
node tools/ci/stage6-factor-compare.js "$BASE/rc3" "$NEW/rc3" "$ORIGINAL" --time
node tools/ci/stage6-cross-verify.js --target linux-x64 --compile-only
```

Both comparisons matched 184 outputs (156 example objects, 16 module
debug objects, nine direct-target outputs and three compiler or CLI
objects) and six rejection diagnostics. The final command fails at the
unchanged size assertion. The integration layout, language parity,
backend, example and fuzz suites passed 39 tests in total without skips.
The foundation suite retained its size failure (433136 bytes with its
own flags). Its timing gate also failed for v2f64 at 0.78x during shared
load and for v4f32 at 1.75x on the isolated replay. No thresholds changed.
Physical GPU and foreign native execution remain unverified here.

Ten alternating pairs used Node 24.22.3 to time process launch through
object write and exit on the same input. Byte comparison followed each
measurement. Median elapsed milliseconds for baseline and candidate were
871.59 and 729.08 compiling the original compiler, then 77.67 and 74.22
compiling runelle2-cli. The candidate was faster in six and eight pairs
respectively. Shared-host variation was substantial. These measurements
do not establish a throughput improvement for generated programs.

Raw milliseconds in paired order (baseline, candidate)

```text
original compiler
872.033, 688.065
1284.885, 932.666
1137.262, 567.826
614.541, 899.850
610.107, 734.239
871.143, 561.135
884.346, 751.460
601.839, 762.660
692.830, 723.924
963.551, 568.604
runelle2-cli
73.655, 103.949
106.329, 103.283
92.572, 86.847
86.746, 82.334
69.769, 63.408
80.274, 86.960
75.071, 66.106
65.625, 65.337
70.634, 63.446
139.907, 62.686
```
