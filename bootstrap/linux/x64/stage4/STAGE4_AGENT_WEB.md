# Runelle Stage-4 Native AI Agent, Web Automation, TLS 1.3, WebSocket/CDP, MCP & Virtual-I/O Kit

All deliverables in this kit are **strictly pure-add** Stage-4 files: existing `bootstrap/linux/x64/stage4/runellec4.runelle`, `runtime-stage4.c`, `runtime-stage4-portable.c`, `stdlib/*.runelle`, all 11 prior `stdlib/stage4/*.runelle` modules, `tools/macos/SHA256SUMS` (73/73), and `compiler/cuda-add/` remain completely untouched.

All Stage-4 native executables compile with `rc4_3` and link cleanly against `runtime-stage4.o` + `runtime-stage4-agent.o` with zero extra linker flags (`GNU_STACK RW`, `NEEDED: [libc.so.6]` only), verified under poisoned build tool shims.

## 1. Additive Companion Runtime (`bootstrap/linux/x64/stage4/runtime-stage4-agent.c`)

Pure C11 + POSIX companion object compiled cleanly with:

```sh
cc -std=c11 -O2 -Wall -Wextra -Werror -c bootstrap/linux/x64/stage4/runtime-stage4-agent.c -o runtime-stage4-agent.o
```

Interoperates with `runtime-stage4.o` strictly through its public handle API (`r4_alloc`, `r4_len`, `r4_get8`, `r4_set8`, `r4_get32`, `r4_set32`, `r4_free`, `r4_clock_ms`) without modifying a single line of `runtime-stage4.c`.

### Handle Domains & Deterministic Trap Codes
- Disjoint non-overlapping handle spaces prevent cross-subsystem handle aliasing:
  - Outbound TCP sockets: `1 .. 1024`
  - TLS sessions: `1025 .. 2048`
  - Subprocess handles: `2049 .. 3072`
  - IEEE-754 `f64` slots: generation-checked `((gen << 16) | slot)` handles
- Deterministic traps matching Stage-4 runtime conventions:
  - **Exit `2`**: invalid/freed `f64` handle, use-after-free (including after slot reuse), double-free, invalid negative counts/timeouts/decimals.
  - **Exit `3`**: NaN or Infinity produced or consumed by checked `f64` operations (`add`, `sub`, `mul`, `div`, `sqrt`), division by `0.0`, `sqrt` of negative numbers, `NaN` comparisons, virtual clock `Int32` overflow, or OOM.

### Outbound TCP & Real System OpenSSL TLS 1.3 (`r4_net_*`, `r4_tls_*`, `r4_poll_*`)
- `r4_net_connect(host_h, port, timeout_ms) -> fd`: non-blocking `getaddrinfo` + `connect` + `poll` timeout with `FD_CLOEXEC`.
- `r4_net_send(fd, data_h) -> bytes`, `r4_net_recv(fd, max_bytes, timeout_ms) -> bytes_h | -2 (timeout) | -1 (err)`, `r4_net_close(fd) -> 0 | -1`.
- `r4_poll_readable(fd, timeout_ms) -> 1 | 0 | -1`: unified non-blocking `poll()` primitive supporting TCP sockets, TLS sessions (checking `SSL_pending()` before polling the OS socket), and subprocess stdout pipes.
- `r4_tls_connect(fd, sni_h, ca_file_or_neg1, verify_mode) -> tls_h`: loads system OpenSSL (`libcrypto.so.3` + `libssl.so.3`) dynamically via `dlopen()` — zero custom TLS cryptography and zero extra link flags. Enforces TLS >= 1.2 (negotiating TLS 1.3 with TLS 1.3 peers), SNI hostname extension, strict X.509 CA verification (`verify_mode=1`, supporting custom CA PEM files or default system trust roots), and strict DNS hostname (`SSL_set1_host`) / IP literal (`X509_VERIFY_PARAM_set1_ip_asc`) certificate verification. Fails closed (`-1`) on CA or hostname mismatch.
- `r4_tls_send(tls_h, data_h) -> bytes`, `r4_tls_recv(tls_h, max_bytes, timeout_ms) -> bytes_h | -2 | -1`, `r4_tls_close(tls_h) -> 0 | -1`, `r4_tls_version(tls_h) -> str_h`.

### Subprocess & MCP Pipe FFI (`r4_proc_*`)
- `r4_proc_spawn(cmd_h, arg1_h_or_neg1, arg2_h_or_neg1) -> proc_h`: direct POSIX `pipe()` + `fork()` + `execvp()` with `FD_CLOEXEC` parent ends and piped `stdin`/`stdout`/`stderr` (zero shell invocation / zero shell injection).
- `r4_proc_write(proc_h, data_h) -> bytes`, `r4_proc_close_stdin(proc_h) -> 0 | -1`.
- `r4_proc_read(proc_h, max_bytes, timeout_ms) -> bytes_h | -2 | -1` (plus `r4_proc_read_err`).
- `r4_proc_wait(proc_h, timeout_ms) -> exit_code | -2 (timeout) | -1`, `r4_proc_kill(proc_h) -> 0 | -1` (reaps child to prevent zombies).

### Native IEEE-754 `f64` Slot Math (`r4_f64_*`)
- Generation-checked `double` slot table ideal for LLM token scores, temperatures, embedding cosine similarity, and viewport geometry:
  - `r4_f64_from_i32(v)`, `r4_f64_parse(str_h)`, `r4_f64_to_str(id, decimals)`, `r4_f64_free(id)`.
  - Checked ops trapping **exit `3`** on NaN/Inf: `r4_f64_add`, `r4_f64_sub`, `r4_f64_mul`, `r4_f64_div`, `r4_f64_sqrt` (via `dlopen("libm.so.6")` with portable IEEE-754 fallback), `r4_f64_cmp`.
  - Non-trapping predicate: `r4_f64_is_finite(a) -> 1 | 0`.

### Deterministic Virtual-I/O / Mock-Capability Environment (`r4_vsys_*`)
- Enables deterministic sub-millisecond testing of AI agent tool loops without disk or network flakiness:
  - `r4_vsys_enable(enabled)`, `r4_vsys_is_enabled()`.
  - In-memory virtual filesystem: `r4_vsys_put_file(path_h, data_h)`, `r4_vsys_get_file(path_h)`.
  - Deterministic virtual clock: `r4_vsys_set_clock_ms(ms)`, `r4_vsys_advance_clock_ms(delta_ms)`, `r4_vsys_clock_ms()`.
  - Mock HTTP response table: `r4_vsys_put_http(key_h, resp_h)`, `r4_vsys_get_http(key_h)`.
  - Full teardown: `r4_vsys_reset()`.

## 2. Five New Pure-Runelle Stage-4 Stdlib Modules (`stdlib/stage4/`)

### `stdlib/stage4/http.runelle` — HTTP/1.1, Chunked Transfer-Encoding & SSE Streaming
- Request building: `http_build_request(method, path, host, extra_headers, body)`, `http_ascii_lower(s)`.
- Response & header parsing: `http_parse_response(raw)`, `http_parse_headers(raw)`, `http_resp_status`, `http_resp_headers`, `http_resp_header` (case-insensitive), `http_resp_body`, `http_resp_is_chunked`, `http_resp_free`.
- Chunked decoding (one-shot and streaming): `http_decode_chunked(raw)`, `http_chunk_dec_new`, `http_chunk_dec_feed`, `http_chunk_dec_done`, `http_chunk_dec_free`.
- Transport helpers: `http_read_all_tcp`, `http_read_all_tls`, `http_send_tls`, `http_get_https`, `http_vsys_request`.
- Streaming Server-Sent Events (SSE): `sse_parser_new`, `sse_parser_feed`, `sse_parser_finish`, `sse_parser_count`, `sse_parser_event_type`, `sse_parser_event_data`, `sse_parser_free`, `sse_parse_all`, `sse_is_done` (`[DONE]` sentinel detection).

### `stdlib/stage4/ws.runelle` — RFC 6455 WebSocket Client
- Pure-Runelle FIPS 180-4 SHA-1 (`ws_sha1_bytes`) and RFC 4648 Base64 (`ws_base64_encode`) with overflow-free 32-bit arithmetic.
- Handshake verification: `ws_compute_accept(key)` verified against the RFC 6455 §1.3 test vector (`s3pPLMBiTxaQ9kYGzzhZRbK+xOo=`); rejects non-101 status or mismatched `Sec-WebSocket-Accept` fail-closed.
- Connections: `ws_connect` (ws://) and `ws_connect_tls` (wss:// over TLS 1.3), `ws_close`.
- Framing: always-masked client frame encoding (`ws_encode_client_frame`, 7-bit / 16-bit / 64-bit lengths), `ws_send_frame`, `ws_send_text`, `ws_send_binary`, `ws_send_ping`, `ws_send_pong`, `ws_send_close`, `ws_recv_frame`, `ws_recv_message` (auto-PONG on server PING + fragment reassembly), `ws_frame_opcode`, `ws_frame_fin`, `ws_frame_payload`, `ws_frame_free`.

### `stdlib/stage4/cdp.runelle` — Chrome DevTools Protocol (CDP) Client
- Built on `ws.runelle` + `json_dom.runelle`.
- `cdp_connect(host, port, path)`, `cdp_call(cdp, method, params_jobj)` (skips asynchronous CDP event notifications while matching responses by JSON-RPC `id`), `cdp_navigate(cdp, url)`, `cdp_eval(cdp, expr)`, `cdp_query_selector(cdp, selector)`, `cdp_click(cdp, x, y)`, `cdp_get_html(cdp, node_id)`, `cdp_close(cdp)`.

### `stdlib/stage4/mcp.runelle` — Model Context Protocol (MCP) JSON-RPC 2.0 Client & Server
- Built on `json_dom.runelle` + `r4_proc_*` / raw POSIX stdio (`r4_read`, `r4_print_h`).
- Framing & transport: `mcp_encode_msg`, `mcp_decode_msg` (`Content-Length` framing with newline-JSON decode compatibility), `mcp_proc_send_msg`, `mcp_proc_read_msg`, `mcp_stdin_read_msg`, `mcp_stdout_write_msg`.
- Client API: `mcp_client_init` (`initialize` + `notifications/initialized`), `mcp_list_tools`, `mcp_call_tool`.
- Server API: `mcp_server_new`, `mcp_server_register_tool`, `mcp_server_has_tool`, `mcp_server_free`, `mcp_server_dispatch`, `mcp_make_result`, `mcp_make_tool_result`, `mcp_make_error`.

### `stdlib/stage4/html.runelle` — Streaming HTML Tokenizer & DOM Query
- `html_parse(html_h)` handling `<!DOCTYPE>`, `<!-- ... -->` comments, void elements (`meta`, `br`, `img`, `input`, etc.), self-closing tags, raw `<script>`/`<style>` content, case-insensitive tags/attributes, and named/numeric HTML entities (`&amp;`, `&lt;`, `&gt;`, `&quot;`, `&apos;`, `&nbsp;`, `&#NN;`, `&#xHH;`).
- DOM queries & accessors: `html_query_tag`, `html_query_id`, `html_query_class` (exact whitespace-delimited class token matching), `html_text`, `html_attr`, `html_node_count`, `html_node_kind`, `html_node_tag`, `html_node_children`, `html_free`.

## 3. Building & Verification

```sh
# Compile companion runtime object
cc -std=c11 -O2 -Wall -Wextra -Werror \
  -c bootstrap/linux/x64/stage4/runtime-stage4-agent.c \
  -o /tmp/runtime-stage4-agent.o

# Compile a pure-Runelle Stage-4 agent program to ELF64 .o via rc4_3 and link
PATH=/usr/bin:/bin /bin/sh bootstrap/linux/x64/stage4/stage4-build.sh build \
  --rc4 /path/to/rc4_3 \
  --lib stdlib/stage4/buf.runelle \
  --lib stdlib/stage4/vec.runelle \
  --lib stdlib/stage4/str.runelle \
  --lib stdlib/stage4/hashmap.runelle \
  --lib stdlib/stage4/json_dom.runelle \
  --lib stdlib/stage4/http.runelle \
  --lib stdlib/stage4/ws.runelle \
  --lib stdlib/stage4/cdp.runelle \
  --lib stdlib/stage4/mcp.runelle \
  --lib stdlib/stage4/html.runelle \
  my_agent.runelle --emit-obj /tmp/my_agent.o

cc /path/to/runtime-stage4.o /tmp/runtime-stage4-agent.o /tmp/my_agent.o \
  -Wl,-z,noexecstack -o /tmp/my_agent

# Run full real-protocol verification suite
node --test bootstrap/linux/x64/stage4/stage4-agent-web.test.js
sha256sum --quiet -c tools/macos/SHA256SUMS
```
