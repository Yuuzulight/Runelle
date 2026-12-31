# Runelle Stage-4 Portable Multi-OS Agent Runtime

Additive pure-C11 companion runtime implementing the complete 38-symbol Stage-4 agent, networking, TLS, subprocess, IEEE-754 `f64`, and deterministic Virtual-I/O surface across Linux (x64 & ARM64), macOS (ARM64 & x64), and Windows x64 (MSVC).

Existing `runtime-stage4.c`, `runtime-stage4-portable.c`, `runtime-stage4-agent.c`, `stdlib/*.runelle`, `SPEC_1_0.md`, `compiler/cuda-add/`, and `tools/macos/SHA256SUMS` (73/73) remain untouched.

## Files

- `bootstrap/linux/x64/stage4/runtime-stage4-agent-portable.c` — portable C11 implementation of all 38 `r4_*` agent symbols.
- `tools/ci/stage4-agent-cross-verify.js` — cross-OS object emitter, validator, native linker, and real-protocol verifier (`--emit-bundle`, `--verify-bundle`, `--target`, `--compile-only`).
- `tests/stage4-portable-agent.test.js` — cross-OS safe `node:test` verification suite.

## Platform Backends

| Subsystem | Linux (x64 / ARM64) | macOS (ARM64 / x64) | Windows x64 (MSVC) |
| --- | --- | --- | --- |
| TCP & Polling | POSIX sockets + `poll()` + `MSG_NOSIGNAL` + `FD_CLOEXEC` | POSIX sockets + `poll()` + `SO_NOSIGPIPE` + `FD_CLOEXEC` | WinSock2 (`ws2_32.lib`) + `ioctlsocket(FIONBIO)` + `select()` connect wait + `WSAPoll` |
| TLS 1.2 / 1.3 | `dlopen("libssl.so.3")` (fallback `"libssl.so"`) + `libcrypto.so.3` | `dlopen` probing Homebrew/local/system OpenSSL 3 dylibs (fails closed gracefully if absent) | Native Schannel SSPI (`secur32.lib`) + exclusive CryptoAPI PEM CA chain & hostname check (`crypt32.lib`) |
| Subprocess Pipes | `pipe()` + `fork()` + `execvp()` + `waitpid()` + `SIGKILL` | `pipe()` + `fork()` + `execvp()` + `waitpid()` + `SIGKILL` | `CreatePipe` + `CreateProcessA` (argv quoting) + `PeekNamedPipe` + `ReadFile`/`WriteFile` + `WaitForSingleObject`/`TerminateProcess` |
| IEEE-754 `f64` | Generation-checked slot table + libm-free Newton-Raphson `sqrt` | Same (zero `libm` dependency) | Same (zero `libm` dependency) |
| Virtual-I/O | In-memory files, virtual clock, mock HTTP table | Same | Same |

On Linux x64, binaries linked with `runtime-stage4-portable.o` + `runtime-stage4-agent-portable.o` require **only** `NEEDED: [libc.so.6]` (no `-lssl`, no `-lcrypto`, no `-lm`) and keep `GNU_STACK RW`.

## Exported Surface (38 Symbols)

All interop with `runtime-stage4-portable.c` / `runtime-stage4.c` goes strictly through public `r4_alloc`, `r4_free`, `r4_len`, `r4_get8`, `r4_set8`, `r4_get32`, `r4_set32`, and `r4_clock_ms`.

- **Network (`1..1024`):** `r4_net_connect`, `r4_net_send`, `r4_net_recv`, `r4_net_close`
- **TLS (`1025..2048`):** `r4_tls_connect`, `r4_tls_send`, `r4_tls_recv`, `r4_tls_close`, `r4_tls_version`
- **Subprocess (`2049..3072`):** `r4_proc_spawn`, `r4_proc_write`, `r4_proc_close_stdin`, `r4_proc_read`, `r4_proc_read_err`, `r4_proc_wait`, `r4_proc_kill`
- **Poll:** `r4_poll_readable` (supports TCP sockets, TLS sessions honoring buffered plaintext, and subprocess stdout)
- **Checked IEEE-754 `f64`:** `r4_f64_from_i32`, `r4_f64_parse`, `r4_f64_to_str`, `r4_f64_add`, `r4_f64_sub`, `r4_f64_mul`, `r4_f64_div`, `r4_f64_sqrt`, `r4_f64_cmp`, `r4_f64_is_finite`, `r4_f64_free`
- **Deterministic Virtual-I/O:** `r4_vsys_enable`, `r4_vsys_is_enabled`, `r4_vsys_put_file`, `r4_vsys_get_file`, `r4_vsys_set_clock_ms`, `r4_vsys_advance_clock_ms`, `r4_vsys_clock_ms`, `r4_vsys_put_http`, `r4_vsys_get_http`, `r4_vsys_reset`

Deterministic traps match Stage-4 runtime conventions:
- **Exit `2`:** invalid/freed/double-freed handles, negative lengths/timeouts/decimals/virtual clocks.
- **Exit `3`:** NaN/Inf on checked `f64` ops, division by `0.0`, `sqrt` of negative values, virtual clock `Int32` overflow, or OOM.

## Windows Schannel Verification Notes

- Uses `SCH_CRED_MANUAL_CRED_VALIDATION` during the TLS 1.2/1.3 handshake so custom PEM CA bundles work identically to OpenSSL `ca_file`, while still verifying the server's handshake signature.
- Immediately after handshake, `verify_mode=1` decodes PEM certificates via `CryptStringToBinaryA`, loads them into an in-memory `HCERTSTORE` attached as `hExclusiveRoot` on a custom `CERT_CHAIN_ENGINE_CONFIG`, and validates both chain trust and DNS/IP-SAN hostname via `CertGetCertificateChain` + `CertVerifyCertificateChainPolicy(CERT_CHAIN_POLICY_SSL)` before returning a handle or sending application data.
- Invalid CA files, untrusted roots, and mismatched SNI hostnames fail closed (`-1`).

## Build & Verify

```sh
# Linux / macOS strict compile checks
gcc   -std=c11 -O2 -Wall -Wextra -Werror -c bootstrap/linux/x64/stage4/runtime-stage4-agent-portable.c -o /tmp/rt_agent_gcc.o
clang -std=c11 -O2 -Wall -Wextra -Werror -c bootstrap/linux/x64/stage4/runtime-stage4-agent-portable.c -o /tmp/rt_agent_clang.o

# Windows MSVC strict compile check (Developer Command Prompt)
cl.exe /nologo /std:c11 /W4 /WX /O2 /c bootstrap\linux\x64\stage4\runtime-stage4-agent-portable.c

# End-to-end verification (6 real-protocol workloads)
node tools/ci/stage4-agent-cross-verify.js --target linux-x64

# Cross-OS bundle emit on Linux x64 and native verification on target OS
node tools/ci/stage4-agent-cross-verify.js --emit-bundle /tmp/s4a-bundle
node tools/ci/stage4-agent-cross-verify.js --verify-bundle /tmp/s4a-bundle --target <linux-x64|win64-coff|arm64-macho|arm64-elf>

# Test suite
node --test --test-concurrency=1 tests/stage4-portable-agent.test.js
sha256sum --quiet -c tools/macos/SHA256SUMS
```
