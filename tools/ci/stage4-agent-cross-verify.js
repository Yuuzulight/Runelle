#!/usr/bin/env node
'use strict';

// Cross-OS verification runner for Runelle Stage-4 Portable Agent Runtime:
//   - linux-x64   : bootstrap/linux/x64/stage4/runellec4.runelle       (ELF64 x86-64)
//   - win64-coff  : bootstrap/linux/x64/stage4/runellec4-win64.runelle (Windows x64 PE/COFF .obj)
//   - arm64-macho : bootstrap/linux/x64/stage4/runellec4-arm64.runelle (macOS Apple Silicon Mach-O .o)
//   - arm64-elf   : bootstrap/linux/x64/stage4/runellec4-arm64.runelle (Linux ARM64 ELF64 AArch64 .o)
//   - runtimes    : runtime-stage4-portable.c + runtime-stage4-agent-portable.c
//
// Modes:
//   1. Native host end-to-end:
//        node tools/ci/stage4-agent-cross-verify.js --target linux-x64
//   2. Offline cross-target compilation + structural/ABI validation:
//        node tools/ci/stage4-agent-cross-verify.js --target win64-coff|arm64-macho|arm64-elf --compile-only
//   3. Emit cross-OS object + ephemeral TLS cert bundle on Linux x64:
//        node tools/ci/stage4-agent-cross-verify.js --emit-bundle <dir> [--target <t>]
//   4. Verify bundle natively on Linux x64, Windows x64 MSVC, macOS ARM64, or Linux ARM64:
//        node tools/ci/stage4-agent-cross-verify.js --verify-bundle <dir> [--target <t>] [--compile-only]

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '../..');
const BOOT_DIR = path.join(REPO_ROOT, 'bootstrap');
const X64_DIR = path.join(BOOT_DIR, 'linux', 'x64');
const STAGE4_DIR = path.join(X64_DIR, 'stage4');
const STDLIB_S4_DIR = path.join(REPO_ROOT, 'stdlib', 'stage4');
const RT_PORTABLE_C = path.join(STAGE4_DIR, 'runtime-stage4-portable.c');
const RT_AGENT_PORTABLE_C = path.join(STAGE4_DIR, 'runtime-stage4-agent-portable.c');

const {
  VALID_TARGETS,
  detectHostTarget,
  objectExtFor,
  validateStage4Elf64,
  validateStage4Coff,
  validateStage4MachO,
  bootstrapStage4Compilers,
} = require(path.join(__dirname, 'stage4-cross-verify.js'));

const VALID_TARGET_SET = new Set(VALID_TARGETS);
const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };

const sha256 = buf => createHash('sha256').update(buf).digest('hex');
const normNl = s => String(s).replace(/\r\n/g, '\n');

function hasCommand(cmd, args = ['--version']) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, timeout: 10000 });
  return !r.error && r.status === 0;
}

function hasMacOsOpenSsl3() {
  if (process.platform !== 'darwin') return true;
  const candidates = [
    '/opt/homebrew/opt/openssl@3/lib/libssl.3.dylib',
    '/usr/local/opt/openssl@3/lib/libssl.3.dylib',
  ];
  return candidates.some(p => fs.existsSync(p));
}

function runBoundedSync(exe, args = [], opts = {}) {
  const { input, cwd, env } = opts;
  if (process.platform === 'linux' && fs.existsSync('/usr/bin/setpriv') && fs.existsSync('/usr/bin/prlimit')) {
    const r = spawnSync('/usr/bin/setpriv', [
      '--no-new-privs', '/usr/bin/prlimit', '--cpu=10', '--', exe, ...args,
    ], {
      cwd,
      env,
      input,
      maxBuffer: 32 << 20,
      timeout: 20000,
    });
    if (r.error) throw r.error;
    return r;
  }
  const r = spawnSync(exe, args, {
    cwd,
    env,
    input,
    maxBuffer: 32 << 20,
    timeout: 20000,
    windowsHide: true,
  });
  if (r.error) throw r.error;
  return r;
}

function runBoundedAsync(exe, args = [], opts = {}) {
  const { cwd, env } = opts;
  return new Promise((resolve, reject) => {
    const useLinuxGuards = process.platform === 'linux' &&
      fs.existsSync('/usr/bin/setpriv') && fs.existsSync('/usr/bin/prlimit');
    const cmd = useLinuxGuards ? '/usr/bin/setpriv' : exe;
    const finalArgs = useLinuxGuards
      ? ['--no-new-privs', '/usr/bin/prlimit', '--cpu=10', '--', exe, ...args]
      : args;
    const child = spawn(cmd, finalArgs, { cwd, env, windowsHide: true });
    const out = [];
    const err = [];
    child.stdout.on('data', d => out.push(d));
    child.stderr.on('data', d => err.push(d));
    child.on('error', reject);
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`runBoundedAsync timed out for ${exe}`));
    }, 20000);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({
        status: code,
        signal,
        stdout: Buffer.concat(out),
        stderr: Buffer.concat(err),
      });
    });
  });
}

function parseArgs(argv) {
  let target = null;
  let compileOnly = false;
  let emitBundle = null;
  let verifyBundle = null;
  let jsonOnly = false;
  let outPath = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--target') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --target');
      target = argv[++i];
    } else if (arg === '--compile-only') {
      compileOnly = true;
    } else if (arg === '--emit-bundle') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --emit-bundle');
      emitBundle = path.resolve(argv[++i]);
    } else if (arg === '--verify-bundle') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --verify-bundle');
      verifyBundle = path.resolve(argv[++i]);
    } else if (arg === '--json') {
      jsonOnly = true;
    } else if (arg === '--out') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --out');
      outPath = path.resolve(argv[++i]);
    } else if (arg === '-h' || arg === '--help') {
      console.log(
        'Usage: node tools/ci/stage4-agent-cross-verify.js ' +
        '[--target linux-x64|win64-coff|arm64-macho|arm64-elf] [--compile-only] ' +
        '[--emit-bundle <dir>] [--verify-bundle <dir>] [--json] [--out <file.json>]'
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (emitBundle && verifyBundle) {
    throw new Error('Cannot specify both --emit-bundle and --verify-bundle');
  }
  if (target && !VALID_TARGET_SET.has(target)) {
    throw new Error(`Unsupported --target: ${target} (expected ${VALID_TARGETS.join('|')})`);
  }

  const hostTarget = detectHostTarget();
  if (emitBundle) {
    if (hostTarget !== 'linux-x64') {
      throw new Error(`--emit-bundle requires Linux x64 host (got ${process.platform}/${process.arch})`);
    }
  } else if (verifyBundle) {
    if (!target) {
      if (!hostTarget) throw new Error(`Unsupported host ${process.platform}/${process.arch}; specify --target`);
      target = hostTarget;
    }
    if (!compileOnly && target !== hostTarget) {
      throw new Error(`Cannot natively execute target '${target}' on host ${process.platform}/${process.arch}`);
    }
  } else {
    if (!target) {
      if (!hostTarget) throw new Error(`Unsupported host ${process.platform}/${process.arch}; specify --target --compile-only`);
      target = hostTarget;
    }
    if (!compileOnly && target !== hostTarget) {
      throw new Error(
        `Cannot natively execute target '${target}' on host ${process.platform}/${process.arch}; pass --compile-only or --emit-bundle`
      );
    }
  }

  return { target, hostTarget, compileOnly, emitBundle, verifyBundle, jsonOnly, outPath };
}

function buildStage4AgentWorkloads() {
  return [
    {
      id: 'agent_http',
      label: 'HTTP/1.1 client (Content-Length + chunked + JSON + refused port)',
      libs: ['buf', 'vec', 'str', 'hashmap', 'json_dom', 'http'],
      runner: 'http',
      src: String.raw`
program
extern fn r4_argv(i: Int) -> Int
extern fn r4_print_h(h: Int) -> Int
extern fn r4_net_connect(host_h: Int, port: Int, timeout_ms: Int) -> Int
extern fn r4_net_send(fd: Int, data_h: Int) -> Int
extern fn r4_net_recv(fd: Int, max_bytes: Int, timeout_ms: Int) -> Int
extern fn r4_net_close(fd: Int) -> Int
extern fn r4_poll_readable(fd: Int, timeout_ms: Int) -> Int

fn main() -> Int {
  let port = str_to_i32(r4_argv(1))

  // Refused loopback port fails cleanly
  geis r4_net_connect("127.0.0.1", 1, 200) < 0

  // Content-Length JSON GET
  let fd1 = r4_net_connect("127.0.0.1", port, 5000)
  geis fd1 > 0
  let req1 = http_build_request("GET", "/health", "127.0.0.1", "Connection: close", 0)
  geis r4_net_send(fd1, req1) > 0
  str_free(req1)
  geis r4_poll_readable(fd1, 5000) == 1
  let raw1 = http_read_all_tcp(fd1, 5000)
  r4_net_close(fd1)
  let r1 = http_parse_response(raw1)
  str_free(raw1)
  geis r1 > 0 && http_resp_status(r1) == 200 && http_resp_is_chunked(r1) == 0
  let hdr = http_resp_header(r1, "X-Runelle-Portable")
  geis hdr > 0 && str_eq(hdr, "ok") == 1
  let j = json_parse(http_resp_body(r1))
  geis json_is_err(j) == 0
  geis str_eq(jval_as_str(jobj_get(j, "status")), "up") == 1
  geis jval_as_int(jobj_get(j, "code")) == 200
  jval_free(j)
  http_resp_free(r1)

  // Chunked GET
  let fd2 = r4_net_connect("127.0.0.1", port, 5000)
  geis fd2 > 0
  let req2 = http_build_request("GET", "/chunked", "127.0.0.1", "Connection: close", 0)
  geis r4_net_send(fd2, req2) > 0
  str_free(req2)
  let raw2 = http_read_all_tcp(fd2, 5000)
  r4_net_close(fd2)
  let r2 = http_parse_response(raw2)
  str_free(raw2)
  geis r2 > 0 && http_resp_status(r2) == 200 && http_resp_is_chunked(r2) == 1
  geis str_eq(http_resp_body(r2), "hello-portable-http") == 1
  r4_print_h(http_resp_body(r2))
  http_resp_free(r2)
  return 0
}
`,
    },
    {
      id: 'agent_https_tls',
      label: 'HTTPS TLS 1.2/1.3 + custom CA verify + bad-CA/bad-SNI reject + SSE',
      libs: ['buf', 'vec', 'str', 'hashmap', 'json_dom', 'http'],
      runner: 'https_tls',
      src: String.raw`
program
extern fn r4_argv(i: Int) -> Int
extern fn r4_print_h(h: Int) -> Int
extern fn r4_net_connect(host_h: Int, port: Int, timeout_ms: Int) -> Int
extern fn r4_net_close(fd: Int) -> Int
extern fn r4_poll_readable(fd: Int, timeout_ms: Int) -> Int
extern fn r4_tls_connect(fd: Int, sni_h: Int, ca_file_or_neg1: Int, verify_mode: Int) -> Int
extern fn r4_tls_send(tls_h: Int, data_h: Int) -> Int
extern fn r4_tls_recv(tls_h: Int, max_bytes: Int, timeout_ms: Int) -> Int
extern fn r4_tls_close(tls_h: Int) -> Int
extern fn r4_tls_version(tls_h: Int) -> Int

fn main() -> Int {
  let port = str_to_i32(r4_argv(1))
  let good_ca = r4_argv(2)
  let bad_ca = r4_argv(3)

  // 1. Mismatched CA must fail closed
  let fd_bad = r4_net_connect("127.0.0.1", port, 5000)
  geis fd_bad > 0
  geis r4_tls_connect(fd_bad, "localhost", bad_ca, 1) < 0
  r4_net_close(fd_bad)

  // 2. Mismatched SNI hostname must fail closed even with valid CA
  let fd_sni = r4_net_connect("127.0.0.1", port, 5000)
  geis fd_sni > 0
  geis r4_tls_connect(fd_sni, "wrong.example.test", good_ca, 1) < 0
  r4_net_close(fd_sni)

  // 3. Valid DNS SAN handshake + protocol version query
  let fd_ok = r4_net_connect("127.0.0.1", port, 5000)
  geis fd_ok > 0
  let tls_ok = r4_tls_connect(fd_ok, "localhost", good_ca, 1)
  geis tls_ok > 0
  let ver = r4_tls_version(tls_ok)
  geis str_eq(ver, "TLSv1.2") == 1 || str_eq(ver, "TLSv1.3") == 1
  r4_tls_close(tls_ok)

  // 4. Valid IP-literal SAN handshake
  let fd_ip = r4_net_connect("127.0.0.1", port, 5000)
  geis fd_ip > 0
  let tls_ip = r4_tls_connect(fd_ip, "127.0.0.1", good_ca, 1)
  geis tls_ip > 0
  r4_tls_close(tls_ip)

  // 5. HTTPS /health JSON via http_get_https
  let resp = http_get_https("127.0.0.1", port, "/health", good_ca, 1)
  geis resp > 0 && http_resp_status(resp) == 200
  let j = json_parse(http_resp_body(resp))
  geis json_is_err(j) == 0 && str_eq(jval_as_str(jobj_get(j, "status")), "secure") == 1
  jval_free(j)
  http_resp_free(resp)

  // 6. Chunked HTTPS SSE streaming
  let fd_s = r4_net_connect("127.0.0.1", port, 5000)
  geis fd_s > 0
  let tls_s = r4_tls_connect(fd_s, "localhost", good_ca, 1)
  geis tls_s > 0
  let req = http_build_request("GET", "/stream", "localhost", "Accept: text/event-stream", 0)
  geis r4_tls_send(tls_s, req) > 0
  str_free(req)

  let hdr_buf = buf_new()
  let cdec = http_chunk_dec_new()
  let sse = sse_parser_new()
  let mut headers_done = 0
  let mut saw_done = 0
  let mut next_idx = 0
  let assembled = buf_new()
  while saw_done == 0 {
    geis r4_poll_readable(tls_s, 5000) == 1
    let chunk = r4_tls_recv(tls_s, 4096, 5000)
    geis chunk > 0
    if str_len(chunk) == 0 {
      str_free(chunk)
      break
    }
    if headers_done == 0 {
      buf_push_str(hdr_buf, chunk)
      str_free(chunk)
      let cur = buf_to_str(hdr_buf)
      let sep = str_find(cur, "\r\n\r\n")
      if sep >= 0 {
        let hdr_only = str_slice(cur, 0, sep + 4)
        let hr = http_parse_headers(hdr_only)
        geis hr > 0 && http_resp_status(hr) == 200 && http_resp_is_chunked(hr) == 1
        http_resp_free(hr)
        str_free(hdr_only)
        headers_done = 1
        let rest = str_slice(cur, sep + 4, str_len(cur))
        if str_len(rest) > 0 {
          let dec = http_chunk_dec_feed(cdec, rest)
          geis dec > 0
          sse_parser_feed(sse, dec)
          str_free(dec)
        }
        str_free(rest)
      }
      str_free(cur)
    } else {
      let dec = http_chunk_dec_feed(cdec, chunk)
      str_free(chunk)
      geis dec > 0
      sse_parser_feed(sse, dec)
      str_free(dec)
    }
    while next_idx < sse_parser_count(sse) {
      let ev_d = sse_parser_event_data(sse, next_idx)
      if sse_is_done(ev_d) != 0 {
        saw_done = 1
      } else {
        buf_push_str(assembled, ev_d)
      }
      next_idx = next_idx + 1
    }
    if http_chunk_dec_done(cdec) != 0 { break }
  }
  r4_tls_close(tls_s)
  sse_parser_finish(sse)
  geis saw_done == 1 && sse_parser_count(sse) == 3
  let txt = buf_to_str(assembled)
  geis str_eq(txt, "HiTLS!") == 1

  r4_print_h(ver)
  r4_print_h(":")
  r4_print_h(txt)
  str_free(txt)
  str_free(ver)
  buf_free(assembled)
  sse_parser_free(sse)
  http_chunk_dec_free(cdec)
  buf_free(hdr_buf)
  return 0
}
`,
    },
    {
      id: 'agent_ws_echo',
      label: 'RFC 6455 WebSocket echo client (text + 300B binary + auto-PONG + bad-accept)',
      libs: ['buf', 'vec', 'str', 'hashmap', 'json_dom', 'http', 'ws'],
      runner: 'ws_echo',
      src: String.raw`
program
extern fn r4_alloc(bytes: Int) -> Int
extern fn r4_set8(h: Int, idx: Int, v: Int) -> Int
extern fn r4_get8(h: Int, idx: Int) -> Int
extern fn r4_free(h: Int) -> Int
extern fn r4_argv(i: Int) -> Int
extern fn r4_print_h(h: Int) -> Int

fn main() -> Int {
  let port = str_to_i32(r4_argv(1))

  // RFC 6455 §1.3 test vector
  let acc = ws_compute_accept("dGhlIHNhbXBsZSBub25jZQ==")
  geis str_eq(acc, "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=") == 1
  str_free(acc)

  // Reject mismatched Sec-WebSocket-Accept
  geis ws_connect("127.0.0.1", port, "/bad-accept", 5000) < 0

  let ws = ws_connect("127.0.0.1", port, "/echo", 5000)
  geis ws > 0

  // Text echo (server injects PING before echoing)
  geis ws_send_text(ws, "portable-ws-ping") > 0
  let tf = ws_recv_message(ws, 5000)
  geis tf > 0 && ws_frame_opcode(tf) == WS_OP_TEXT
  let tpay = ws_frame_payload(tf)
  geis str_eq(tpay, "portable-ws-ping") == 1
  r4_print_h(tpay)
  ws_frame_free(tf)

  // 300-byte binary echo (16-bit extended length)
  let big = r4_alloc(300)
  let mut i = 0
  while i < 300 {
    r4_set8(big, i, (i * 5 + 17) & 255)
    i = i + 1
  }
  geis ws_send_binary(ws, big) > 0
  let bf = ws_recv_message(ws, 5000)
  geis bf > 0 && ws_frame_opcode(bf) == WS_OP_BIN
  let bpay = ws_frame_payload(bf)
  geis str_len(bpay) == 300
  i = 0
  while i < 300 {
    geis r4_get8(bpay, i) == ((i * 5 + 17) & 255)
    i = i + 1
  }
  ws_frame_free(bf)
  r4_free(big)
  ws_close(ws)
  return 0
}
`,
    },
    {
      id: 'agent_proc_pipes',
      label: 'Portable subprocess pipe spawn/stdin/stdout/stderr/wait/timeout/kill',
      libs: ['buf', 'str'],
      runner: 'proc_pipes',
      src: String.raw`
program
extern fn r4_argv(i: Int) -> Int
extern fn r4_print_h(h: Int) -> Int
extern fn r4_proc_spawn(cmd_h: Int, arg1_h_or_neg1: Int, arg2_h_or_neg1: Int) -> Int
extern fn r4_proc_write(proc_h: Int, data_h: Int) -> Int
extern fn r4_proc_close_stdin(proc_h: Int) -> Int
extern fn r4_proc_read(proc_h: Int, max_bytes: Int, timeout_ms: Int) -> Int
extern fn r4_proc_read_err(proc_h: Int, max_bytes: Int, timeout_ms: Int) -> Int
extern fn r4_proc_wait(proc_h: Int, timeout_ms: Int) -> Int
extern fn r4_proc_kill(proc_h: Int) -> Int
extern fn r4_poll_readable(fd: Int, timeout_ms: Int) -> Int

fn main() -> Int {
  let node_bin = r4_argv(1)
  let echo_js = r4_argv(2)
  let sleep_js = r4_argv(3)

  let p = r4_proc_spawn(node_bin, "-e", echo_js)
  geis p > 0
  geis r4_proc_write(p, "hello-pipe") == 10
  geis r4_proc_close_stdin(p) == 0

  let out_buf = buf_new()
  while 1 == 1 {
    geis r4_poll_readable(p, 5000) == 1
    let c = r4_proc_read(p, 1024, 5000)
    geis c > 0
    if str_len(c) == 0 {
      str_free(c)
      break
    }
    buf_push_str(out_buf, c)
    str_free(c)
  }
  let out_s = buf_to_str(out_buf)
  buf_free(out_buf)
  geis str_eq(out_s, "HELLO-PIPE") == 1

  let err_buf = buf_new()
  while 1 == 1 {
    let e = r4_proc_read_err(p, 1024, 5000)
    geis e > 0
    if str_len(e) == 0 {
      str_free(e)
      break
    }
    buf_push_str(err_buf, e)
    str_free(e)
  }
  let err_s = buf_to_str(err_buf)
  buf_free(err_buf)
  geis str_eq(err_s, "err-ok") == 1
  geis r4_proc_wait(p, 5000) == 7

  // Timeout + kill on sleeping child
  let s = r4_proc_spawn(node_bin, "-e", sleep_js)
  geis s > 0
  geis r4_proc_wait(s, 30) == -2
  geis r4_proc_kill(s) == 0

  r4_print_h(out_s)
  r4_print_h(":")
  r4_print_h(err_s)
  str_free(out_s)
  str_free(err_s)
  return 0
}
`,
    },
    {
      id: 'agent_f64_vsys',
      label: 'IEEE-754 f64 (libm-free sqrt + cosine) + Virtual-I/O deterministic replay',
      libs: ['buf', 'vec', 'str', 'hashmap', 'json_dom', 'http'],
      runner: 'f64_vsys',
      src: String.raw`
program
extern fn r4_print_h(h: Int) -> Int
extern fn r4_f64_from_i32(v: Int) -> Int
extern fn r4_f64_parse(str_h: Int) -> Int
extern fn r4_f64_to_str(id: Int, decimals: Int) -> Int
extern fn r4_f64_add(a: Int, b: Int) -> Int
extern fn r4_f64_sub(a: Int, b: Int) -> Int
extern fn r4_f64_mul(a: Int, b: Int) -> Int
extern fn r4_f64_div(a: Int, b: Int) -> Int
extern fn r4_f64_sqrt(a: Int) -> Int
extern fn r4_f64_cmp(a: Int, b: Int) -> Int
extern fn r4_f64_is_finite(a: Int) -> Int
extern fn r4_f64_free(id: Int) -> Int
extern fn r4_vsys_enable(enabled: Int) -> Int
extern fn r4_vsys_is_enabled() -> Int
extern fn r4_vsys_put_file(path_h: Int, data_h: Int) -> Int
extern fn r4_vsys_get_file(path_h: Int) -> Int
extern fn r4_vsys_set_clock_ms(ms: Int) -> Int
extern fn r4_vsys_advance_clock_ms(delta_ms: Int) -> Int
extern fn r4_vsys_clock_ms() -> Int
extern fn r4_vsys_put_http(key_h: Int, resp_h: Int) -> Int
extern fn r4_vsys_get_http(key_h: Int) -> Int
extern fn r4_vsys_reset() -> Int

fn main() -> Int {
  // Libm-free IEEE-754 sqrt checks (0, perfect square, subnormal, large, cosine)
  geis str_eq(r4_f64_to_str(r4_f64_sqrt(r4_f64_from_i32(0)), 4), "0.0000") == 1
  geis str_eq(r4_f64_to_str(r4_f64_sqrt(r4_f64_from_i32(144)), 4), "12.0000") == 1
  let big_sq = r4_f64_sqrt(r4_f64_parse("1e100"))
  let big_exp = r4_f64_parse("1e50")
  geis r4_f64_is_finite(big_sq) == 1
  let rel = r4_f64_div(big_sq, big_exp)
  geis str_eq(r4_f64_to_str(rel, 6), "1.000000") == 1
  let tiny_sq = r4_f64_sqrt(r4_f64_parse("1e-310"))
  let tiny_exp = r4_f64_parse("1e-155")
  geis r4_f64_is_finite(tiny_sq) == 1
  let tiny_rel = r4_f64_div(tiny_sq, tiny_exp)
  geis str_eq(r4_f64_to_str(tiny_rel, 6), "1.000000") == 1

  let a0 = r4_f64_parse("1.0")
  let a1 = r4_f64_parse("2.0")
  let a2 = r4_f64_parse("3.0")
  let b0 = r4_f64_parse("4.0")
  let b1 = r4_f64_parse("5.0")
  let b2 = r4_f64_parse("6.0")
  let dot = r4_f64_add(r4_f64_add(r4_f64_mul(a0, b0), r4_f64_mul(a1, b1)), r4_f64_mul(a2, b2))
  let na = r4_f64_sqrt(r4_f64_add(r4_f64_add(r4_f64_mul(a0, a0), r4_f64_mul(a1, a1)), r4_f64_mul(a2, a2)))
  let nb = r4_f64_sqrt(r4_f64_add(r4_f64_add(r4_f64_mul(b0, b0), r4_f64_mul(b1, b1)), r4_f64_mul(b2, b2)))
  let cos = r4_f64_div(dot, r4_f64_mul(na, nb))
  let cos_s = r4_f64_to_str(cos, 6)
  geis str_eq(cos_s, "0.974632") == 1

  geis r4_f64_cmp(r4_f64_sub(r4_f64_from_i32(2), r4_f64_from_i32(1)), r4_f64_from_i32(1)) == 0
  let nan_v = r4_f64_parse("NaN")
  let inf_v = r4_f64_parse("Infinity")
  geis r4_f64_is_finite(nan_v) == 0 && r4_f64_is_finite(inf_v) == 0
  geis r4_f64_parse("bad") == -1
  r4_f64_free(nan_v)
  r4_f64_free(inf_v)

  // Deterministic Virtual-I/O replay
  geis r4_vsys_is_enabled() == 0
  geis r4_vsys_enable(1) == 0
  geis r4_vsys_is_enabled() == 1
  geis r4_vsys_set_clock_ms(500) == 500
  geis r4_vsys_advance_clock_ms(250) == 750
  geis r4_vsys_clock_ms() == 750
  geis r4_vsys_put_file("/state.txt", "v1") == 0
  geis str_eq(r4_vsys_get_file("/state.txt"), "v1") == 1
  geis r4_vsys_put_file("/state.txt", "v2") == 0
  geis str_eq(r4_vsys_get_file("/state.txt"), "v2") == 1
  geis r4_vsys_get_file("/nope") == -1

  let mock_raw = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n17\r\ndata: {\"ok\":\"replay\"}\n\n\r\nd\r\ndata: [DONE]\n\r\n1\r\n\n\r\n0\r\n\r\n"
  geis r4_vsys_put_http("POST /v1/chat", mock_raw) == 0
  let resp = http_vsys_request("POST", "/v1/chat")
  geis resp > 0 && http_resp_status(resp) == 200
  let sse = sse_parse_all(http_resp_body(resp))
  geis sse_parser_count(sse) == 2
  let j = json_parse(sse_parser_event_data(sse, 0))
  geis json_is_err(j) == 0
  let ok_val = str_from_lit(jval_as_str(jobj_get(j, "ok")))
  geis str_eq(ok_val, "replay") == 1
  geis sse_is_done(sse_parser_event_data(sse, 1)) == 1
  jval_free(j)
  sse_parser_free(sse)
  http_resp_free(resp)

  geis r4_vsys_reset() == 0
  geis r4_vsys_is_enabled() == 0
  geis r4_vsys_get_file("/state.txt") == -1
  geis r4_vsys_get_http("POST /v1/chat") == -1

  r4_print_h(cos_s)
  r4_print_h(":")
  r4_print_h(ok_val)
  str_free(cos_s)
  str_free(ok_val)
  return 0
}
`,
    },
    {
      id: 'agent_traps',
      label: 'Deterministic NaN/Inf/div0 exit(3) and f64/heap UAF exit(2) traps',
      libs: ['mem', 'str'],
      runner: 'traps',
      src: String.raw`
program
extern fn r4_argv(i: Int) -> Int
extern fn r4_f64_from_i32(v: Int) -> Int
extern fn r4_f64_parse(str_h: Int) -> Int
extern fn r4_f64_add(a: Int, b: Int) -> Int
extern fn r4_f64_mul(a: Int, b: Int) -> Int
extern fn r4_f64_div(a: Int, b: Int) -> Int
extern fn r4_f64_sqrt(a: Int) -> Int
extern fn r4_f64_free(id: Int) -> Int
extern fn r4_vsys_set_clock_ms(ms: Int) -> Int

fn main() -> Int {
  let mode = str_to_i32(r4_argv(1))
  if mode == 1 { return r4_f64_div(r4_f64_from_i32(1), r4_f64_from_i32(0)) }
  if mode == 2 { return r4_f64_sqrt(r4_f64_from_i32(-1)) }
  if mode == 3 { return r4_f64_mul(r4_f64_parse("1e308"), r4_f64_from_i32(10)) }
  if mode == 4 { return r4_f64_add(r4_f64_parse("NaN"), r4_f64_from_i32(1)) }
  if mode == 5 {
    let x = r4_f64_from_i32(7)
    r4_f64_free(x)
    return r4_f64_free(x)
  }
  if mode == 6 {
    let x = r4_f64_from_i32(7)
    r4_f64_free(x)
    let y = r4_f64_from_i32(99)
    return r4_f64_add(x, y)
  }
  if mode == 7 {
    let h1 = alloc(16)
    free(h1)
    let h2 = alloc(16)
    set32(h2, 0, 12345)
    return get32(h1, 0)
  }
  if mode == 8 { return r4_vsys_set_clock_ms(-1) }
  return 0
}
`,
    },
  ];
}

function findOpenSslBin() {
  if (fs.existsSync('/usr/bin/openssl')) return '/usr/bin/openssl';
  if (hasCommand('openssl', ['version'])) return 'openssl';
  const winGit = 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe';
  if (process.platform === 'win32' && fs.existsSync(winGit)) return winGit;
  return null;
}

function generateTestCerts(certDir, days = 30) {
  const opensslBin = findOpenSslBin();
  assert(opensslBin, 'openssl binary required to generate ephemeral test TLS certificates');
  fs.mkdirSync(certDir, { recursive: true });
  const extPath = path.join(certDir, 'san.cnf');
  fs.writeFileSync(extPath, [
    '[req]',
    'distinguished_name = dn',
    'x509_extensions = v3_req',
    'prompt = no',
    '[dn]',
    'CN = localhost',
    '[v3_req]',
    'basicConstraints = critical, CA:TRUE',
    'keyUsage = critical, digitalSignature, keyEncipherment, keyCertSign',
    'extendedKeyUsage = serverAuth',
    'subjectAltName = DNS:localhost, IP:127.0.0.1',
    '',
  ].join('\n'));

  const key1 = path.join(certDir, 'server.key');
  const cert1 = path.join(certDir, 'server.crt');
  const key2 = path.join(certDir, 'other-ca.key');
  const cert2 = path.join(certDir, 'other-ca.crt');

  const env = process.platform === 'linux' ? CLEAN_ENV : process.env;
  execFileSync(opensslBin, [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', key1, '-out', cert1, '-days', String(days),
    '-config', extPath, '-extensions', 'v3_req',
  ], { env, stdio: 'pipe', timeout: 15000, windowsHide: true });

  execFileSync(opensslBin, [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', key2, '-out', cert2, '-days', String(days),
    '-subj', '/CN=untrusted-other-ca',
  ], { env, stdio: 'pipe', timeout: 15000, windowsHide: true });

  return { key1, cert1, cert2 };
}

function wsServerFrame(opcode, payloadBuf) {
  const pay = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(payloadBuf, 'utf8');
  const len = pay.length;
  let hdr;
  if (len < 126) {
    hdr = Buffer.from([0x80 | (opcode & 0x0f), len]);
  } else if (len <= 65535) {
    hdr = Buffer.alloc(4);
    hdr[0] = 0x80 | (opcode & 0x0f);
    hdr[1] = 126;
    hdr.writeUInt16BE(len, 2);
  } else {
    hdr = Buffer.alloc(10);
    hdr[0] = 0x80 | (opcode & 0x0f);
    hdr[1] = 127;
    hdr.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([hdr, pay]);
}

function tryParseClientWsFrame(buf) {
  if (buf.length < 2) return null;
  const fin = (buf[0] >> 7) & 1;
  const opcode = buf[0] & 0x0f;
  const masked = (buf[1] >> 7) & 1;
  let len = buf[1] & 0x7f;
  let off = 2;
  if (len === 126) {
    if (buf.length < off + 2) return null;
    len = buf.readUInt16BE(off);
    off += 2;
  } else if (len === 127) {
    if (buf.length < off + 8) return null;
    len = Number(buf.readBigUInt64BE(off));
    off += 8;
  }
  let maskKey = null;
  if (masked) {
    if (buf.length < off + 4) return null;
    maskKey = buf.subarray(off, off + 4);
    off += 4;
  }
  if (buf.length < off + len) return null;
  const payload = Buffer.alloc(len);
  for (let i = 0; i < len; i++) {
    payload[i] = masked ? (buf[off + i] ^ maskKey[i & 3]) : buf[off + i];
  }
  return { fin, opcode, masked, payload, rest: buf.subarray(off + len) };
}

function combineSource(workload) {
  const parts = [];
  for (const lib of workload.libs) {
    parts.push(fs.readFileSync(path.join(STDLIB_S4_DIR, `${lib}.runelle`), 'utf8'));
  }
  parts.push(workload.src);
  return parts.join('\n') + '\n';
}

function compileWorkloadObject(compilers, target, workload, outObjPath) {
  const combined = combineSource(workload);
  const exe = compilers[target];
  const args = target === 'arm64-macho' ? ['--format', 'macho'] : target === 'arm64-elf' ? ['--format', 'elf'] : [];
  const r = runBoundedSync(exe, args, { input: combined, env: compilers.poisonEnv });
  assert.equal(r.status, 0, `${target}:${workload.id} compile failed (exit ${r.status}): ${r.stderr.toString()}`);
  fs.mkdirSync(path.dirname(outObjPath), { recursive: true });
  fs.writeFileSync(outObjPath, r.stdout);
  return r.stdout;
}

function auditWin64CoffWithObjdump(objPath) {
  if (!objPath || process.platform !== 'linux' || !hasCommand('objdump')) return false;
  const hdr = execFileSync('objdump', ['-f', '-h', '-t', '-r', objPath], {
    encoding: 'utf8',
    env: CLEAN_ENV,
    maxBuffer: 32 << 20,
    timeout: 20000,
  });
  if (!/file format pe-x86-64/.test(hdr)) return false;
  assert.match(hdr, /runelle_stage4_entry/);
  if (/RELOCATION RECORDS/.test(hdr)) {
    assert.match(hdr, /IMAGE_REL_AMD64_REL32/);
  }
  const disasm = execFileSync('objdump', ['-d', '-M', 'intel', objPath], {
    encoding: 'utf8',
    env: CLEAN_ENV,
    maxBuffer: 32 << 20,
    timeout: 20000,
  });
  for (const line of disasm.split('\n')) {
    const m = line.match(/^\s*[0-9a-f]+:\s+(?:[0-9a-f]{2}\s+)+\s+(.+)$/);
    if (!m) continue;
    const ins = m[1].trim();
    assert(!/\b(?:rdi|edi|rsi|esi|r12|r12d|r13|r13d)\b/.test(ins), `Win64 clobbered non-volatile reg: ${ins}`);
  }
  assert.match(disasm, /sub\s+rsp,0x28/, 'Entry trampoline must reserve 32B shadow + alignment');
  return true;
}

function validateAndOfflineCheck(target, objPath, objBuf) {
  if (target === 'linux-x64') {
    return { meta: validateStage4Elf64(objBuf, { expectMachine: 62 }), mode: 'offline-elf64-x64' };
  }
  if (target === 'win64-coff') {
    const meta = validateStage4Coff(objBuf);
    const audited = auditWin64CoffWithObjdump(objPath);
    return { meta: { ...meta, objdumpAudited: audited }, mode: audited ? 'offline-coff-objdump' : 'offline-coff-structural' };
  }
  if (target === 'arm64-macho') {
    return { meta: validateStage4MachO(objBuf), mode: 'offline-macho-arm64' };
  }
  if (target === 'arm64-elf') {
    return { meta: validateStage4Elf64(objBuf, { expectMachine: 183 }), mode: 'offline-elf64-arm64' };
  }
  throw new Error(`Unsupported target: ${target}`);
}

function compilePortableAgentRuntimesNative(target, workDir) {
  const baseCopy = path.join(workDir, 'runtime-stage4-portable.c');
  const agentCopy = path.join(workDir, 'runtime-stage4-agent-portable.c');
  fs.copyFileSync(RT_PORTABLE_C, baseCopy);
  fs.copyFileSync(RT_AGENT_PORTABLE_C, agentCopy);

  if (target === 'win64-coff') {
    const rBase = spawnSync('cl.exe', [
      '/nologo', '/std:c11', '/W3', '/O2', '/c', 'runtime-stage4-portable.c', '/Foruntime-stage4-portable.obj',
    ], { cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    if (rBase.error || rBase.status !== 0) {
      throw new Error(`MSVC base runtime compile failed: ${rBase.error ? rBase.error.message : (rBase.stderr || rBase.stdout)}`);
    }
    const rAgent = spawnSync('cl.exe', [
      '/nologo', '/std:c11', '/W4', '/WX', '/O2', '/c', 'runtime-stage4-agent-portable.c', '/Foruntime-stage4-agent-portable.obj',
    ], { cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    if (rAgent.error || rAgent.status !== 0) {
      throw new Error(`MSVC agent runtime compile failed (/W4 /WX): ${rAgent.error ? rAgent.error.message : (rAgent.stderr || rAgent.stdout)}`);
    }
    return {
      rtObj: path.join(workDir, 'runtime-stage4-portable.obj'),
      rtAgentObj: path.join(workDir, 'runtime-stage4-agent-portable.obj'),
      compiler: 'cl.exe',
    };
  }

  const cc = target === 'arm64-macho' ? 'clang' : 'cc';
  const rtObj = path.join(workDir, 'runtime-stage4-portable.o');
  const rtAgentObj = path.join(workDir, 'runtime-stage4-agent-portable.o');
  for (const [src, obj] of [[baseCopy, rtObj], [agentCopy, rtAgentObj]]) {
    const res = spawnSync(cc, [
      '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', src, '-o', obj,
    ], { cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    if (res.error || res.status !== 0) {
      throw new Error(`${cc} compile failed for ${path.basename(src)}: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
    }
  }
  return { rtObj, rtAgentObj, compiler: cc };
}

function linkStage4AgentNative(target, workDir, runtime, objPath, exeBase) {
  if (target === 'win64-coff') {
    const exeName = `${exeBase}.exe`;
    const res = spawnSync('cl.exe', [
      '/nologo', `/Fe${exeName}`, runtime.rtObj, runtime.rtAgentObj, objPath,
      'ws2_32.lib', 'kernel32.lib', 'secur32.lib', 'crypt32.lib', '/link', '/INCREMENTAL:NO',
    ], { cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    if (res.error || res.status !== 0) {
      throw new Error(`MSVC link failed for ${objPath}: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
    }
    return path.join(workDir, exeName);
  }

  if (target === 'arm64-macho') {
    const exePath = path.join(workDir, exeBase);
    const res = spawnSync('clang', [runtime.rtObj, runtime.rtAgentObj, objPath, '-o', exePath], {
      cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000,
    });
    if (res.error || res.status !== 0) {
      throw new Error(`Apple clang link failed for ${objPath}: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
    }
    return exePath;
  }

  const exePath = path.join(workDir, exeBase);
  const res = spawnSync('cc', [runtime.rtObj, runtime.rtAgentObj, objPath, '-Wl,-z,noexecstack', '-o', exePath], {
    cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000,
  });
  if (res.error || res.status !== 0) {
    throw new Error(`cc link failed for ${objPath}: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
  }
  if (hasCommand('readelf')) {
    const ph = execFileSync('readelf', ['-W', '-l', exePath], { encoding: 'utf8', timeout: 15000 });
    assert.match(ph, /GNU_STACK\s+\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+RW\s/, `${exeBase}: GNU_STACK must be RW`);
    const dyn = execFileSync('readelf', ['-d', exePath], { encoding: 'utf8', timeout: 15000 });
    const needed = [...dyn.matchAll(/\(NEEDED\)\s+Shared library:\s+\[([^\]]+)\]/g)].map(m => m[1]);
    if (target === 'linux-x64') {
      assert.deepEqual(needed, ['libc.so.6'], `${exeBase}: expected only libc.so.6 NEEDED, got ${JSON.stringify(needed)}`);
    } else {
      const unexpected = needed.filter(lib => lib !== 'libc.so.6' && lib !== 'ld-linux-aarch64.so.1');
      assert.deepEqual(unexpected, [], `${exeBase}: unexpected NEEDED libs ${JSON.stringify(needed)}`);
      assert(needed.includes('libc.so.6'), `${exeBase}: missing libc.so.6 in NEEDED ${JSON.stringify(needed)}`);
    }
  }
  return exePath;
}

async function runWorkloadNative(runner, exePath, workDir, certs) {
  const env = process.platform === 'linux' ? { ...CLEAN_ENV, TMPDIR: workDir } : { ...process.env };

  if (runner === 'http') {
    const srv = http.createServer((req, res) => {
      if (req.url === '/health') {
        const body = JSON.stringify({ status: 'up', code: 200 });
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          'X-Runelle-Portable': 'ok',
          'Connection': 'close',
        });
        res.end(body);
        return;
      }
      if (req.url === '/chunked') {
        res.writeHead(200, {
          'Content-Type': 'text/plain',
          'Transfer-Encoding': 'chunked',
          'Connection': 'close',
        });
        res.write('hello-');
        res.write('portable-');
        res.end('http');
        return;
      }
      res.writeHead(404, { 'Connection': 'close' });
      res.end('missing');
    });
    await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
    try {
      const r = await runBoundedAsync(exePath, [String(srv.address().port)], { cwd: workDir, env });
      assert.equal(r.status, 0, `agent_http exited ${r.status}: ${normNl(r.stderr.toString())}`);
      assert.equal(normNl(r.stdout.toString('utf8')), 'hello-portable-http');
      return 'native-hardware';
    } finally {
      await new Promise(resolve => srv.close(resolve));
    }
  }

  if (runner === 'https_tls') {
    if (process.platform === 'darwin' && !hasMacOsOpenSsl3()) {
      return 'skipped-missing-openssl-dylib';
    }
    assert(certs && fs.existsSync(certs.key1) && fs.existsSync(certs.cert1) && fs.existsSync(certs.cert2),
      'Missing TLS test certificates');
    const srv = https.createServer({
      key: fs.readFileSync(certs.key1),
      cert: fs.readFileSync(certs.cert1),
      minVersion: 'TLSv1.2',
    }, (req, res) => {
      if (req.url === '/health') {
        const body = JSON.stringify({ status: 'secure' });
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          'Connection': 'close',
        });
        res.end(body);
        return;
      }
      if (req.url === '/stream') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Transfer-Encoding': 'chunked',
          'Cache-Control': 'no-cache',
          'Connection': 'close',
        });
        res.write('data: Hi\n\n');
        setTimeout(() => {
          res.write('data: TLS!\n\n');
          res.write('data: [DONE]\n\n');
          res.end();
        }, 15);
        return;
      }
      res.writeHead(404, { 'Connection': 'close' });
      res.end('missing');
    });
    await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
    try {
      const r = await runBoundedAsync(
        exePath,
        [String(srv.address().port), certs.cert1, certs.cert2],
        { cwd: workDir, env }
      );
      assert.equal(r.status, 0, `agent_https_tls exited ${r.status}: ${normNl(r.stderr.toString())}`);
      const out = normNl(r.stdout.toString('utf8'));
      assert.match(out, /^TLSv1\.[23]:HiTLS!$/, `Unexpected TLS output: ${out}`);
      return `native-hardware(${out.split(':')[0]})`;
    } finally {
      await new Promise(resolve => srv.close(resolve));
    }
  }

  if (runner === 'ws_echo') {
    let sawPong = false;
    let sawBin300 = false;
    const wsSrv = net.createServer(socket => {
      socket.on('error', () => {});
      let upgraded = false;
      let buf = Buffer.alloc(0);
      socket.on('data', chunk => {
        buf = Buffer.concat([buf, chunk]);
        if (!upgraded) {
          const sep = buf.indexOf('\r\n\r\n');
          if (sep < 0) return;
          const hdr = buf.subarray(0, sep).toString('utf8');
          buf = buf.subarray(sep + 4);
          const pathPart = (hdr.split('\r\n')[0] || '').split(' ')[1] || '/';
          const keyMatch = hdr.match(/Sec-WebSocket-Key:\s*([^\r\n]+)/i);
          if (!keyMatch) {
            socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
            return;
          }
          const accept = pathPart === '/bad-accept'
            ? 'AAAAAAAAAAAAAAAAAAAAAAAAAAA='
            : createHash('sha1')
              .update(keyMatch[1].trim() + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
              .digest('base64');
          socket.write(
            'HTTP/1.1 101 Switching Protocols\r\n' +
            'Upgrade: websocket\r\n' +
            'Connection: Upgrade\r\n' +
            `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
          );
          upgraded = true;
          if (pathPart === '/bad-accept') return;
        }
        while (true) {
          const f = tryParseClientWsFrame(buf);
          if (!f) break;
          buf = f.rest;
          assert.equal(f.masked, 1, 'RFC 6455 requires masked client frames');
          if (f.opcode === 0x08) {
            socket.write(wsServerFrame(0x08, f.payload));
            socket.end();
            return;
          }
          if (f.opcode === 0x0a) {
            if (f.payload.toString('utf8') === 'hb-1') sawPong = true;
            continue;
          }
          if (f.opcode === 0x01) {
            socket.write(wsServerFrame(0x09, Buffer.from('hb-1', 'utf8')));
            socket.write(wsServerFrame(0x01, f.payload));
          } else if (f.opcode === 0x02) {
            if (f.payload.length === 300) sawBin300 = true;
            socket.write(wsServerFrame(0x02, f.payload));
          }
        }
      });
    });
    await new Promise(resolve => wsSrv.listen(0, '127.0.0.1', resolve));
    try {
      const r = await runBoundedAsync(exePath, [String(wsSrv.address().port)], { cwd: workDir, env });
      assert.equal(r.status, 0, `agent_ws_echo exited ${r.status}: ${normNl(r.stderr.toString())}`);
      assert.equal(normNl(r.stdout.toString('utf8')), 'portable-ws-ping');
      assert.equal(sawPong, true, 'WebSocket client must auto-reply PONG');
      assert.equal(sawBin300, true, 'WebSocket client must echo 300-byte binary frame');
      return 'native-hardware';
    } finally {
      await new Promise(resolve => wsSrv.close(resolve));
    }
  }

  if (runner === 'proc_pipes') {
    const echoJs = "const fs=require('fs');const d=fs.readFileSync(0,'utf8');process.stdout.write(d.toUpperCase());process.stderr.write('err-ok');process.exit(7);";
    const sleepJs = 'setTimeout(()=>{},5000);';
    const r = runBoundedSync(exePath, [process.execPath, echoJs, sleepJs], { cwd: workDir, env });
    assert.equal(r.status, 0, `agent_proc_pipes exited ${r.status}: ${normNl(r.stderr.toString())}`);
    assert.equal(normNl(r.stdout.toString('utf8')), 'HELLO-PIPE:err-ok');
    return 'native-hardware';
  }

  if (runner === 'f64_vsys') {
    const r = runBoundedSync(exePath, [], { cwd: workDir, env });
    assert.equal(r.status, 0, `agent_f64_vsys exited ${r.status}: ${normNl(r.stderr.toString())}`);
    assert.equal(normNl(r.stdout.toString('utf8')), '0.974632:replay');
    return 'native-hardware';
  }

  if (runner === 'traps') {
    const cases = [
      ['1', 3, 'f64 div by zero'],
      ['2', 3, 'f64 sqrt(-1)'],
      ['3', 3, 'f64 overflow'],
      ['4', 3, 'f64 add(NaN,1)'],
      ['5', 2, 'f64 double-free'],
      ['6', 2, 'f64 use-after-free'],
      ['7', 2, 'managed heap UAF'],
      ['8', 2, 'negative vsys clock'],
    ];
    for (const [mode, wantExit, label] of cases) {
      const r = runBoundedSync(exePath, [mode], { cwd: workDir, env });
      assert.equal(r.status, wantExit, `${label}: expected exit ${wantExit}, got ${r.status}`);
    }
    return 'native-hardware(8/8 traps)';
  }

  throw new Error(`Unknown workload runner: ${runner}`);
}

// ============================================================================
// Top-Level Workflows: Emit Bundle / Verify Bundle / Direct Run
// ============================================================================

function runEmitBundle(bundleDir, selectedTarget) {
  const startAll = Date.now();
  const targets = selectedTarget ? [selectedTarget] : [...VALID_TARGETS];
  const workloads = buildStage4AgentWorkloads();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s4a-emit-'));

  try {
    fs.mkdirSync(bundleDir, { recursive: true });
    const compilers = bootstrapStage4Compilers(tmp, targets);

    const certDir = path.join(bundleDir, 'certs');
    const certs = generateTestCerts(certDir, 30);
    const certMeta = {
      key1: { path: 'certs/server.key', sha256: sha256(fs.readFileSync(certs.key1)) },
      cert1: { path: 'certs/server.crt', sha256: sha256(fs.readFileSync(certs.cert1)) },
      cert2: { path: 'certs/other-ca.crt', sha256: sha256(fs.readFileSync(certs.cert2)) },
    };

    const targetEntries = {};
    for (const tgt of targets) {
      const ext = objectExtFor(tgt);
      const items = [];
      for (const w of workloads) {
        const relObj = path.posix.join(tgt, `${w.id}${ext}`);
        const absObj = path.join(bundleDir, relObj);
        const buf = compileWorkloadObject(compilers, tgt, w, absObj);
        const { meta, mode } = validateAndOfflineCheck(tgt, absObj, buf);
        items.push({
          id: w.id,
          label: w.label,
          runner: w.runner,
          objectPath: relObj,
          objectBytes: buf.length,
          textBytes: meta.textSize,
          relocations: meta.relocations,
          sha256: sha256(buf),
          offlineMode: mode,
        });
      }
      targetEntries[tgt] = items;
    }

    const manifest = {
      schema: 'runelle.stage4-agent-cross-bundle.v1',
      timestamp: new Date().toISOString(),
      hostPlatform: process.platform,
      hostArch: process.arch,
      targets,
      workloadsPerTarget: workloads.length,
      certs: certMeta,
      entries: targetEntries,
    };
    fs.writeFileSync(path.join(bundleDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

    return {
      schema: 'runelle.stage4-agent-cross-verify.v1',
      mode: 'emit-bundle',
      bundleDir,
      targets,
      workloadsPerTarget: workloads.length,
      totalObjects: targets.length * workloads.length,
      totalDurationMs: Date.now() - startAll,
      passed: true,
      entries: targetEntries,
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function runVerifyBundle(bundleDir, target, compileOnly) {
  const startAll = Date.now();
  const manifestPath = path.join(bundleDir, 'manifest.json');
  assert(fs.existsSync(manifestPath), `Missing bundle manifest: ${manifestPath}`);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.equal(manifest.schema, 'runelle.stage4-agent-cross-bundle.v1');
  const items = manifest.entries[target];
  assert(Array.isArray(items) && items.length > 0, `Bundle has no objects for target '${target}'`);

  let certs = null;
  if (manifest.certs) {
    certs = {};
    for (const k of ['key1', 'cert1', 'cert2']) {
      const entry = manifest.certs[k];
      assert(entry && entry.path && entry.sha256, `Missing cert metadata for ${k}`);
      const abs = path.join(bundleDir, entry.path);
      assert(fs.existsSync(abs), `Missing bundled cert file: ${abs}`);
      assert.equal(sha256(fs.readFileSync(abs)), entry.sha256, `SHA-256 mismatch for ${entry.path}`);
      certs[k] = abs;
    }
  }

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), `runelle-s4a-verify-${target}-`));
  try {
    let runtime = null;
    if (!compileOnly) {
      runtime = compilePortableAgentRuntimesNative(target, workDir);
    }

    const results = [];
    for (const item of items) {
      const t0 = Date.now();
      const absObj = path.join(bundleDir, item.objectPath);
      assert(fs.existsSync(absObj), `Missing bundled object: ${absObj}`);
      const buf = fs.readFileSync(absObj);
      assert.equal(sha256(buf), item.sha256, `SHA-256 mismatch for ${item.objectPath}`);

      const { meta, mode } = validateAndOfflineCheck(target, absObj, buf);
      let execMode = mode;
      if (!compileOnly) {
        const exePath = linkStage4AgentNative(target, workDir, runtime, absObj, `s4a_${item.id}`);
        execMode = await runWorkloadNative(item.runner, exePath, workDir, certs);
      }

      results.push({
        id: item.id,
        label: item.label,
        format: meta.format,
        objectBytes: buf.length,
        textBytes: meta.textSize,
        relocations: meta.relocations,
        executionMode: execMode,
        durationMs: Date.now() - t0,
        passed: true,
      });
    }

    return {
      schema: 'runelle.stage4-agent-cross-verify.v1',
      mode: 'verify-bundle',
      hostPlatform: process.platform,
      hostArch: process.arch,
      target,
      compileOnly,
      nativeExecuted: !compileOnly,
      compiler: runtime ? runtime.compiler : null,
      totalWorkloads: results.length,
      totalDurationMs: Date.now() - startAll,
      passed: true,
      workloads: results,
    };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

async function runDirectTarget(target, compileOnly) {
  const startAll = Date.now();
  const workloads = buildStage4AgentWorkloads();
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), `runelle-s4a-cross-${target}-`));

  try {
    const compilers = bootstrapStage4Compilers(workDir, [target]);
    let runtime = null;
    let certs = null;
    if (!compileOnly) {
      runtime = compilePortableAgentRuntimesNative(target, workDir);
      certs = generateTestCerts(path.join(workDir, 'certs'), 1);
    }

    const ext = objectExtFor(target);
    const results = [];
    for (const w of workloads) {
      const t0 = Date.now();
      const objPath = path.join(workDir, `${w.id}${ext}`);
      const buf = compileWorkloadObject(compilers, target, w, objPath);
      const { meta, mode } = validateAndOfflineCheck(target, objPath, buf);

      let execMode = mode;
      if (!compileOnly) {
        const exePath = linkStage4AgentNative(target, workDir, runtime, objPath, `s4a_${w.id}`);
        execMode = await runWorkloadNative(w.runner, exePath, workDir, certs);
      }

      results.push({
        id: w.id,
        label: w.label,
        format: meta.format,
        objectBytes: buf.length,
        textBytes: meta.textSize,
        relocations: meta.relocations,
        executionMode: execMode,
        durationMs: Date.now() - t0,
        passed: true,
      });
    }

    return {
      schema: 'runelle.stage4-agent-cross-verify.v1',
      mode: 'direct',
      hostPlatform: process.platform,
      hostArch: process.arch,
      target,
      compileOnly,
      nativeExecuted: !compileOnly,
      compiler: runtime ? runtime.compiler : null,
      totalWorkloads: results.length,
      totalDurationMs: Date.now() - startAll,
      passed: true,
      workloads: results,
    };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

async function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  let report;
  if (opts.emitBundle) {
    report = runEmitBundle(opts.emitBundle, opts.target);
  } else if (opts.verifyBundle) {
    report = await runVerifyBundle(opts.verifyBundle, opts.target, opts.compileOnly);
  } else {
    report = await runDirectTarget(opts.target, opts.compileOnly);
  }

  if (opts.outPath) {
    fs.mkdirSync(path.dirname(opts.outPath), { recursive: true });
    fs.writeFileSync(opts.outPath, JSON.stringify(report, null, 2) + '\n');
  }

  if (opts.jsonOnly) {
    console.log(JSON.stringify(report, null, 2));
  } else if (report.mode === 'emit-bundle') {
    for (const tgt of report.targets) {
      const items = report.entries[tgt];
      console.log(
        `[EMIT PASS] ${tgt.padEnd(12)} | objects=${items.length} | ` +
        `totalBytes=${items.reduce((a, b) => a + b.objectBytes, 0)}`
      );
    }
    console.log(
      `\nSTAGE4-AGENT-BUNDLE EMITTED: dir=${report.bundleDir} targets=${report.targets.join(',')} ` +
      `objects=${report.totalObjects} duration=${(report.totalDurationMs / 1000).toFixed(2)}s`
    );
  } else {
    for (const w of report.workloads) {
      console.log(
        `[PASS] ${w.id.padEnd(18)} | ${w.format.padEnd(13)} | ` +
        `obj=${String(w.objectBytes).padStart(6)}B | .text=${String(w.textBytes).padStart(5)}B | ` +
        `relocs=${String(w.relocations).padStart(3)} | mode=${w.executionMode}`
      );
    }
    console.log(
      `\nSTAGE4-AGENT-CROSS-VERIFY PASS: target=${report.target} host=${report.hostPlatform}/${report.hostArch} ` +
      `nativeExecuted=${report.nativeExecuted} workloads=${report.totalWorkloads}/${report.totalWorkloads} ` +
      `duration=${(report.totalDurationMs / 1000).toFixed(2)}s`
    );
  }
  return 0;
}

if (require.main === module) {
  main().then(code => {
    process.exitCode = code;
  }).catch(err => {
    console.error('STAGE4-AGENT-CROSS-VERIFY FAIL:', err?.message || String(err));
    process.exitCode = 1;
  });
}

module.exports = {
  buildStage4AgentWorkloads,
  parseArgs,
  runEmitBundle,
  runVerifyBundle,
  runDirectTarget,
  compilePortableAgentRuntimesNative,
  linkStage4AgentNative,
};
