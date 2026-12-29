# Closed scalar build and process diagnostic

Test-only draft based on #155 at 2558f4a884841f2b63cb5a275143edf02734c272.
No compiler or CLI changes. Run from that trusted tree with these added files,
on Linux x86-64 with Python 3.11+, Node 24, GNU binutils, GCC at /usr/bin/cc,
strace and native rustc 1.99.0 in PATH. Unset RUNELLE_RUSTC and use a trusted
toolchain and environment. The probes assume rustc passes -m64 first to cc.
Do not use Python -O. The harness takes no program paths or source arguments.

    ulimit -c 0
    cd compiler/experimental/build-study
    python3 study.py > /tmp/fold.json
    python3 summary.py < /tmp/fold.json

## Fixture and controls

The public scalar ABI here is closed. No argv, input reads or varying
external seeds are possible. The system/art fixture branches on the live
repeat index and carries a checked signed 32-bit accumulator through 1200
steps. It sums 0 through 599 and then adds zero, printing 179700 and LF.
Three initial expressions and seven per step consume 8403 of 10000 fuel.
Each control charges the selected arm only, checks the repeat bound, and
returns the same i64 value or fault word. Fixed untimed controls also test
seed INT_MAX (Overflow) and 1429 steps (Limit), checking exit 1 and stderr.
No division occurs. No evidence for arbitrary runtime input or other profiles.

Direct builds use compile(source,'linux-x64') plus cc on host.c and the
object. Before execution we check fixed whole-object hashes, independently
assembled text from verified IR, interpreter answers and linked symbol
bytes. Each split rebuild also matches the combined executable byte for
byte. The actual Linux CLI build uses tools/linux/app.js, generated Rust,
a host check and rustc. C compiles two units with cc. Standalone Rust uses
rustc with the same target, edition and default optimization as the CLI.
Rust uses its bundled LLD here, cc defaults to GNU ld. Startup libraries,
wrappers and compiler defaults differ. These are full workflows, not an
isolated language effect.

## Measurement

Each file records seven rounds after one success and two fault preflights.
Lane order within each JSON round is the execution order (seed 155).
Clean timings use fresh directories, uninstrumented compiler processes
and include creation of a linked executable. C host compilation is included
where applicable. Source preparation and independent checks are excluded.
Times in JSON are nanoseconds. Cold is launch through exit including pipe
capture, per-round median of nine fresh launches. Filesystem caches remain
warm. No affinity or machine isolation. Do not infer tiny speed differences.

Direct component probes wrap parseScalar and lower in a separate process.
Nested wall intervals give exclusive lowering and remaining compile time
(including strict verification, encoding and ELF). The analogous Rust
emitter probe checks exact output against a separate intercepted CLI build.
Hook overhead matters at sub-ms scales. cliCheck measures the public check
command. nodeBase runs an empty Node process. C syntax, assembly and object
probes and Rust metadata, MIR and object probes are independent cumulative
driver runs, not additive phases. The Rust link interval times real cc
inside a separate instrumented rustc build. C and direct probes relink
existing objects. These medians must not be added or subtracted to estimate
other phases.

Only leafKiB measures peak RSS. A separate trace verifies no descendants
and one exec for each app. A small native launcher uses posix_spawn and
Linux wait4 on a fresh launch. Kernel RSS counters have coarse granularity,
especially for tiny C hosts. No compiler-tree RSS estimate is justified
with a shared cgroup and overlapping children.

## First run

On this four-CPU-quota Xeon Platinum 8573C cloud host, Linux 6.18.64,
Node 24.22.3, GCC 14.2.0, binutils 2.44, rustc 1.99.0, results.json gives
these medians in ms, with clean ranges and leaf peak in KiB.

| Workflow | Clean [min, max] | Cold | Leaf peak |
|---|---:|---:|---:|
| Direct plus host | 208.30 [180.77, 296.32] | 2.91 | 512 |
| Linux CLI build | 354.65 [339.62, 388.56] | 3.40 | 948 |
| C | 154.61 [141.28, 205.23] | 2.31 | 512 |
| Rust | 204.84 [167.69, 230.32] | 2.98 | 948 |

Direct parse/check, lowering and verified object generation took 3.50,
0.12 and 3.17 ms. Cold Node object emission took 110.56 ms including startup,
versus 86.94 ms for empty Node. Host object and link probes took 54.34 and
52.88 ms. CLI frontend parse and Rust emission took 5.38 and 0.31 ms,
rustc version probe 20.57 ms and generated Rust compile 237.68 ms
including a 104.56 ms linker interval. See summary.py for all ranges.

## Confirmation and decision

Repeating the same seeded schedule (confirmation.json) gave clean medians
215.72, 355.09, 154.60 and 187.87 ms respectively. Direct finished earlier
than the CLI in all seven pairs of both runs, by paired medians 152.80 and
150.57 ms. The direct path is an existing experimental backend with a
different host. This is not a speedup delivered to CLI users.

No internal pass dominated. Replacing the default backend would change
artifacts and compatibility. Removing host or IR checks would weaken the
contract. A focused follow-up is measuring repeated independent builds in
one Node process with unchanged per-source verification, comparing bytes
and failure isolation. No production change on this evidence.

At the pinned checkout, node compiler/scalar.test.js, both
compiler/experimental/linux-x64.test.js modes (35 ordinary, 249 --bridge),
and node linux-native-cli.test.js passed. Bridge replay checked historical
stage equality and all three current bootstrap pins. The fixture also
passed node cli.js check and printed 179700 via node cli.js native.

See [the separate repeated-build experiment](BATCH.md) for process reuse.
