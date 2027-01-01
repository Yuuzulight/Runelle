# Installed async-v1 loopback comparison

[One public Linux job](https://github.com/Yuuzulight/Runelle/actions/runs/53169340747/job/164647645676)
at 2ef3d9a9d337a53470942d4fbe5eee64c3654a4f used the unchanged
85e76c7c8e90ff084c2fcd30844c3a408af514c8 compiler and runtime. The
[provider inventory](provider.json) records trusted-callback admission only.
No checked ownership or safety guarantee follows from this test.

[All cells and startup](table.md) · [Raw samples](samples.json) ·
[Exact tools](versions.txt) · [Resolved dependencies](Cargo.lock)

## Observations

On one four-vCPU Xeon Platinum 8573C Ubuntu runner, all three peers passed
126/126 timed batches each, 2,286 connections and 6,858 validated replies
per peer. Each passed one additional cancellation and one warmup.
The three clients were installed Runelle stage 6 with frame-owned numeric
dials (owned), Go 1.26.11 goroutines with default scheduler, and
Rust 1.100.1 with Tokio 1.43.0 current-thread release and overflow checks.

Runelle had lower batch time in 125/126 pairs versus Go and 87/126 versus
Tokio. Against Tokio those counts were 24, 30 and 33 of 42 for increasing
delays. Tokio led median batch rate at 8, 16 and 64 clients with zero delay,
4 clients with 10 ms delay and 16 clients with 50 ms delay. At 64 clients
with zero delay, Tokio led by 0.94% despite losing four of six individual
pairs. Treat small differences as unresolved. Go used 5–7 observed threads,
the others one. Different schedulers, allocation, dialing and socket
implementations all contribute. The server, timer granularity, process
setup and contention also matter. This measures short local sessions,
with no evidence about production load or steady-state Internet services.

At one client and zero delay the pooled p99 was 222.2 µs for Runelle,
112.1 for Go and 74.1 for Tokio. This is the maximum of only 18 samples.
Runelle also had higher p99 than Tokio in six other cells. At 64 clients
and 50 ms the respective values were 51.529, 52.883 and 51.882 ms.
Program startup is measured separately via no-argument invocations.

## Protocol and boundaries

The server and owned client match the hashes in
[the dial receipt](../../../tests/async-v1/dial-pairs.json). They come from
35c34ddc4ed7896758b8959108d274a97df5cb3e with the checked-in
[owned patch](../../../tests/async-v1/owned.patch) on the client.
Earlier dial and wake reports, the five failed OS-thread samples in
[the diagnostic](https://github.com/Yuuzulight/Runelle/blob/35c34ddc4ed7896758b8959108d274a97df5cb3e/tools/bench/local-concurrency/task-results.json)
and their original selection limits remain separate. No retries or dropped
pairs in this run.

* Seed 85297, all six peer permutations once per cell, shuffled cells
  per round. Each fresh process connects 1/2/4/8/16/32/64 clients to the
  same Python asyncio server on 127.0.0.1. Each sends a unique ID and waits
  for the common 255 acknowledgement. Three ordered one-byte requests
  follow, ID plus 0, 64 and 128. The server delays each reply by 0, 10 or
  50 ms, then returns the request XOR 165. Every reader checks values.
* Compute control starts at ID and performs 64 serial updates per reply,
  (31 × sum + reply + j) mod 1000003 for j from 0 through 63. This stays
  below signed 32-bit limits. The server harness checks every ID and final
  checksum and requires EOF. Each peer performs 438,912 timed updates.
  Compute is included in request latency, with no CPU-only speed claim.
* Separate cancellation after acknowledgement, withheld data and a 15 ms
  timer requires one terminal -1 and EOF with no payload. Runelle cancels
  the group, Go closes the socket and requires ErrClosed, Tokio aborts
  and joins the task. This tests the same external outcome. Deadline
  origins and the internal cancellation mechanisms differ.
* Batch starts before creating tasks and covers connections, work and
  completion before output. Runelle creates the loop inside this interval,
  Tokio creates and drops the executor, Go initializes its process runtime
  before main. CLI compilation is outside all timings. Wall time includes
  spawning and collecting stdout. Phase uses server release through last
  response send, excluding final client work. Pooled nearest-rank latency
  includes request readiness, response and checksum. Linux process RSS
  and threads are snapshots before barrier release, not peaks.
* Provisioning fetched packages first. The job created a fresh network
  namespace, brought up only lo and dropped privileges before offline
  builds and measurements. The inherited sysfs mount in samples.json lists
  host devices too. It cannot attest to namespace routes. The evidence is
  the successful unshare step, numeric loopback-only clients and server
  peer checks. No packet capture was taken.

## Reproduce from this evidence checkout

Use Linux x64, Python 3.12, Node 22, GCC, Go and Cargo/Rust as recorded.
Use an empty working directory outside the checkout for generated files.
The [one-shot workflow](hosted.yml) generated the lock during provisioning. Replay
uses the archived lock. Run at repository root with a trusted checkout.

```bash
p=tools/bench/scheduler-peers
work=$(mktemp -d)
python3 -B "$p/audit.py" > "$work/table.md"
cmp "$work/table.md" "$p/table.md"
cargo fetch --locked --target x86_64-unknown-linux-gnu --manifest-path "$p/Cargo.toml"
bash "$p/install.sh" "$work"
# In a disposable Linux runner with permission to create a network namespace
sudo -n unshare --net -- bash -ec '
  ip link set lo up
  ip -brief link
  exec setpriv --reuid="$1" --regid="$2" --clear-groups --no-new-privs env -i HOME="$3" PATH="$4" LC_ALL=C bash "$5/offline.sh" "$6"
' isolated "$(id -u)" "$(id -g)" "$HOME" "$PATH" "$p" "$work"
```

Fresh results go to $work/samples.json. Keep the original receipt intact.
For a new audit copy the checkout to a separate scratch tree and replace
only samples.json, versions.txt and provider.json there from $work,
$work and $work/sdk/async-v1 respectively. The original samples SHA-256
matches the job log at 9b8e9d5a01f84a638ba5c3c12b869bdcf8cf70304e0ecd137bde88e21c0d2504.
Artifact 18414205441 had ZIP SHA-256
a584787bbf06632299bace410692541275e359877dd4411bf705c0998a85fc52.
