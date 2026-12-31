# Zero-Node Native Runelle Toolchain (LSP 3.17 & Ed25519 Registry)

Runelle's end-user developer toolchain runs natively with zero Node.js, zero Rust, and zero GNU `as` dependencies. Both servers are written in pure Stage-4 Runelle, compiled via `rc4opt_3`, and link only against `libc.so.6` with a non-executable stack (`GNU_STACK RW`).

## Binaries & Build Commands

### 1. Native LSP 3.17 Stdio Server (`runelle-lsp`)

Source: `bootstrap/linux/x64/stage4/runelle-lsp.runelle`

```sh
cat stdlib/stage4/mem.runelle \
    stdlib/stage4/vec.runelle \
    stdlib/stage4/str.runelle \
    stdlib/stage4/hashmap.runelle \
    stdlib/stage4/io.runelle \
    stdlib/stage4/buf.runelle \
    stdlib/stage4/path.runelle \
    stdlib/stage4/json_dom.runelle \
    bootstrap/linux/x64/stage4/runelle-lsp.runelle \
  | ./rc4opt_3 > runelle-lsp.o
cc runtime-stage4.o runelle-lsp.o -Wl,-z,noexecstack -o runelle-lsp
```

Flags:
- `--stdlib-dir <dir>`: path to the `stdlib/` root (otherwise auto-detected from `RUNELLE_STDLIB_DIR`, `RUNELLE_HOME`, `initialize.rootUri`, cwd, or `argv[0]` parent directories).

Capabilities:
- `Content-Length` framed JSON-RPC 2.0 over stdio (`initialize`, `initialized`, `shutdown`, `exit`, `textDocument/didOpen`, `didChange` full + incremental, `didSave`, `didClose`).
- Live Standard & Spell diagnostics: syntax checks, unmatched delimiters (`()`, `{}`, `[]`), unterminated strings and block comments, undefined call targets, and missing module exports.
- Built-in native static capability & fault verifier (`//@needs`, `//@invokes`, `//@pure`, `//@still`, `//@fails`, `//@faults`) with transitive call-graph propagation across open files and dynamically loaded `stdlib/stage4/*.runelle` & `stdlib/*.runelle` modules.
- `textDocument/completion` (Standard + Spell keywords, document symbols, dynamically loaded stdlib exports, and `//@` pragmas/capabilities).
- `textDocument/hover` (signatures, inferred capabilities, and inferred faults).
- `textDocument/definition`, `textDocument/documentSymbol`, and deterministic idempotent 2-space `textDocument/formatting`.
- `textDocument/codeAction` Quick Fixes inserting missing `//@needs <cap>` / `//@invokes <cap>` / `//@fails <fault>`, appending to existing pragmas, or replacing `//@pure` / `//@still`.

#### VS Code Integration

`editors/vscode/package.json` exposes an optional setting:

```json
{
  "runelle.lsp.nativeBinaryPath": "/path/to/runelle-lsp"
}
```

When empty (the default), VS Code continues to launch `runelle.lsp.serverPath` (`tools/lsp/runelle-lsp.js`) so all existing workflows remain unchanged. When set, VS Code launches the native binary directly over stdio without Node.js.

### 2. Native Signed Ed25519 Package Registry (`runelle-registry`)

Source: `bootstrap/linux/x64/stage4/runelle-registry.runelle`

```sh
cat stdlib/stage4/vec.runelle \
    stdlib/stage4/str.runelle \
    stdlib/stage4/hashmap.runelle \
    stdlib/stage4/io.runelle \
    stdlib/stage4/buf.runelle \
    stdlib/stage4/hash.runelle \
    stdlib/stage4/event_loop.runelle \
    stdlib/stage4/json_dom.runelle \
    bootstrap/linux/x64/stage4/runelle-registry.runelle \
  | ./rc4opt_3 > runelle-registry.o
cc runtime-stage4.o runtime-stage4-eventloop.o runelle-registry.o -Wl,-z,noexecstack -o runelle-registry
```

Flags (matching `tools/registry/registry-server.js`):
- `--data <dir>`: registry storage directory (`blobs/<sha256>.json` and `index.json`, format-compatible with `tools/registry/registry-server.js`).
- `--host <addr>`: host printed in the `LISTENING http://<host>:<port>` banner (default `127.0.0.1`; `r4_ev_tcp_listen` binds loopback).
- `--port <port>`: TCP port (`0` selects an ephemeral loopback port; default `8787`).
- `--require-signature`: reject unsigned publishes and yanks with `401 signature_required`.
- `--trusted-key <pub.pem>`: restrict publishes and yanks to trusted Ed25519 SPKI public keys (`403 untrusted_key` otherwise).

HTTP/1.1 API (non-blocking `epoll` / `kqueue` / `WSAPoll`):
- `GET /v1/health` (alias `GET /health`): registry health, counts, and signature mode.
- `GET /v1/index` (alias `GET /v1/packages`): sorted package summaries.
- `GET /v1/search?q=<query>`: case-insensitive substring search over name, description, and keywords.
- `GET /v1/packages/<name>`: package metadata, owner key ID, `latest` (excluding yanked versions), and numeric SemVer 2.0 sorted version map.
- `GET /v1/packages/<name>/<version>/archive`: raw content-addressed bundle JSON with `X-Runelle-SHA256`, `X-Runelle-Yanked`, and optional `X-Runelle-Signature`, `X-Runelle-Public-Key`, and `X-Runelle-Key-Id` headers.
- `PUT /v1/packages/<name>/<version>`: accepts raw bundle JSON with headers or `{ archive, sha256, signature?, publicKey?, description?, keywords? }` envelope; validates SHA-256, canonical bundle invariants, immutability (`409`), Ed25519 signature (`403`), owner pinning (`403`), and trusted keys (`403`).
- `POST /v1/packages/<name>/<version>/yank`: signed `yank:<name>@<version>` / `unyank:<name>@<version>` verification and index update.

Cryptography (100% pure Runelle, overflow-free `Int32` arithmetic):
- FIPS 180-4 SHA-256 (via `stdlib/stage4/hash.runelle`) for content addressing and `keyId = sha256(spki_der).slice(0, 16)`.
- FIPS 180-4 SHA-512 over `(hi, lo)` `Int32` pairs.
- Strict RFC 8032 Section 5.1.7 Ed25519 verifier over `GF(2^255 - 19)` using 32 x 8-bit limbs (eliminating signed `Int32` overflow traps) with canonical `S < L`, canonical `y < p`, and negative-zero rejection. Accepts both PEM and base64-encoded 44-byte SPKI DER public keys.

## Operational Notes

- `runtime-stage4.c` exposes `r4_file_write` without `fsync`/`rename`, so `runelle-registry` writes blobs and `index.json` directly rather than temp-plus-rename.
- `runtime-stage4.c` does not expose a UTC wall-clock syscall, so `publishedAt` uses `"1970-01-01T00:00:00.000Z"`.
- Maximum HTTP request body size is 8 MiB (`REG_MAX_BODY_BYTES`).
- On Linux x86-64, both binaries report `NEEDED: [libc.so.6]` only and `GNU_STACK RW`.

## Verification

```sh
node --test tests/zero-node-toolchain.test.js
node --test tools/lsp/*.test.js tests/lsp-stage4.test.js tests/package-registry.test.js
```

Measured on Linux x86-64 (compiled via `rc4opt_3` with poisoned `node`/`rustc`/`as` shims):
- `runelle-lsp`: 142,784 B; `initialize` (parsing all 31 stdlib modules) ~42 ms; typical `didOpen`/`didChange`/completion/hover/definition/formatting/codeAction requests ~0.6–1.3 ms (`< 25 ms`).
- `runelle-registry`: 144,776 B; Ed25519 verification ~175–200 ms/call (32 x 8-bit overflow-free limbs); 100% interop with Node `crypto` Ed25519 keys and `tools/registry/registry-cli.js`.
