# Repeated full builds in a private process

This opt-in diagnostic uses only synthetic fixtures. From this directory,
with the trusted Linux x64 tools in README.md, run

    ulimit -c 0
    python3 repeated.py > /tmp/first.json
    python3 repeated.py --confirm > /tmp/second.json
    python3 repeated_summary.py < /tmp/first.json
    python3 repeated_summary.py < /tmp/second.json

The Python driver starts one private batch.js child per batch round with
anonymous pipes. One byte means compile the fixed file again. Closing stdin
ends the process. No listening socket, service, user-supplied path, source
argument, object cache or production entrypoint change. No Runelle host
effects. Only run this test with the trusted checkout, host and toolchain.
The driver creates a private working directory per lane and round.

Each request rereads the changed file and calls the existing
compiler/experimental/linux-x64.js compile(source, 'linux-x64') including
parseScalar, lower, verification in sysvText and ELF emission. Only Node
and its loaded modules stay alive. Both direct lanes check the entire
object SHA256 and independently assembled text before invoking cc on
host.c plus the new object. Each link recompiles the host. The driver checks
the linked execute bytes and full executable SHA256 across all direct
builds for that input before launch. Output files are removed between
builds, and objects use exclusive creation.

The fixed sequence is success, type rejection, overflow, limit, success,
overflow, success. The deliberate type error is an untimed isolation probe
for both direct lanes. It must leave no output and the next compile must
recover. The first campaign checked for Type in fresh Node stderr and the
exact structured code in the child. Confirmation tightened the fresh check
to match the printed code field. Each successful compile including fault
cases produces and runs an independent executable. All five lanes check
the same exit status, stdout and stderr on all six builds.

## Timing definition

Both campaigns ran on the same cloud CPU model, quota and tools as listed
in README.md. Each shuffled the five lane blocks in each of seven rounds,
using seeds 2026 and 2027. Raw nanoseconds, order, versions and hashes are
in repeated.json and repeated-confirm.json. Times start after materializing
sources and end at linker exit. Direct timings include the object checks.
All exclude linked validation and execution. Warm is the median of each
round's last five build times, then the median of those seven medians.
The six-build average includes child startup, IPC and shutdown, divided by
six, excluding the untimed rejection and between-build test work. The first
build includes startup through ready and compilation but leaves the child
running. Percent savings use paired six-build averages within each round.

Fresh starts Node per output. Batch shares only the Node process. C uses
a new GCC command for both units each time. Rust uses new rustc invocations
with either default flags or an explicitly enabled incremental directory
retained only within the round. No Cargo, C daemon, cross-round cache or
precompiled host. These workflows differ in linker, startup libraries,
driver process reuse and caching. Only fresh versus batch isolates the
Runelle workflow change. No cold-build, other platform or runtime speedup
follows from the repeated-build results.

The worker reports Linux process.resourceUsage().maxRSS in KiB at ready
and after each compile. The last reply gives its cumulative high-water
mark through the last object. The worker itself never starts children.
The Python driver separately invokes cc and all other tools. That means
this value excludes driver, linker, compilation of the host and app.
Neither compiler-tree RSS nor memory savings across workflows are known.

## Observations on this fixture

Median milliseconds per linked output, first and confirmation campaigns.

| Workflow | Warm 1 | Warm 2 | Six-build average 1 | Six-build average 2 |
|---|---:|---:|---:|---:|
| Fresh direct | 221.94 | 217.05 | 220.21 | 219.62 |
| Batch direct | 106.57 | 109.31 | 129.02 | 128.73 |
| C | 152.48 | 147.77 | 152.63 | 152.26 |
| Rust default | 198.77 | 200.41 | 207.20 | 205.65 |
| Rust incremental | 257.82 | 248.22 | 261.60 | 257.82 |

Batch startup took 104.04 and 98.35 ms. First output including startup took
215.91 and 209.20 ms versus fresh 211.24 and 216.55 ms, with overlapping
ranges. Through two outputs, batch averaged 162.00 and 157.83 ms versus
fresh 213.15 and 215.57 ms. Including shutdown over all six, paired median
savings were 41.55% (40.22–46.48%) and 41.35% (35.41–44.93%).
Worker peak medians were 30,796 and 30,668 KiB, up from 28,492 KiB at ready.
All three linked hashes matched across campaigns. Longer runs, arbitrary
programs, sustained memory behavior and other toolchains remain untested.
