# Scaling the closed Linux scalar compiler

Opt-in, trusted fixture diagnostic stacked on #190, commit
29ca13219cd330074bd372fde759bfc94e7f3a26. No CLI, compiler, proof, ABI
or supported-profile changes. From this directory using the tools in
[the clean build study](../build-study/README.md), run

    ulimit -c 0
    python3 sweep.py > /tmp/scale.json
    python3 report.py < /tmp/scale.json

## Scope and boundaries

The measured entrypoint is linux-x64.js compile(source, 'linux-x64').
Its 65536 UTF-8 byte admission check precedes tokenizePure's tighter
8192 JS code-unit limit. All fixtures are ASCII. Only closed scalar source
is accepted here. The separate lowerModules profile allows 16 libraries,
8192 code units per text, 32768 total including entry and no unresolved
modules. It cannot be passed through this direct compiler. The bounds probe
checks an accepted module pair via lowerModules and direct rejection, plus
individual text, count and aggregate rejections.

The parser/IR limits include 16 parameters, local expression depth 32,
height including dependencies 64, and verifier ceilings of 32768 functions
including root and 32768 total expression nodes. These IR limits are not
claims of reachability through source. reference.js tests 8192/8193 code
units, depth 32/33 and height 64/65. ELF text limit is 4 MiB. Runtime
fuel is 10000 per execution. No external data input is possible here.

## Source shapes

The first case reads sum.runelle unchanged. Every other fixture retains
its choose definition and repeat with an accumulator. A balanced tree of
earlier functions adds contributions selected by comparisons of the live
index against varied thresholds. The wide case stresses declaration and
dependency count. Dense groups 32 contributions per helper in balanced
expressions and uses three iterations to stay inside fuel. The others use
ten. Every helper is reachable. Functions exclude the implicit entry.
Heights include callee bodies. Values below come from cases in results.json.

| Shape | Source bytes | Functions | Height | IR nodes | ELF bytes | Output |
|---|---:|---:|---:|---:|---:|---:|
| sum | 197 | 2 | 5 | 15 | 861 | 10 |
| small | 846 | 17 | 12 | 94 | 2374 | 94 |
| medium | 3078 | 65 | 16 | 358 | 7414 | 390 |
| wide | 6108 | 129 | 18 | 710 | 14134 | 850 |
| dense | 7045 | 17 | 17 | 1830 | 33126 | 626 |

cases.py generates equivalent C and Rust with explicit left-to-right
temporaries, per-expression fuel including chosen arms, checked i32 adds,
bounded repeat and matching i64 fault words. Generated controls are verbose
and differ in source length and compiler internals. Raw sizes cover the
generated file only, excluding host.c for C. Their timings describe these
specific workflows. Each shape also runs with INT_MAX seed for Overflow and
count 10000 for Limit. Independent numeric expectations, interpreter results,
assembler reference text, exact direct objects, linked execute bytes,
repeatable executable hashes, output channels and exit statuses are checked.
The direct compiler's existing qualification suite separately checks the
full ELF layout. No untrusted code or external fixture paths are accepted.

## Timing and results

On the same Xeon Platinum 8573C cloud CPU model with four CPU quota,
Linux 6.18.64, Node 24.22.3, GCC 14.2.0, binutils 2.44, rustc 1.99.0,
five rounds shuffle shapes and then the four workflows (seed 190). Each
has one untimed preflight per shape and outcome. All 160 outputs are
compiled, linked and run. Cold starts a fresh Node process for each
source. Warm reuses a private child started once before preflight. It
rereads and rechecks the source with no object cache. Both invoke
compile() in observe.js with identical observers. File caches stay warm.

The probes measure nested parseScalar, lower and verify calls. Lower time
excludes parse. Object time is the rest of compile after lower and verify,
including instruction generation, fixups, ELF and small observer overhead.
Driver spans process launch or pipe request through object write and
response. Direct full timings include driver, object comparison, fresh
host compilation and separate cc link. C uses one cc invocation on two
units. Rust uses standalone rustc with default optimization and bundled
LLD. Both controls start fresh per source. Timings omit generation of
fixture files, independent oracle assembly, post-link inspection and
execution. Raw times in results.json are ns. Below are medians in ms.
Phases are individually summarized, so columns need not sum to totals.

| Shape | Direct cold | Direct warm | C | Rust |
|---|---:|---:|---:|---:|
| sum | 232.82 | 107.81 | 157.40 | 195.17 |
| small | 230.46 | 136.94 | 189.25 | 255.44 |
| medium | 247.77 | 123.55 | 342.48 | 375.20 |
| wide | 279.27 | 126.32 | 508.62 | 574.74 |
| dense | 317.88 | 154.42 | 661.64 | 1049.49 |

| Shape | Parse | Lower | Verify | Object | Driver | Host | Link |
|---|---:|---:|---:|---:|---:|---:|---:|
| sum cold | 4.44 | 0.13 | 0.32 | 2.02 | 112.63 | 55.23 | 58.92 |
| sum warm | 0.09 | 0.01 | 0.01 | 0.14 | 1.29 | 54.54 | 51.51 |
| small cold | 4.40 | 0.16 | 0.87 | 7.42 | 120.63 | 57.03 | 48.53 |
| small warm | 0.20 | 0.02 | 0.09 | 1.58 | 9.76 | 63.55 | 54.56 |
| medium cold | 12.64 | 0.25 | 4.54 | 8.01 | 136.47 | 56.11 | 51.78 |
| medium warm | 0.43 | 0.03 | 0.28 | 1.32 | 6.27 | 67.48 | 49.61 |
| wide cold | 21.52 | 0.45 | 6.31 | 21.57 | 170.36 | 59.98 | 48.79 |
| wide warm | 1.49 | 0.07 | 3.71 | 8.98 | 15.32 | 62.13 | 55.79 |
| dense cold | 26.96 | 0.62 | 11.28 | 31.87 | 187.55 | 67.35 | 48.47 |
| dense warm | 1.23 | 0.14 | 0.62 | 20.06 | 27.64 | 68.85 | 54.45 |

Increasing from 15 to 1830 nodes raised median full cold time by 85 ms
and full warm time by 47 ms. Host compilation and linking dominate warm
totals. Driver startup and other process costs still outweigh individual
cold passes. Scheduling and JIT variability are visible in the small and
medium warm results. This series does not establish an asymptotic scaling
law or a general language ranking. Compiler-tree peak RSS remains unknown
because the shared cgroup cannot isolate overlapping process trees.

## Candidate encoder, isolated from the default compiler

The largest case exposed repeated Buffer.from(hex,'hex') decoding and
spreading in the encoder. The single candidate in sysv-patterns.patch
decodes each instruction spelling once per SysV object and appends its
bytes by index. It preserves verify(ir) before emission, fixups, fault
paths, fuel and calling conventions. No state crosses compiles. The COFF
emitter keeps its old byte path. This patch is inert in the checkout.
No global compiler files change. Use git plus the same tools as above.

    python3 compare.py > /tmp/paired.json
    python3 compare.py --confirm > /tmp/confirmed.json
    python3 paired.py < /tmp/paired.json
    python3 paired.py < /tmp/confirmed.json

The private comparison copies only the required compiler source files into
two temporary directories. It checks the original encoder digest and
applies the pinned patch in one copy only. Initial measurement used the
equivalent exact string replacement before packaging that change as a
patch. The patched source hash is checked against the measured candidate
(e0e85844b8a57e1d0d1f4640b6efb63f2a35464c60ad2e6796ab342e7338b89e).

Each campaign uses seven paired rounds in randomized shape, mode and
implementation order (seeds 191, 192). The 15 cases including both faults
are checked for both compilers before timing. Every timed build also
verifies, generates an object, compiles the host, links, checks the code
and runs. The whole object and linked executable hashes of all 15 cases
match across the sweep and both campaigns. See comparison.json and
confirmation.json for all samples. paired.py prints baseline and candidate
medians, paired median ms saved and number of faster candidate builds.

| Case | Object ms first | Object ms confirm | Full ms first | Full ms confirm |
|---|---:|---:|---:|---:|
| dense cold | 37.19 → 22.02 | 37.68 → 21.72 | 309.33 → 295.71 | 307.57 → 285.79 |
| dense warm | 13.77 → 4.35 | 13.30 → 4.03 | 140.30 → 120.83 | 130.18 → 126.07 |
| wide cold | 21.46 → 12.00 | 16.09 → 10.53 | 288.89 → 276.92 | 269.14 → 258.58 |
| wide warm | 6.72 → 1.78 | 9.45 → 0.96 | 117.53 → 121.47 | 118.50 → 122.99 |
| sum cold | 2.40 → 1.37 | 3.08 → 2.05 | 231.22 → 239.92 | 218.59 → 213.76 |
| sum warm | 0.13 → 0.12 | 0.13 → 0.11 | 110.27 → 108.50 | 123.40 → 105.32 |

Dense object generation improved in 13 of 14 cold pairs and 13 of 14 warm
pairs. The warm dense full-build saving fell from 20.87 to 3.95 ms by
paired median, with 7 then 4 wins out of 7. Wide warm full builds were
slower by paired medians 8.50 and 3.00 ms. Full-build results do not
support turning on this change by default. The candidate leaves launch
cost intact. A qualified native compiler and host/link path would address
those costs independently of this encoder experiment.

## Qualification

In a disposable copy of the pinned #190 tree with the exact candidate
encoder, these passed from the repository root:

    node compiler/scalar.test.js
    node compiler/experimental/linux-x64.test.js
    node compiler/experimental/linux-x64.test.js --bridge
    node compiler/module-profile.test.js
    node linux-native-cli.test.js

The 35 ordinary and 249 bridge executions passed along with historical
fixed-point reproduction, current bootstrap pins, strict rejection controls
and the COFF hash check. Each successful generated source also passed
node cli.js check and printed the expected result via node cli.js native.
Those Linux CLI commands still use the existing frontend and Rust build
path. Only the experimental compile entrypoint exercises the candidate
encoder. No Windows or ARM native execution was attempted.
