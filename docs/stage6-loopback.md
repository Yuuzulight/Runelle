# Native Stage 6 loopback client

Use a trusted Linux x64 Stage 6 compiler built from this checkout, Python 3,
a C11 compiler, and the OpenSSL 3 CLI and development libraries.

```sh
python3 tests/stage6-loopback.py /path/to/stage6
```

The fixture compiles the actual Runelle client and the s6_ws and s6_crypto
standard library modules with their generated interfaces. It links the
native runtime with R6_OPENSSL enabled. Python provides the local peers,
temporary test CA, and independent protocol checks. Only the client child
receives the test trust settings. No system trust store changes are needed.

The client takes a one-letter mode and a decimal port. It connects only to
127.0.0.1. Each successful run completes one exchange and checks for live
vheap allocations before printing the status.

| Mode | Exchange | Success |
| --- | --- | --- |
| h | HTTP/1.1 GET / with explicit port, two-byte OK body and EOF | 200 |
| s | Same exchange with TLS certificate chain and IP SAN verification and clean TLS shutdown | 200 |
| w | Plain WebSocket upgrade, masked text frame, unmasked echo and close handshake | 101 |

The WebSocket client generates a fresh 16-byte challenge and independent
four-byte frame masks using OS randomness. It checks the exact server
accept value using the runtime OpenSSL helper before sending any frame.
The Python peer verifies masking, payload and close framing independently.

This is a fixed-wire example. It intentionally rejects alternate header
ordering, additional bytes, incomplete replies, short writes and fragmented
frames. It reads only up to the expected bytes plus an EOF check. There
are no redirects, arbitrary hosts, chunking, compression or retries.
The client shares one five-second network budget across connect, exchange and close. The harness separately enforces a ten-second process deadline. Exit codes are 1 for
arguments, 2 for connection or TLS setup, 3 for exchange or shutdown
failure and 4 for a live-handle check failure.

The seven refusal cases cover an untrusted issuer, a missing TLS close
notification, a short HTTP body, trailing bytes, a conflicting body length,
an invalid upgrade proof and an unexpected frame format.
