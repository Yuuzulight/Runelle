# Bounded loopback concurrency baseline

The measured Runelle client uses the installed R11 Stage 6 thread module
and synchronous TCP APIs. Every task has an OS thread. The control is
Rust 1.85 std::thread and std::net, with overflow checks enabled.
No lightweight scheduler, prototype, Go or Tokio result is reported.
The local go command was a board game. No Go toolchain, Cargo or cached
Tokio library was available. No packages were downloaded.

[Results by client count and delay](results.md) · [Raw timings](results.json)

## Reproduce on Linux x64

Use a trusted checkout of the benchmark branch based on R11 #431
5d2c9959d38e5fa7310c5a4c6f02fb6e4b705408, Node, the normal bootstrap
prerequisites and Python 3.11+. Use a fresh install outside the checkout.
If the trusted R11 SDK is already installed, pass that prefix directly.
The reference machine used Python 3.12.14 on a Xeon Platinum 8573C,
logical CPUs 0–4, cgroup CPU quota 400000/100000. See results.json
for tool hashes, versions, affinity and raw samples. No CPU isolation.

```sh
set -eu
p=tools/bench/local-concurrency
d=$(mktemp -d)
mkdir "$d/boot"
node -e 'const e={PATH:"/usr/bin:/bin",LC_ALL:"C"};require("./tools/ci/package-stage6-release").bootstrapHostRc6(process.argv[1],e,e)' "$d/boot"
cmp "$d/boot/rc6_2.o" "$d/boot/rc6_3.o"
RUNELLE_RC6="$d/boot/rc6_3" sh tools/stage6/install-native.sh "$d/kit"
"$d/kit/bin/runelle2" --version
python3 -B "$p/test_run.py"
python3 -B "$p/run.py" "$d/kit" "$d/sample.json" --rustc "$(command -v rustc)"
python3 -B "$p/report.py" "$d/sample.json"
python3 -B "$p/report.py" "$p/results.json" | cmp - "$p/results.md"
```

Use a verified absolute rustc path where needed. Omit --rustc for the
single-peer Runelle run. --quick exercises 1 and 64 clients for two
rounds and is intentionally rejected by the full report auditor.
run.py builds the installed thread module, checks the program and links
with runelle2 build --emit-exe. The SDK build commands execute from a
temporary build directory. Results are written only after all cells pass.

## What the clocks include

* One Python asyncio server on an ephemeral 127.0.0.1 port, one client
  process at a time, 1/2/4/8/16/32/64 tasks. Each opens one connection
  and sends its one-byte ID. Once all unique IDs arrive, sample the
  client's Linux /proc status and release the barrier with byte 255.
  No remote address option. One untimed four-client warmup per peer.
* Three sequential request/reply cycles per connection. The exact byte
  is ID + 64 × sequence. Check order and identity. The server awaits
  0, 10 or 50 ms per request (zero means immediate) and sends the byte
  XOR 165. Check each reply, then do 64 signed integer checksum updates
  per reply, starting at ID, with modulus 1000003. The largest multiply
  is below 31000100. The driver independently recomputes every result.
  Each ID must return once, and EOF must follow the final response.
* Six fresh processes per cell per peer, randomized cell order, each peer
  first exactly three times per cell. PRNG seed 85297. 126 batches per
  peer, 2286 tasks and 6858 timed exchanges. Six-second subprocess and
  server guard, three-second I/O budget per worker. A failed connect,
  timeout, wrong event, checksum or status fails the run. No retries.
* Batch rate uses client monotonic time from before spawning through
  join-all. Includes connecting, the barrier and checksums. Phase rate
  uses server barrier release through the last response drain. It omits
  final client receive, checksum and joins. Wall time includes process
  start, output and exit. No-work startup samples include Python wait
  polling. Single build observations cover different tool steps. Neither
  startup nor build samples support a speed conclusion.
* Latency covers one client send/receive plus validation and checksum
  after readiness. Pooled nearest-rank p50/p95/p99 over 18 × client count
  samples. At one client the upper quantiles both select the maximum.
  Closed-loop requests and the shared Python server limit interpretation.
  RSS, high-water RSS to date and OS thread count are snapshots before
  release, excluding the server. Threads that already exited are invisible.
  In particular R11's budgeted net_resolve uses a helper even for numeric
  loopback, with up to eight pending jobs and 2 ms polling. Rust uses a
  numeric SocketAddr. This difference can affect connection time and
  admission. No inference about the isolated cost of scheduling.
* Separate cancellation preflight with one task. After the barrier ack
  the server withholds all data. The client signals readiness for a
  receive and the parent waits 15 ms before cancellation. Runelle sets
  an atomic cancellation source and requires a null receive, net_end
  status 2, close, join and zero live vheap handles. Rust shuts down a
  cloned socket and expects EOF. Each emits exactly one cancelled outcome
  and the server requires EOF with zero payload requests. This checks
  externally visible cleanup, not identical cancellation mechanisms,
  an exact kernel wait instant, or races at every scheduler cut.

## Adapter for future runtime review

The review at 92959b8ba55b1279ab1fb0e4b85a6e8cbcc233e7 defines abstract
events only. Keep model traces and prototype numbers separate. When a
verified runtime exists, compile a checked-in client from that exact
interface and add it explicitly in build(). Do not accept arbitrary
commands or remote endpoints. Run a balanced two-peer session against
the matching installed baseline before any broader comparison.

The executable accepts no arguments for the no-work check, otherwise
PORT COUNT MODE as decimal integers. Mode 0 is the bounded protocol
above. Mode 1 is the single-task cancellation probe. Print total batch ns,
then one row per ascending ID of ID, checksum and three durations in ns
(whitespace separated). In mode 1 print only ID and −1 after batch ns.
Require one terminal outcome, every child joined, cancellation resource
release and no late writes. Use task-local deadlines and audited waits.
Calling the synchronous client on a single executor thread would block
the shared barrier. Add executor event traces separately to test
registration, wake, cancellation, cleanup and no resume after completion.
The current wire oracle cannot establish those internal properties.
