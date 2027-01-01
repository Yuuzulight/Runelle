# Exit 2 at loopback connection admission

Runtime handoff for #433 f202449619752f04938f724a7bdb8deec9827b70.
[Original diagnostic](task-results.json) frozen at
35c34ddc4ed7896758b8959108d274a97df5cb3e. The five process exits there
have no per-call telemetry. They remain failed and individually unattributed.
This [separate local reproduction](admission.json) establishes one concrete
cause with the same workload. No performance samples were collected.

## Fixed replay and results

The installed runelle2 check/build and normal executable match the frozen
SHA-256 identities. The same client.o, thread.o and installed runtime object
were linked separately with GNU ld --wrap for counters. No compiler,
runtime or client source was modified. The loopback server, handshake,
checksums, delay and EOF oracle are the original run.batch. Two blocks
replay all five failed shapes in their original order, reversing the
normal and traced executable order in block two. No failed cell is retried.

| Original shape in order | Block 1 normal / trace | Block 2 trace / normal |
|---|---|---|
| 32 clients, 50 ms | 0 / 0 | 0 / 0 |
| 32 clients, 0 ms | 0 / 0 | **2** / 0 |
| 32 clients, 50 ms | 0 / 0 | 0 / 0 |
| 64 clients, 10 ms | 0 / 0 | 0 / 0 |
| 64 clients, 50 ms | 0 / 0 | 0 / 0 |

The trace can perturb scheduling. One traced batch failed without
deliberate delay. All ten normal batches passed. The last two records
are separate controlled probes. Extending local getaddrinfo worker
lifetime by 50 ms before calling the real function gave 8 clients
exit 0 with 24 validated responses, then 16 clients exit 2 with two
null-dial events before process exit. Multiple in-flight workers can
log before the process terminates. This does not count every rejected
dial. The hold controls exercise contention only.

## Why the trace identifies the refusal

On this pinned Linux x64 object, the thread-local null result record
[1, 1, 0, 0] means one successful query allocation, one matching free
in the calling thread, zero pthread_attr_init attempts and zero TCP
connect calls. All three observed null events had this signature.
The ordinary trace calls through to the original functions unchanged.
Only the hold control adds a delay. No socket identifiers, addresses,
credentials or machine-specific paths are logged.

* [Worker lines 55–59](client.runelle#L55) start the 3000 ms network
  budget and call r6_tcp_connect for 127.0.0.1. The client.o relocation
  at 0x2a2 targets that call. After freeing the host, 0x2b4 checks the
  result and a zero takes 0x2be to 0xb, exit_group(2).
* [Runtime](../../../bootstrap/linux/x64/stage6/runtime-stage6-vheap.c#L3429)
  sends even numeric names through net_timed_query under a budget.
  In the installed runtime-stage6-vheap.o, net_resolve allocates via
  calloc(1,0x148) at 0x518b. Allocation succeeds, ruling out both the
  earlier budget check and allocation failure. Under net_lock 0x5220
  compares net_jobs to 7. At most 7 outstanding jobs permits reservation,
  increments the count and calls pthread_attr_init at 0x5289 even if
  pthread creation would later fail. The other branch releases the
  allocation via 0x5258 and returns null without trying pthread_attr_init.
  The matched caller-thread free without any start is decisive.
* net_open receives no address list, returns NET_INVALID, and net_install
  maps that to zero. The test fails before TCP connection, handshake,
  response delay or checksum. A separate socket or protocol failure
  would not give this signature. The successful controls do not prove
  every historical exit had the same cause.

## Runtime review request

Evaluate a bounded numeric-address path for canonical IPv4 and IPv6
literals that neither invokes name services nor consumes the detached
resolver quota. Preserve generation checks, cancellation, deadlines,
port and family handling, nonblocking connect and error mapping.
Keep actual hostname resolution bounded. Test with all eight jobs
occupied and a ninth numeric dial, plus cancellation and failure
cleanup. Do not increase the cap or silently retry calls. Keep this
separate from multiplexed socket readiness. A readiness-only change
does not address initial connection admission.

## Replay

Use the same trusted Linux x64 installed SDK as [TASKLOOP.md](TASKLOOP.md).
The script refuses mismatched object, client, compiler and workload
identities. It always records all planned calls before assessing the
controlled boundary. Scheduling-dependent outcomes may differ. A
successful diagnostic command indicates reproduction of the controlled
boundary only. It cannot turn the benchmark gate green.

```sh
p=tools/bench/local-concurrency
python3 -B "$p/admission.py" "$d/kit" "$d/fresh-admission.json"
objdump -dr -Mintel --no-show-raw-insn --disassemble=net_resolve "$d/kit/bin/runtime-stage6-vheap.o"
mkdir "$d/inspect"
src="$PWD/$p/client.runelle"
(cd "$d/inspect"
 cli="$d/kit/bin/runelle2"
 "$cli" build "$d/kit/stdlib/stage6/thread.runelle" --lib --emit-rmi thread.rmi -o thread.o
 "$cli" build "$src" --import-rmi thread.rmi --link-obj thread.o -o client.o --emit-exe "$d/inspect/client"
 sha256sum client.o thread.o client
 objdump -dr -Mintel --no-show-raw-insn client.o)
```
