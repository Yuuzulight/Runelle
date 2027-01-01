# Stage 6 native I/O ABI

The standalone C source remains directly compilable as one translation unit.
Linux x64 and ARM64 use glibc 2.34+, Apple Silicon uses libSystem, and
Windows x64 MSVC uses Winsock and BCrypt via pragma linkage. TLS additionally
requires OpenSSL 3 at build time and a configured trust store at runtime.

Use these symbols only from trusted native programs. Imports grant the process's
real OS privileges. The runtime does not sandbox paths, libraries, children or
network addresses. No compiler keyword or package manifest change is required.

Use Stage 6 extern declarations as in [the smoke program](../tests/stage6-io.runelle).
Byte inputs are borrowed Handle values. Owned byte outputs require r6_free.
Creation and byte-producing operations return zero on operational failure.
Invalid vheap inputs retain the existing safety trap. Resource handles are
opaque, generation checked and require the matching close, never r6_free.
Streams, TLS and libraries share 1024 slots and refuse concurrent operations
on the same resource. Sockets use a separate pool. Check failure before use.

- [Timed capture and cancellation](stage6-process.md)
- [Trusted scalar library ABI](stage6-pair.md)
- [Local HTTP, HTTPS and WebSocket client](stage6-loopback.md)
- [Directories, file streams and mapped snapshots](stage6-files.md)
- [TCP, UDP, DNS and polling](stage6-net.md)
- [TLS client and verification policy](stage6-tls.md)

| Signature | Contract |
|---|---|
| r6_random_bytes(n: i64) → Handle | 0 through 16777216 bytes via getrandom, arc4random_buf or BCryptGenRandom. No weak fallback. |
| r6_spawn_capture(argv: Handle) → Handle | Synchronous, same NUL-separated argument convention as r6_spawn_wait. Use a trusted absolute executable path. No shell. Null stdin, inherited environment. |
| r6_dlopen(path: Handle) → Handle | Absolute trusted library path only. Loading can run native constructors. Windows uses UTF-8 drive paths and limits dependency search to DLL directory and System32. POSIX uses immediate local binding. |
| r6_dl_has(lib: Handle, symbol: Handle) → i64 | Symbol present 1, absent 0, invalid request −1. No function pointers or arbitrary invocation ABI. |
| r6_dlclose(lib: Handle) → i64 | Consume and unload. Success 0, failure −1. |

Capture returns two little-endian 64-bit words (low eight bits of exit status,
stdout length), then stdout followed by stderr. Both pipes drain concurrently.
Each stream is capped at 1 MiB. Excess output terminates the direct child
and discards the entire result. Spawn, pipe and abnormal POSIX termination
errors return zero. The default deadline is 60 seconds.
Use r6_spawn_capture_timed for shorter deadlines and cancellation. Windows uses the existing ANSI
command-line encoding and quoting.

## Verification

Run `python3 tests/stage6-io.py` with cc or an MSVC Developer Command Prompt.
Run `python3 tests/stage6-tls.py` with OpenSSL 3 and a compatible C toolchain.
On Linux x64, set RC6 to the trusted bootstrapped Stage 6 compiler and run
from the repository root. Expect 32 and exit zero.

```sh
set -eu
d=$(mktemp -d)
"$RC6" tests/stage6-io.runelle -o "$d/io.o"
cc -std=c11 -O2 -no-pie "$d/io.o" bootstrap/linux/x64/stage6/runtime-stage6-vheap.c -o "$d/io"
"$d/io"
```
