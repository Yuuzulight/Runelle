# Runelle Stage-4 Standalone Multi-Agent Systems Blueprint

A standalone architectural blueprint for building deterministic, capability-sandboxed, native multi-agent AI ecosystems in pure Stage-4 Runelle. Every layer builds strictly on `Yuuzulight/Runelle` runtime primitives and `stdlib/stage4/*.runelle` modules with zero external package managers and zero host-runtime coupling.

---

## 1. Layered Module Layout

A production multi-agent system separates pure domain logic, sandboxed tool execution, network/protocol transport, durable state, and hardware offload into explicit layers:

```text
app/
  supervisor.runelle          // Main orchestrator: event loop, pool lifecycle, shutdown, metrics
  router.runelle              // JSON-RPC 2.0 / HTTP / SSE dispatch & session correlation
  policy.runelle              // Pure capability & argument validation (//@pure)
  workers/
    scalar_tasks.runelle      // Worker-pool safe scalar kernels (sync/thread only)
  tools/
    kv_store.runelle          // Durable RKV1 SHA-256 WAL state engine
    text_search.runelle       // Zero-allocation fixed-string / log scanners
    tensor_cpu.runelle        // Checked Q16.16 fixed-point inference & verification digests
    gpu_kernels.runelle       // @gpu kernel declarations compiled via runellec-ptx
  protocol/
    mcp_adapter.runelle       // Wraps stdlib/stage4/mcp.runelle (stdio + HTTP transports)
    llm_stream.runelle        // Wraps stdlib/stage4/http.runelle (HTTPS TLS 1.3 + SSE [DONE])
    browser_cdp.runelle       // Wraps stdlib/stage4/cdp.runelle + ws.runelle + html.runelle
```

### Runtime Companion Linking Matrix

| Binary Profile | Linked Runtime Objects | Dynamic `NEEDED` (Linux x64) | Use Case |
| --- | --- | --- | --- |
| Minimal CLI / Tensor | `runtime-stage4.o` | `libc.so.6` | `rgrep`, `rjq`, `rkv`, `rtensor_cli`, `runellec-ptx` |
| Network / TLS / MCP Client | `runtime-stage4.o` + `runtime-stage4-agent-portable.o` | `libc.so.6` (OpenSSL 3 loaded via `dlopen`) | HTTPS SSE clients, WebSocket/CDP agents, subprocess MCP hosts |
| Concurrent Daemon + Tools | `runtime-stage4.o` + `runtime-stage4-agent-portable.o` + `runtime-stage4-concurrency.o` | `libc.so.6` (glibc 2.34+ pthreads) | `rmcp_daemon`, multi-worker local supervisors |

All Linux x86-64 binaries retain non-executable stack (`GNU_STACK RW`) and carry zero `-lssl`, `-lcrypto`, `-lm`, or `-lpthread` link-time dependencies.

---

## 2. Capability Sandboxing (`//@needs`, `//@pure`, `//@fails`)

Every compilation unit and exported helper declares its exact static authority using comment pragmas recognized by `tools/verify/effect-check.js` and ignored as comments by `rc4_3` / `rc4opt_3`:

| Standard Pragma | Spell Alias | Contract |
| --- | --- | --- |
| `//@pure` | `//@still` | Zero capability FFI allowed; transitive call into any capability fails closed. |
| `//@needs c1, c2` | `//@invokes c1, c2` | Exact allowlist from `{clock, env, fs, heap, io, media, net, proc, thread}`. |
| `//@fails f1, f2` | `//@faults f1, f2` | Exact deterministic trap set from `{abort, bounds, div0, geis, io, overflow}`. |

Recommended sandboxing boundaries for multi-agent daemons:
- **Decision / Policy / Math modules** (`policy.runelle`, `tensor_cpu.runelle` inner ops, `worker_mix_step`): annotate `//@pure` (or `//@still`) so prompt parsing, scoring, and routing logic can never touch `fs`, `net`, `proc`, or `env`.
- **Tool handlers**: grant only the minimum capability per tool (`kv_get`: `heap`; `kv_set`: `fs, heap`; `worker_checksum`: `heap, thread`; subprocess MCP adapter: `heap, proc`).
- **Top-level supervisor**: declare the union of runtime capabilities above `program` / `system` and verify in CI with both standalone and `--lib` transitive graphs (`violations=0`, `parseErrors=0`).
- **Deterministic virtual sandboxing**: during CI and regression testing, enable `r4_vsys_enable(1)` from `runtime-stage4-agent-portable.c` to substitute in-memory files, a deterministic virtual clock, and mock HTTP responses for sub-millisecond flake-free agent loop testing.

---

## 3. Concurrency Model, Worker Safety & Multi-Threaded Heap Roadmap

### Current Stage-4 Invariant (Single-Threaded Heap + OS Worker Pool)

`bootstrap/linux/x64/stage4/runtime-stage4-concurrency.c` provides portable C11 OS threads, seq_cst atomics, non-recursive checked mutexes, bounded MPMC ring-buffer channels (`1..65536`), and fixed worker pools (`1..32` workers) with a strict single entry point (`runelle_stage4_entry()`):

```runelle
fn main() -> Int {
  // MUST execute first before any heap, cell, string, or I/O operation.
  if thread_is_worker() == 1 {
    return worker_dispatch()
  }
  // Main thread owns the managed heap, accept loop, WAL, and protocol state.
  ...
}
```

**Mandatory worker-thread invariant** when linking against single-threaded `runtime-stage4.c`:
1. Worker code may use **only** scalar `Int`/`Bool` arithmetic, control flow, pure scalar functions, `geis`, and `sync`/`thread` externs.
2. Worker code must **never** touch `r4_alloc`/`r4_realloc`/`r4_free`/`r4_get*`/`r4_set*`/`r4_copy`, string literals (which lower to `r4_str_lit`), structs/enums, global cells (`get`/`put`), or `mem`/`vec`/`str`/`hashmap`/`io`/`net`/`media` stdlib modules.
3. Pass multi-field job parameters through a **dedicated** bounded channel (`chan_new(N)`) created on the main thread before `pool_submit(pool_h, task_id, cfg_ch)`, drained inside the worker via `chan_recv(cfg_ch)`, and freed on the main thread after `pool_wait_all` / `pool_result`.

### Lock Ordering & Deadlock Freedom

- `runtime-stage4-concurrency.c` maintains a global handle table protected by `g_table_lock` with refcounted slots and 31-bit generation-tagged handles.
- Blocking primitives (`chan_send`, `chan_recv*`, `mutex_lock`, `pool_wait_all`, `pool_result`) drop `g_table_lock` before acquiring any object lock or waiting on a condition variable.
- Object locks never re-acquire `g_table_lock`, making handle-table lock inversion structurally impossible.

### Evolution to Full Multi-Threaded Heap + Event Loop

To move beyond a single-acceptor main loop while preserving deterministic trap semantics:
1. **Per-thread arenas / sharded slab table**: replace the single global slot array with thread-local allocation caches and a lock-free/striped generation-checked global registry for cross-thread handle handoff (transferring ownership explicitly over `chan_send`).
2. **Non-blocking reactor / event loop**: wrap `epoll` (Linux), `kqueue` (macOS), and `WSAPoll`/IOCP (Windows) behind a unified portable `r4_ev_*` interface so long-lived SSE streams, keep-alive HTTP/1.1 connections, WebSocket CDP sessions, and subprocess MCP pipes multiplex on a small thread set without head-of-line blocking.
3. **Bounded backpressure & cancellation**: pair every session with a bounded outbound queue (`chan_try_send`) and explicit monotonic deadline checks (`r4_clock_ms()`), failing closed with HTTP `503` or JSON-RPC `-32000` when saturated.

---

## 4. Transport & Agent Protocol Stack (TLS 1.3, HTTP/SSE, WS, MCP, CDP)

```text
+-------------------------------------------------------------------+
|  Agent Supervisor / Tool Orchestrator (pure Stage-4 Runelle)      |
+-------------------+---------------------+-------------------------+
|  MCP JSON-RPC 2.0 |  LLM HTTP/1.1 + SSE |  Browser Automation CDP |
|  (mcp.runelle)    |  (http.runelle)     |  (cdp + ws + html)      |
+-------------------+---------------------+-------------------------+
|  Portable Transport Runtime (runtime-stage4-agent-portable.c)     |
|   - Disjoint handle domains: TCP 1..1024 | TLS 1025..2048         |
|                              Proc 2049..3072 | f64 gen-checked    |
|   - TLS 1.2/1.3: dlopen OpenSSL 3 (Linux/macOS), Schannel (Win64) |
|   - Strict CA chain + SNI hostname/IP verification (fail-closed)  |
|   - Subprocess pipes: pipe/fork/execvp (zero shell invocation)    |
+-------------------------------------------------------------------+
```

Key design rules:
- **Never cross handle domains**: sockets opened via `runtime-stage4.c` (`r4_tcp_listen`/`r4_tcp_accept`) must never be passed into `runtime-stage4-agent-portable.c` (`r4_poll_readable`/`r4_tls_connect`), and vice versa.
- **Strict TLS verification by default**: `verify_mode=1` validates X.509 trust chains and DNS/IP-SAN hostnames before returning a TLS handle or sending any prompt/token bytes.
- **Dual MCP framing**: support both `Content-Length` framing (`stdlib/stage4/mcp.runelle`) for subprocess stdio servers and HTTP `POST /mcp` JSON-RPC 2.0 for daemonized tool hubs, returning `202 Accepted` on `notifications/initialized`.
- **Resumable SSE streaming**: assign monotonically increasing integer `id:` sequence numbers backed by a fixed-capacity ring buffer, honoring `?since=<seq>` and `Last-Event-ID` headers so disconnected agents resume without gaps or unbounded memory growth.
- **Zero-shell subprocess execution**: spawn external tool servers via `r4_proc_spawn(cmd, arg1, arg2)` (`execvp` directly) with `FD_CLOEXEC` and explicit reap/kill cleanup.

---

## 5. Deterministic State & Crash-Safe WAL (`RKV1`)

All durable agent state (memory keys, checkpoints, audit logs, idempotency tokens) persists through length-prefixed, FIPS 180-4 SHA-256-protected write-ahead log frames compatible with `apps/stage4/rkv.runelle` and `apps/stage4/rmcp_daemon.runelle`:

```text
[0..3]         magic      "RKV1" (0x52 0x4b 0x56 0x31)
[4..7]         rec_len    uint32 LE (= 9 + key_len + val_len)
[8]            op         1 = PUT, 2 = DEL
[9..12]        key_len    uint32 LE (0..16777216)
[13..16]       val_len    uint32 LE (0..16777216; must be 0 when op == DEL)
[17..17+K-1]   key_bytes  raw key bytes
[17+K..+V-1]   val_bytes  raw value bytes
[17+K+V..+31]  sha256     raw 32-byte FIPS 180-4 SHA-256 digest over [0..17+K+V)
```

Recovery guarantees:
1. **Fail-closed startup replay**: verify magic, bounds, overflow-safe `9 + key_len + val_len == rec_len`, valid op code, and full 32-byte SHA-256 digest before accepting any client connection. Any 1-byte corruption, truncation, or trailing garbage exits `2`.
2. **Atomic snapshot compaction**: periodically replay live entries into a fresh minimal `RKV1` log (`rkv compact` semantics) to reclaim overwritten values and tombstones without losing crash detectability.
3. **Auditability**: every `kv_set` returns and publishes the frame's SHA-256 digest via MCP response and SSE event stream, enabling tamper-evident replay across distributed supervisors.

---

## 6. Deterministic Local AI/ML & GPU PTX 8.0+ Offload

Runelle splits numeric inference into two bit-exact execution tiers:

1. **CPU Exact Tier (`apps/stage4/rtensor_cli.runelle` / `rtensor_spell.runelle`)**:
   - Pure checked Q16.16 fixed-point `rmsnorm`, max-shifted Horner minimax `softmax`, symmetric per-row `int8` `q8_matvec`, and 2-layer residual MLP/transformer blocks.
   - Limb-split 32-bit multiplication, overflow-free binary long division, and exact binary-search square root eliminate platform floating-point drift while trapping deterministically on overflow, division by zero, or negative radicands.
   - Both Standard and Spell syntax emit identical FNV-1a and FIPS 180-4 SHA-256 digests.
2. **GPU PTX 8.0+ Offload Tier (`bootstrap/linux/x64/stage4/runellec-ptx.runelle`)**:
   - Applications emit clean Runelle `kernel fn` declarations (`--emit-gpu-kernel`) compiled directly by `runellec-ptx` (zero JS, zero Rust, zero LLVM, zero GNU `as`) into `.version 8.0` / `.address_size 64` PTX targeting `sm_75`, `sm_80`, `sm_89`, or `sm_120`.
   - Strict IEEE-754 binary32 kernels use non-fused `mul.rn.f32`/`add.rn.f32` (zero `fma`, zero `.ftz`, `-0.0 -> +0.0` canonicalization) and emit explicit 16-byte result lanes (`LaneI32` / `LaneF32`) carrying `status` (`OK`, `OVERFLOW`, `FLOAT_NAN`, `FLOAT_INF`) and `fault_index` so silent NaN/wraparound propagation is impossible.
   - Cross-check GPU outputs bit-for-bit against the deterministic C++ CPU oracle (`compiler/cuda-kit/oracle.h`) via CUDA Driver API verification (`cuModuleLoadDataEx` / `cuDevicePrimaryCtxRetain`).

---

## 7. Verification Gates for Production Releases

Every multi-agent Runelle service passes the following gates before deployment:

| Gate | Tool / Command | Pass Criterion |
| --- | --- | --- |
| 1. Self-hosted compiler fixed point | `stage4-build.sh` + `rc4opt_2 === rc4opt_3` under poisoned `node`/`rustc`/`as` | Byte-identical compiler `.o` and executable |
| 2. Static capability & fault audit | `node tools/verify/effect-check.js --lib ... <app.runelle>` | `violations=0`, `parseErrors=0`, `//@pure` on policy/math cores |
| 3. Dual-syntax parity | Standard vs Spell build & execution comparison | Byte-identical stdout, digests, and emitted PTX |
| 4. Binary & ELF hygiene | `readelf -lW` / `readelf -d` | `GNU_STACK RW`, `NEEDED: [libc.so.6]` only |
| 5. Property-based & model checks | `stdlib/stage4/prop_test.runelle` + `stdlib/stage4/model_check.runelle` | Zero counterexamples; exhaustive BFS proof for protocol state machines |
| 6. Fault-injection & crash recovery | 1-byte WAL flip, truncation, invalid handle/bounds traps, worker stress | Deterministic exit `2` (safety/`geis`) or `3` (overflow/div0/OOM) |
| 7. Live protocol integration | Ephemeral loopback HTTP + MCP JSON-RPC + SSE + worker pool suite | Full schema compliance, restart recovery, and zero memory leaks across bursts |
| 8. Frozen checksum integrity | `sha256sum --quiet -c tools/macos/SHA256SUMS` | All tracked frozen checksums intact |
| 9. Paired performance regression | 7-trial rotated interleaved benchmark (`apps/stage4/bench-flagship.js`) | Startup, p50/p99 latency, peak RSS, and bit-exact parity recorded |
