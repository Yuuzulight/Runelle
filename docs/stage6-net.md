# Stage-6 blocking socket ABI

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
consuming another reader’s readiness. An interrupted call can return
failure. No automatic retries occur.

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
