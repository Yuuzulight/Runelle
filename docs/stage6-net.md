# Stage-6 synchronous socket ABI

The C runtime uses operating system sockets, the system resolver and
poll or WSAPoll. Windows clients link ws2_32. These calls require host
network access. Tests use only loopback. TCP and UDP are plaintext.
Use the verified TLS interface for authenticated encrypted streams.

All ABI values occupy 64 bits. Host names, numeric addresses and payloads
are borrowed vheap byte handles. Host strings must be nonempty without
embedded NUL. Name resolution follows system order, including IPv4 and
IPv6. Use numeric loopback hosts for local-only bindings. Ports must be
1–65535 except that bind/listen accept zero for an ephemeral port.

| Call | Result |
|---|---|
| r6_dns_lookup(host) | First numeric address as vheap bytes |
| r6_tcp_listen(host, port) | Listening socket, backlog 64 |
| r6_tcp_connect(host, port) | Connected TCP socket |
| r6_tcp_accept(listener) | New connected TCP socket |
| r6_tcp_send(socket, data) | One send of at most 1 MiB, returning bytes accepted. Handle partial writes in the caller |
| r6_tcp_recv(socket, limit) | Up to limit bytes. An empty allocation denotes orderly EOF |
| r6_udp_bind(host, port) | UDP socket |
| r6_udp_send(socket, host, port, data) | One datagram, at most 65507 bytes, returning bytes accepted |
| r6_udp_recv(socket, limit) | One complete datagram, including empty. Oversized datagrams are consumed and rejected |
| r6_udp_peer_host(socket), r6_udp_peer_port(socket) | Numeric address bytes and port of the last successful receive. Serialize receives and peer queries per socket |
| r6_net_port(socket) | Local port |
| r6_net_poll(socket, events, timeout_ms) | Readiness mask. Request read 1, write 2, or both. Additional results include hangup 4 and error 8. Zero means timeout |
| r6_net_close(socket) | Zero on successful close |

Socket and vheap results are unsigned handles with zero indicating
failure. Other results and arguments are signed integers with −1 indicating
failure. Receive limits are 1–16777216. Poll timeouts are 0–INT_MAX ms.
Readiness is advisory. Resolver calls, connect and socket I/O can block.
Check poll for errors before testing bits. Serialize readers to avoid
consuming another reader’s readiness. Readiness waits may resume after an interrupt. The runtime never replays
a completed or partially completed application send.

## One deadline for a request

Call `int64_t r6_net_begin(int64_t timeout_ms, uint64_t cancel)` on the
calling thread before DNS or connecting. It accepts 1–86400000 ms and
zero or a live Runelle atomic. Success returns zero. Invalid arguments and
nested scopes return −1 without disturbing an existing scope. Pair every
successful begin with exactly one `int64_t r6_net_end(void)` on the same
thread, including all error paths. It returns 0 for budget remaining,
1 for timeout, 2 for cancellation or −1 for no scope. An operation may
still fail for other reasons while the budget has time left. Check both
its own result and the final status. Errors do not print peer or trust data.

The deadline uses monotonic elapsed time across DNS, all connection
attempts, accept, poll, UDP, TCP and TLS operations. Within a scope,
ordinary poll timeout returns zero while scope expiration returns −1.
Set the atomic to a nonzero value and leave it set until end. A pre-set or
subsequently freed atomic cancels too. Cancellation is sticky once observed.
Socket waits sample a supplied flag at most every 10 ms, plus scheduling
delay. Cancellation never closes someone else's handle. Always close your
own sockets and TLS handles, including after timeout. The current thread
can start another scope after end. Scopes do not propagate to other threads.

Scoped host names are limited to 253 bytes. Up to eight concurrent
resolver workers can use private copies. If the OS resolver outlives the
deadline the caller returns failure and the worker discards its own answer
when the OS returns. Saturation refuses new scoped lookups. Do not unload an
embedding runtime while its workers remain active. There is no asynchronous
preemption of CPU work, local trust-store I/O or OS scheduling. Unscoped
plaintext calls retain synchronous waits with no implicit overall limit.

Run `python3 tests/stage6-io.py` for scoped TCP, UDP and poll controls.
On Linux this also runs a synthetic stalled resolver using a link-time
wrapper, checking capacity refusal and late cleanup without network access.

Free each returned byte handle with r6_free. Close socket tokens explicitly.
The socket pool reserves handle kind 1 (tag 0x81), with 1024 slots and
nonwrapping generations. A close during a pinned operation fails without
closing. Finish operations before closing. A stale or wrong-kind socket
cannot operate on a reused descriptor. Invalid vheap inputs retain the
ordinary runtime trap semantics.

Run from the repository root on Linux with assertions enabled.

```sh
cc -std=c11 -Wall -Wextra -Wpedantic -Werror -O2 tests/stage6-net.c -o /tmp/r6-net
/tmp/r6-net
```
