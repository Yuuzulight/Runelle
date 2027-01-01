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

Each unscoped TLS call has a ten-second budget, including DNS and
connection attempts during setup. For a whole exchange use the
[thread-local network scope](stage6-net.md) before connecting. Its remaining
time applies across successive OpenSSL operations, including retries for
either read or write readiness. An interrupted transfer poisons the stream.
Close releases resources even when notification fails or time has run out. The normal runtime main ignores SIGPIPE on POSIX.
Embedders using R6_NO_MAIN must provide equivalent signal handling.

## Loopback verification

Use Python 3 with its SSL module and an existing OpenSSL 3 development
installation including the CLI. The driver compiles the native entry point
both with and without TLS in a temporary directory. Disposable local
authorities exercise binary transfer, SNI, DNS and IP matching, unknown
roots, truncation, shutdown, stale handles, a stalled handshake, cumulative
slow reads and cancellation from another thread. Missing tools fail the run.

| Native host | Setup and command |
| --- | --- |
| Linux x64 or arm64 | Put the OpenSSL 3 CLI and C compiler on PATH and make the OpenSSL headers and libraries available to the compiler (Ubuntu packages `openssl` and `libssl-dev`). Run `python3 tests/stage6-tls.py`. |
| macOS arm64 | Use Apple Clang and an installed Homebrew `openssl@3`. Run `python3 tests/stage6-tls.py`. The driver uses `brew --prefix openssl@3` to select the CLI, headers and libraries together. |
| Windows x64 | In the MSVC x64 developer prompt run `python tests/stage6-tls.py`. The driver looks under `%ProgramFiles%\OpenSSL` and `%ProgramFiles%\OpenSSL-Win64` for `bin\openssl.exe`, its DLLs, headers in `include` and `libssl.lib` and `libcrypto.lib` in `lib\VC\x64\MD` or `lib`. |

Set `OPENSSL_ROOT_DIR` to override discovery with the installation prefix.
On Unix, `CC` selects the compiler. The driver prepends the selected bin
directory to its own PATH so the Windows client can load matching DLLs.
