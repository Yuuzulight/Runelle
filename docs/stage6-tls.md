# Stage 6 native TLS client

Build the Stage 6 C runtime with `-DR6_OPENSSL` and link OpenSSL 3
(`-lssl -lcrypto`, or `/DR6_OPENSSL` and the corresponding Windows import
libraries). Use maintained OpenSSL packages and a trusted deployment
environment. The runtime loads OpenSSL's default verification paths.
Install a current CA bundle where OpenSSL can find it, or configure
`SSL_CERT_FILE` and `SSL_CERT_DIR` in the trusted host environment.
Do not assume Windows or macOS system roots are automatically available.
Builds without this option keep the same C symbols and always return
failure. They never open a plaintext connection as a fallback.

The client requires TLS 1.2 or later, a trusted certificate chain and
a matching subject alternative name. DNS names use SNI and do not fall
back to the subject common name. IP literals require an IP SAN. The ABI
has no switches to suppress verification.

| C function | Contract |
| --- | --- |
| `uint64_t r6_tls_connect(uint64_t host, int64_t port)` | Vheap ASCII DNS name or unbracketed IP literal, port 1–65535. Returns an opaque verified connection, zero on failure. |
| `uint64_t r6_tls_read(uint64_t connection, int64_t limit)` | Read up to 1–1048576 bytes. Returns a new vheap buffer, empty on authenticated EOF, zero on error including truncated TLS. Free each returned buffer with `r6_free`. |
| `int64_t r6_tls_write(uint64_t connection, uint64_t data)` | Send a snapshot of the caller's vheap bytes, at most 1048576 per call. Returns byte count or −1. |
| `int64_t r6_tls_close(uint64_t connection)` | Send close notification on a healthy connection and release resources. Returns zero on success or −1 on error. Does not wait for a reciprocal notification. |

Serialize calls on each connection. A busy handle refuses a concurrent
operation, including close. Close every connection after use, including
after a transport failure. A failed TLS transfer disables further transfers.
A failed write could have delivered a prefix. Callers must avoid blindly
replaying it. No raw descriptor or library pointer crosses the boundary.

DNS and TCP connection setup block according to OS policy. Socket send
and receive calls during TLS use ten-second inactivity timeouts. There
is no overall deadline. The normal runtime main ignores SIGPIPE on POSIX.
Embedders using R6_NO_MAIN must provide equivalent signal handling.

Run `python3 tests/stage6-tls.py` with Python 3, OpenSSL 3 CLI, headers
and libraries, and a GCC/Clang-compatible compiler. This builds the real
runtime entry point both ways, creates disposable local authorities,
and tests binary transfer, SNI, DNS and IP matching, unknown roots,
truncation, shutdown and stale handles on loopback.
