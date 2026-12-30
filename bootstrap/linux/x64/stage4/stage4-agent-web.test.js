'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const https = require('node:https');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const BOOT_DIR = path.join(REPO_ROOT, 'bootstrap');
const X64_DIR = path.join(BOOT_DIR, 'linux', 'x64');
const STAGE4_DIR = __dirname;
const STDLIB_S4_DIR = path.join(REPO_ROOT, 'stdlib', 'stage4');

const RT4_SRC_PATH = path.join(STAGE4_DIR, 'runtime-stage4.c');
const RT4_AGENT_SRC_PATH = path.join(STAGE4_DIR, 'runtime-stage4-agent.c');
const STAGE4_BUILD_SH = path.join(STAGE4_DIR, 'stage4-build.sh');
const RUNELLEC3_SRC_PATH = path.join(X64_DIR, 'runellec.runelle');

const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };
const SKIP = process.platform !== 'linux' || process.arch !== 'x64';

function runBoundedSync(exe, args = [], opts = {}) {
  const { input, cwd, env = CLEAN_ENV } = opts;
  const r = spawnSync('/usr/bin/timeout', [
    '20s',
    '/usr/bin/setpriv', '--no-new-privs',
    '/usr/bin/prlimit', '--cpu=10', '--',
    exe, ...args,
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

function runBoundedAsync(exe, args = [], opts = {}) {
  const { cwd, env = CLEAN_ENV } = opts;
  return new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/timeout', [
      '20s',
      '/usr/bin/setpriv', '--no-new-privs',
      '/usr/bin/prlimit', '--cpu=10', '--',
      exe, ...args,
    ], { cwd, env });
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

function runSh(scriptPath, args = [], opts = {}) {
  const { cwd, env } = opts;
  const r = spawnSync('/bin/sh', [scriptPath, ...args], {
    cwd,
    env,
    maxBuffer: 32 << 20,
    timeout: 20000,
  });
  if (r.error) throw r.error;
  return r;
}

function assertCleanElfExe(exePath, env) {
  const ph = execFileSync('readelf', ['-lW', exePath], { encoding: 'utf8', env, timeout: 15000 });
  assert.match(ph, /GNU_STACK.* RW /, `${exePath} must have non-executable GNU_STACK RW`);
  const dyn = execFileSync('readelf', ['-d', exePath], { encoding: 'utf8', env, timeout: 15000 });
  const needed = dyn.split('\n').filter(l => l.includes('(NEEDED)'));
  assert.equal(needed.length, 1, `expected only libc.so.6 NEEDED in ${exePath}, got:\n${needed.join('\n')}`);
  assert.match(needed[0], /\[libc\.so\.6\]/);
}

function bootstrapRunellec3(rootDir, env) {
  const dir = path.join(rootDir, 'rc3-seed');
  fs.mkdirSync(dir);
  const entrySrc = fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'entry.S'), 'utf8')
    .replace(/^\.endmacro$/gm, '.endm');
  const runtimeSrc = fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'runtime.c'));
  fs.writeFileSync(path.join(dir, 'entry.S'), entrySrc);
  fs.writeFileSync(path.join(dir, 'runtime.c'), runtimeSrc);

  const entryObj = path.join(dir, 'entry.o');
  const runtimeObj = path.join(dir, 'runtime.o');
  const rt4Obj = path.join(dir, 'runtime-stage4.o');
  const rt4AgentObj = path.join(dir, 'runtime-stage4-agent.o');

  execFileSync('cc', [
    '-c', 'entry.S', '-D__exit=_exit',
    ...['start', 'read', 'write', 'get', 'put', 'abort'].map(s => `-D_runelle_${s}=runelle_${s}`),
    '-o', entryObj,
  ], { cwd: dir, env, timeout: 15000 });
  execFileSync('cc', ['-O2', '-c', 'runtime.c', '-o', runtimeObj], { cwd: dir, env, timeout: 15000 });
  execFileSync('cc', [
    '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT4_SRC_PATH, '-o', rt4Obj,
  ], { cwd: dir, env, timeout: 15000 });
  execFileSync('cc', [
    '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT4_AGENT_SRC_PATH, '-o', rt4AgentObj,
  ], { cwd: dir, env, timeout: 15000 });

  const snapSrc = fs.readFileSync(path.join(BOOT_DIR, 'compiler.runelle'));
  const histSrc = fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'compiler-f8228236.runelle'));
  const seedJs = fs.readFileSync(path.join(BOOT_DIR, 'seed.js'));
  const rc3Src = fs.readFileSync(RUNELLEC3_SRC_PATH);
  fs.writeFileSync(path.join(dir, 'seed.js'), seedJs);
  fs.writeFileSync(path.join(dir, 'hist.runelle'), histSrc);
  execFileSync(process.execPath, ['seed.js', 'hist.runelle', 'seed.bin'], { cwd: dir, timeout: 15000 });

  const wrapLink = (name, raw) => {
    fs.writeFileSync(path.join(dir, `${name}.raw`), raw);
    execFileSync('as', ['--64', '-o', `${name}.o`], {
      cwd: dir, env,
      input: `.section .runelle,"ax",@progbits\n.globl _blobcode\n_blobcode:\n.incbin "${name}.raw"\n`,
      timeout: 15000,
    });
    execFileSync('cc', [runtimeObj, entryObj, `${name}.o`, '-Wl,-z,noexecstack', '-o', name], {
      cwd: dir, env, timeout: 15000,
    });
    return path.join(dir, name);
  };
  const mustRun = (exe, input) => {
    const r = runBoundedSync(exe, [], { input, cwd: dir, env });
    assert.equal(r.status, 0, `${exe} exited ${r.status}: ${r.stderr.toString()}`);
    return r.stdout;
  };

  const s0 = wrapLink('s0', fs.readFileSync(path.join(dir, 'seed.bin')));
  const hist = wrapLink('hist', mustRun(s0, histSrc));
  const s1 = wrapLink('s1', mustRun(hist, snapSrc));
  const s3 = wrapLink('s3', mustRun(s1, snapSrc));
  const rc1 = wrapLink('rc1', mustRun(s3, rc3Src));

  const rc2Obj = path.join(dir, 'rc2.o');
  fs.writeFileSync(rc2Obj, mustRun(rc1, rc3Src));
  execFileSync('cc', [runtimeObj, entryObj, rc2Obj, '-Wl,-z,noexecstack', '-o', 'rc2'], { cwd: dir, env, timeout: 15000 });

  const rc3Obj = path.join(dir, 'rc3.o');
  fs.writeFileSync(rc3Obj, mustRun(path.join(dir, 'rc2'), rc3Src));
  execFileSync('cc', [runtimeObj, entryObj, rc3Obj, '-Wl,-z,noexecstack', '-o', 'rc3'], { cwd: dir, env, timeout: 15000 });

  return {
    rc3Exe: path.join(dir, 'rc3'),
    entryObj,
    rt4Obj,
    rt4AgentObj,
  };
}

// Helper: RFC 6455 unmasked server frame encoder for loopback mock server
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

// Helper: RFC 6455 masked client frame parser
function tryParseClientWsFrame(buf) {
  if (buf.length < 2) return null;
  const b0 = buf[0];
  const b1 = buf[1];
  const fin = (b0 >> 7) & 1;
  const opcode = b0 & 0x0f;
  const masked = (b1 >> 7) & 1;
  let len = b1 & 0x7f;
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
  return {
    fin,
    opcode,
    masked,
    payload,
    rest: buf.subarray(off + len),
  };
}

function generateTestCerts(certDir, env) {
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

  execFileSync('/usr/bin/openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', key1, '-out', cert1, '-days', '1',
    '-config', extPath, '-extensions', 'v3_req',
  ], { env, stdio: 'pipe', timeout: 15000 });

  execFileSync('/usr/bin/openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', key2, '-out', cert2, '-days', '1',
    '-subj', '/CN=untrusted-other-ca',
  ], { env, stdio: 'pipe', timeout: 15000 });

  return { key1, cert1, key2, cert2 };
}

test.describe('Runelle Stage-4 Native AI Agent, Web Automation, TLS 1.3, WebSocket/CDP, MCP & Virtual-I/O', { skip: SKIP }, () => {
  let tmp;
  let poisonDir;
  let cleanEnv;
  let poisonEnv;
  let rt4Obj;
  let rt4AgentObj;
  let rc4Exe;

  const stdlibPath = name => path.join(STDLIB_S4_DIR, `${name}.runelle`);

  function buildAgentExe(name, src, libs = []) {
    const srcPath = path.join(tmp, `${name}.runelle`);
    const objPath = path.join(tmp, `${name}.o`);
    const exePath = path.join(tmp, name);
    fs.writeFileSync(srcPath, src);
    const r = runSh(STAGE4_BUILD_SH, [
      'build',
      '--rc4', rc4Exe,
      ...libs.flatMap(l => ['--lib', l]),
      srcPath,
      '--emit-obj', objPath,
    ], { cwd: tmp, env: poisonEnv });
    assert.equal(r.status, 0, `rc4_3 compile(${name}) failed (${r.status}): ${r.stderr.toString()}`);

    execFileSync('cc', [
      rt4Obj, rt4AgentObj, objPath, '-Wl,-z,noexecstack', '-o', exePath,
    ], { cwd: tmp, env: poisonEnv, timeout: 15000 });
    assertCleanElfExe(exePath, cleanEnv);
    return exePath;
  }

  test.before(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s4-agent-web-'));
    poisonDir = path.join(tmp, 'poison');
    fs.mkdirSync(poisonDir);
    cleanEnv = { ...CLEAN_ENV, TMPDIR: tmp };
    poisonEnv = { PATH: `${poisonDir}:/usr/bin:/bin`, LC_ALL: 'C', TMPDIR: tmp };

    for (const tool of ['node', 'rustc', 'as']) {
      fs.writeFileSync(
        path.join(poisonDir, tool),
        `#!/bin/sh\necho "FORBIDDEN_TOOL_INVOKED:${tool}" >&2\nexit 99\n`,
        { mode: 0o755 }
      );
    }

    const seeded = bootstrapRunellec3(tmp, cleanEnv);
    rt4Obj = seeded.rt4Obj;
    rt4AgentObj = seeded.rt4AgentObj;

    const s4Dir = path.join(tmp, 's4');
    const bootRes = runSh(STAGE4_BUILD_SH, [
      'bootstrap',
      '--runellec3', seeded.rc3Exe,
      '--entry-obj', seeded.entryObj,
      '--runtime-obj', rt4Obj,
      '--out-dir', s4Dir,
    ], { cwd: tmp, env: poisonEnv });
    assert.equal(bootRes.status, 0, `Stage-4 bootstrap failed: ${bootRes.stderr.toString()}`);
    rc4Exe = path.join(s4Dir, 'rc4_3');
  });

  test.after(() => {
    if (tmp && fs.existsSync(tmp)) {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('1. Real loopback TLS 1.3 HTTPS + strict CA fail-closed + chunked SSE LLM token streaming', async () => {
    const certs = generateTestCerts(path.join(tmp, 'certs'), cleanEnv);
    const server = https.createServer({
      key: fs.readFileSync(certs.key1),
      cert: fs.readFileSync(certs.cert1),
      minVersion: 'TLSv1.3',
      maxVersion: 'TLSv1.3',
    }, (req, res) => {
      if (req.url === '/health') {
        const body = JSON.stringify({ status: 'ok', version: 4 });
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          'X-Runelle-Agent': 'stage4-tls13',
          'Connection': 'close',
        });
        res.end(body);
        return;
      }
      if (req.url === '/v1/chat/stream') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Transfer-Encoding': 'chunked',
          'Cache-Control': 'no-cache',
          'Connection': 'close',
        });
        res.write(': keepalive comment\n\n');
        res.write('event: token\ndata: {"delta":"Hello"}\n\n');
        setTimeout(() => {
          res.write('event: token\ndata: {"delta":", "}\n\n');
          setTimeout(() => {
            res.write('event: token\ndata: {"delta":"Runelle!"}\n\n');
            res.write('data: [DONE]\n\n');
            res.end();
          }, 15);
        }, 15);
        return;
      }
      res.writeHead(404, { 'Connection': 'close' });
      res.end('not found');
    });

    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;

    try {
      const exe = buildAgentExe('test_tls_sse', String.raw`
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
          let host = "localhost"

          // 1. Verify mismatched CA fails closed under verify_mode=1
          let fd_bad = r4_net_connect(host, port, 5000)
          geis fd_bad > 0
          let tls_bad = r4_tls_connect(fd_bad, host, bad_ca, 1)
          geis tls_bad < 0
          r4_net_close(fd_bad)

          // 2. Verify mismatched hostname fails closed even with valid CA
          let fd_host = r4_net_connect(host, port, 5000)
          geis fd_host > 0
          let tls_host = r4_tls_connect(fd_host, "wrong.example.test", good_ca, 1)
          geis tls_host < 0
          r4_net_close(fd_host)

          // 3. Verify valid TLS 1.3 handshake + /health JSON response via Content-Length
          let fd_v = r4_net_connect(host, port, 5000)
          geis fd_v > 0
          let tls_v = r4_tls_connect(fd_v, host, good_ca, 1)
          geis tls_v > 0
          let ver = r4_tls_version(tls_v)
          geis str_eq(ver, "TLSv1.3") == 1
          str_free(ver)
          r4_tls_close(tls_v)

          let resp_h = http_get_https(host, port, "/health", good_ca, 1)
          geis resp_h > 0
          geis http_resp_status(resp_h) == 200
          geis http_resp_is_chunked(resp_h) == 0
          let hdr_agent = http_resp_header(resp_h, "X-Runelle-Agent")
          geis hdr_agent > 0 && str_eq(hdr_agent, "stage4-tls13") == 1
          let hjson = json_parse(http_resp_body(resp_h))
          geis json_is_err(hjson) == 0
          geis str_eq(jval_as_str(jobj_get(hjson, "status")), "ok") == 1
          geis jval_as_int(jobj_get(hjson, "version")) == 4
          jval_free(hjson)
          http_resp_free(resp_h)

          // 4. Live incremental chunked TLS 1.3 SSE streaming
          let fd_s = r4_net_connect(host, port, 5000)
          geis fd_s > 0
          let tls_s = r4_tls_connect(fd_s, host, good_ca, 1)
          geis tls_s > 0
          let req_s = http_build_request("GET", "/v1/chat/stream", host, "Accept: text/event-stream", 0)
          geis r4_tls_send(tls_s, req_s) > 0
          str_free(req_s)

          let hdr_buf = buf_new()
          let cdec = http_chunk_dec_new()
          let sse = sse_parser_new()
          let mut headers_done = 0
          let mut saw_done = 0
          let mut next_ev_idx = 0
          let assembled = buf_new()

          while saw_done == 0 {
            let pr = r4_poll_readable(tls_s, 5000)
            geis pr == 1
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
                let hresp = http_parse_headers(hdr_only)
                geis hresp > 0 && http_resp_status(hresp) == 200
                geis http_resp_is_chunked(hresp) == 1
                let ct = http_resp_header(hresp, "content-type")
                geis ct > 0 && str_eq(ct, "text/event-stream") == 1
                http_resp_free(hresp)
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
            while next_ev_idx < sse_parser_count(sse) {
              let ev_t = sse_parser_event_type(sse, next_ev_idx)
              let ev_d = sse_parser_event_data(sse, next_ev_idx)
              if sse_is_done(ev_d) != 0 {
                geis str_eq(ev_t, "message") == 1
                saw_done = 1
              } else {
                geis str_eq(ev_t, "token") == 1
                let j = json_parse(ev_d)
                geis json_is_err(j) == 0
                buf_push_str(assembled, jval_as_str(jobj_get(j, "delta")))
                jval_free(j)
              }
              next_ev_idx = next_ev_idx + 1
            }
            if http_chunk_dec_done(cdec) != 0 { break }
          }
          r4_tls_close(tls_s)
          sse_parser_finish(sse)
          geis saw_done == 1
          geis sse_parser_count(sse) == 4
          let text = buf_to_str(assembled)
          geis str_eq(text, "Hello, Runelle!") == 1
          // 5. Verify one-shot http_get_https on chunked /v1/chat/stream + sse_parse_all
          let resp_sse = http_get_https(host, port, "/v1/chat/stream", good_ca, 1)
          geis resp_sse > 0 && http_resp_status(resp_sse) == 200 && http_resp_is_chunked(resp_sse) == 1
          let sse2 = sse_parse_all(http_resp_body(resp_sse))
          geis sse_parser_count(sse2) == 4
          geis sse_is_done(sse_parser_event_data(sse2, 3)) == 1
          sse_parser_free(sse2)
          http_resp_free(resp_sse)

          // 6. Verify refused loopback port fails cleanly
          geis r4_net_connect("127.0.0.1", 1, 200) < 0

          r4_print_h(text)
          str_free(text)
          buf_free(assembled)
          sse_parser_free(sse)
          http_chunk_dec_free(cdec)
          buf_free(hdr_buf)
          return 0
        }
      `, [
        stdlibPath('buf'),
        stdlibPath('vec'),
        stdlibPath('str'),
        stdlibPath('hashmap'),
        stdlibPath('json_dom'),
        stdlibPath('http'),
      ]);

      const r = await runBoundedAsync(exe, [String(port), certs.cert1, certs.cert2], { env: cleanEnv });
      assert.equal(r.status, 0, `TLS 1.3 SSE test exited ${r.status}, stderr: ${r.stderr.toString()}`);
      assert.equal(r.stdout.toString('utf8'), 'Hello, Runelle!');
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  });

  test('2. Real loopback RFC 6455 WebSocket + CDP browser automation + HTML DOM parser', async () => {
    let clickCount = 0;
    let lastClickCoords = null;
    let currentUrl = 'about:blank';
    let sawValidPong = false;
    let sawLargeEcho = false;

    function buildMockHtml() {
      return [
        '<!DOCTYPE html>',
        '<html><head><meta charset="utf-8"><title>Runelle Agent Portal</title>',
        '<script>if (1 < 2 && 3 > 0) { console.log("ok"); }</script></head>',
        '<body>',
        '<!-- synthetic browser page -->',
        '<main id="app" class="container primary">',
        '<h1 class="title">Welcome &amp; Ready &#39;26</h1>',
        '<div class="card card-item"><p>Clicks: <span id="status" data-role="counter">',
        String(clickCount),
        '</span></p><br><img src="/logo.png" alt="logo" /></div>',
        '<button id="submit-btn" class="btn primary" data-action="launch">Launch &lt;Now&gt;</button>',
        '<div class="btn-large">Not exact btn class</div>',
        '</main></body></html>',
      ].join('');
    }

    // Raw RFC 6455 TCP WebSocket server implementing CDP JSON-RPC + PING/PONG + bad-accept route
    const wsServer = net.createServer(socket => {
      let upgraded = false;
      let buf = Buffer.alloc(0);

      socket.on('data', chunk => {
        buf = Buffer.concat([buf, chunk]);
        if (!upgraded) {
          const sep = buf.indexOf('\r\n\r\n');
          if (sep < 0) return;
          const hdrText = buf.subarray(0, sep).toString('utf8');
          buf = buf.subarray(sep + 4);
          const reqLine = hdrText.split('\r\n')[0];
          const pathPart = reqLine.split(' ')[1] || '/';
          const keyMatch = hdrText.match(/Sec-WebSocket-Key:\s*([^\r\n]+)/i);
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
          const frame = tryParseClientWsFrame(buf);
          if (!frame) break;
          buf = frame.rest;
          assert.equal(frame.masked, 1, 'RFC 6455 requires all client frames to be masked');

          if (frame.opcode === 0x08) {
            socket.write(wsServerFrame(0x08, frame.payload));
            socket.end();
            return;
          }
          if (frame.opcode === 0x09) {
            socket.write(wsServerFrame(0x0a, frame.payload));
            continue;
          }
          if (frame.opcode === 0x0a) {
            if (frame.payload.toString('utf8') === 'hb-42') sawValidPong = true;
            continue;
          }
          if (frame.opcode === 0x02) {
            if (frame.payload.length === 300) sawLargeEcho = true;
            socket.write(wsServerFrame(0x02, frame.payload));
            continue;
          }
          if (frame.opcode === 0x01) {
            const msg = JSON.parse(frame.payload.toString('utf8'));
            const { id, method, params = {} } = msg;
            if (method === 'Page.navigate') {
              currentUrl = params.url;
              // Send a PING + an async CDP event BEFORE the response to test auto-PONG and event skipping!
              socket.write(wsServerFrame(0x09, Buffer.from('hb-42', 'utf8')));
              socket.write(wsServerFrame(0x01, JSON.stringify({
                method: 'Page.loadEventFired',
                params: { timestamp: 12345 },
              })));
              socket.write(wsServerFrame(0x01, JSON.stringify({
                id,
                result: { frameId: 'FRAME-42' },
              })));
            } else if (method === 'DOM.getDocument') {
              socket.write(wsServerFrame(0x01, JSON.stringify({
                id,
                result: { root: { nodeId: 1 } },
              })));
            } else if (method === 'DOM.querySelector') {
              const nid = params.selector === '#submit-btn' ? 7 : 0;
              socket.write(wsServerFrame(0x01, JSON.stringify({
                id,
                result: { nodeId: nid },
              })));
            } else if (method === 'Runtime.evaluate') {
              let value = null;
              if (params.expression === 'document.title') value = 'Runelle Agent Portal';
              else if (params.expression === 'location.href') value = currentUrl;
              else if (params.expression === 'clickCount') value = clickCount;
              socket.write(wsServerFrame(0x01, JSON.stringify({
                id,
                result: { result: { type: typeof value, value } },
              })));
            } else if (method === 'Input.dispatchMouseEvent') {
              if (params.type === 'mouseReleased') {
                clickCount += 1;
                lastClickCoords = [params.x, params.y];
              }
              socket.write(wsServerFrame(0x01, JSON.stringify({ id, result: {} })));
            } else if (method === 'DOM.getOuterHTML') {
              socket.write(wsServerFrame(0x01, JSON.stringify({
                id,
                result: { outerHTML: buildMockHtml() },
              })));
            } else {
              socket.write(wsServerFrame(0x01, JSON.stringify({
                id,
                error: { code: -32601, message: `unknown CDP method: ${method}` },
              })));
            }
          }
        }
      });
    });

    await new Promise(resolve => wsServer.listen(0, '127.0.0.1', resolve));
    const port = wsServer.address().port;

    try {
      const exe = buildAgentExe('test_ws_cdp_html', String.raw`
        program
        extern fn r4_alloc(bytes: Int) -> Int
        extern fn r4_set8(h: Int, idx: Int, v: Int) -> Int
        extern fn r4_get8(h: Int, idx: Int) -> Int
        extern fn r4_free(h: Int) -> Int
        extern fn r4_argv(i: Int) -> Int
        extern fn r4_print_h(h: Int) -> Int

        fn main() -> Int {
          let port = str_to_i32(r4_argv(1))

          // 1. Exact RFC 6455 Section 1.3 SHA-1 + Base64 handshake test vector
          let rfc_acc = ws_compute_accept("dGhlIHNhbXBsZSBub25jZQ==")
          geis str_eq(rfc_acc, "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=") == 1
          str_free(rfc_acc)

          // 2. Reject invalid Sec-WebSocket-Accept (fail-closed)
          let bad_ws = ws_connect("127.0.0.1", port, "/bad-accept", 5000)
          geis bad_ws < 0

          // 3. Test 16-bit extended length (> 125 byte) binary WebSocket round-trip
          let ws_bin = ws_connect("127.0.0.1", port, "/echo", 5000)
          geis ws_bin > 0
          let big = r4_alloc(300)
          let mut bi = 0
          while bi < 300 {
            r4_set8(big, bi, (bi * 7 + 13) & 255)
            bi = bi + 1
          }
          geis ws_send_binary(ws_bin, big) > 0
          let bf = ws_recv_message(ws_bin, 5000)
          geis bf > 0 && ws_frame_opcode(bf) == WS_OP_BIN
          let bpay = ws_frame_payload(bf)
          geis str_len(bpay) == 300
          bi = 0
          while bi < 300 {
            geis r4_get8(bpay, bi) == ((bi * 7 + 13) & 255)
            bi = bi + 1
          }
          ws_frame_free(bf)
          r4_free(big)
          ws_close(ws_bin)

          // 4. Full CDP browser automation session
          let cdp = cdp_connect("127.0.0.1", port, "/devtools/page/1")
          geis cdp > 0

          let fid = cdp_navigate(cdp, "https://agent.runelle.local/dashboard")
          geis fid > 0 && str_eq(fid, "FRAME-42") == 1
          str_free(fid)

          let title = cdp_eval(cdp, "document.title")
          geis title > 0 && str_eq(title, "Runelle Agent Portal") == 1
          str_free(title)

          let cur_url = cdp_eval(cdp, "location.href")
          geis cur_url > 0 && str_eq(cur_url, "https://agent.runelle.local/dashboard") == 1
          str_free(cur_url)

          let btn_nid = cdp_query_selector(cdp, "#submit-btn")
          geis btn_nid == 7

          geis cdp_click(cdp, 120, 48) == 0
          geis cdp_click(cdp, 120, 48) == 0

          let clicks = cdp_eval(cdp, "clickCount")
          geis clicks > 0 && str_eq(clicks, "2") == 1
          str_free(clicks)

          let html_src = cdp_get_html(cdp, 0)
          geis html_src > 0
          cdp_close(cdp)

          // 5. Parse live CDP HTML with pure-Runelle html.runelle
          let doc = html_parse(html_src)
          str_free(html_src)

          let status_id = html_query_id(doc, "status")
          geis status_id > 0
          let status_txt = html_text(doc, status_id)
          geis str_eq(status_txt, "2") == 1
          str_free(status_txt)
          let role_attr = html_attr(doc, status_id, "DATA-ROLE")
          geis role_attr > 0 && str_eq(role_attr, "counter") == 1
          str_free(role_attr)

          let h1s = html_query_tag(doc, "H1")
          geis vec_len(h1s) == 1
          let h1_txt = html_text(doc, vec_get(h1s, 0))
          geis str_eq(h1_txt, "Welcome & Ready '26") == 1
          str_free(h1_txt)
          vec_free(h1s)

          // Class query must match exact whitespace-delimited token ("btn" matches #submit-btn, NOT .btn-large)
          let btns = html_query_class(doc, "btn")
          geis vec_len(btns) == 1
          let btn_txt = html_text(doc, vec_get(btns, 0))
          geis str_eq(btn_txt, "Launch <Now>") == 1
          let act_attr = html_attr(doc, vec_get(btns, 0), "data-action")
          geis act_attr > 0 && str_eq(act_attr, "launch") == 1
          str_free(act_attr)
          vec_free(btns)

          let prims = html_query_class(doc, "primary")
          geis vec_len(prims) == 2
          vec_free(prims)

          let imgs = html_query_tag(doc, "img")
          geis vec_len(imgs) == 1
          let img_src = html_attr(doc, vec_get(imgs, 0), "src")
          geis img_src > 0 && str_eq(img_src, "/logo.png") == 1
          str_free(img_src)
          vec_free(imgs)

          r4_print_h(btn_txt)
          str_free(btn_txt)
          html_free(doc)
          return 0
        }
      `, [
        stdlibPath('buf'),
        stdlibPath('vec'),
        stdlibPath('str'),
        stdlibPath('hashmap'),
        stdlibPath('json_dom'),
        stdlibPath('http'),
        stdlibPath('ws'),
        stdlibPath('cdp'),
        stdlibPath('html'),
      ]);

      const r = await runBoundedAsync(exe, [String(port)], { env: cleanEnv });
      assert.equal(r.status, 0, `WS+CDP+HTML test exited ${r.status}, stderr: ${r.stderr.toString()}`);
      assert.equal(r.stdout.toString('utf8'), 'Launch <Now>');
      assert.equal(clickCount, 2);
      assert.deepEqual(lastClickCoords, [120, 48]);
      assert.equal(sawValidPong, true, 'WebSocket client must auto-reply PONG to server PING');
      assert.equal(sawLargeEcho, true, 'WebSocket client must handle 16-bit extended frames');
    } finally {
      await new Promise(resolve => wsServer.close(resolve));
    }
  });

  test('3. Real pure-Runelle MCP server + pure-Runelle MCP client over subprocess pipes', () => {
    const mcpServerExe = buildAgentExe('mcp_server_bin', String.raw`
      program
      extern fn r4_f64_from_i32(v: Int) -> Int
      extern fn r4_f64_add(a: Int, b: Int) -> Int
      extern fn r4_f64_mul(a: Int, b: Int) -> Int
      extern fn r4_f64_div(a: Int, b: Int) -> Int
      extern fn r4_f64_sqrt(a: Int) -> Int
      extern fn r4_f64_to_str(id: Int, decimals: Int) -> Int
      extern fn r4_f64_free(id: Int) -> Int

      fn main() -> Int {
        let srv = mcp_server_new("runelle-native-mcp", "1.0.0")
        mcp_server_register_tool(srv, "add_ints", "Add two integers", "{\"type\":\"object\"}")
        mcp_server_register_tool(srv, "cosine_2d", "2D IEEE-754 cosine similarity", "{\"type\":\"object\"}")

        while 1 == 1 {
          let msg = mcp_stdin_read_msg()
          if msg < 0 { break }
          let disp = mcp_server_dispatch(srv, msg)
          if disp > 0 {
            mcp_stdout_write_msg(disp)
            str_free(disp)
          } else if disp == MCP_DISPATCH_TOOL_CALL {
            let req = json_parse(msg)
            let req_id = jval_as_int(jobj_get(req, "id"))
            let params = jobj_get(req, "params")
            let tname = jval_as_str(jobj_get(params, "name"))
            let args = jobj_get(params, "arguments")
            if str_eq(tname, "add_ints") != 0 {
              let sum = jval_as_int(jobj_get(args, "a")) + jval_as_int(jobj_get(args, "b"))
              let txt = str_from_i32(sum)
              let resp = mcp_make_tool_result(req_id, txt, 0)
              mcp_stdout_write_msg(resp)
              str_free(resp)
              str_free(txt)
            } else if str_eq(tname, "cosine_2d") != 0 {
              let ax = r4_f64_from_i32(jval_as_int(jobj_get(args, "ax")))
              let ay = r4_f64_from_i32(jval_as_int(jobj_get(args, "ay")))
              let bx = r4_f64_from_i32(jval_as_int(jobj_get(args, "bx")))
              let by = r4_f64_from_i32(jval_as_int(jobj_get(args, "by")))
              let p1 = r4_f64_mul(ax, bx)
              let p2 = r4_f64_mul(ay, by)
              let dot = r4_f64_add(p1, p2)
              let na2 = r4_f64_add(r4_f64_mul(ax, ax), r4_f64_mul(ay, ay))
              let nb2 = r4_f64_add(r4_f64_mul(bx, bx), r4_f64_mul(by, by))
              let denom = r4_f64_mul(r4_f64_sqrt(na2), r4_f64_sqrt(nb2))
              let cos = r4_f64_div(dot, denom)
              let txt = r4_f64_to_str(cos, 4)
              let resp = mcp_make_tool_result(req_id, txt, 0)
              mcp_stdout_write_msg(resp)
              str_free(resp)
              str_free(txt)
              r4_f64_free(ax) r4_f64_free(ay) r4_f64_free(bx) r4_f64_free(by)
              r4_f64_free(p1) r4_f64_free(p2) r4_f64_free(dot)
              r4_f64_free(na2) r4_f64_free(nb2) r4_f64_free(denom) r4_f64_free(cos)
            }
            jval_free(req)
          }
          str_free(msg)
        }
        mcp_server_free(srv)
        return 0
      }
    `, [
      stdlibPath('buf'),
      stdlibPath('vec'),
      stdlibPath('str'),
      stdlibPath('hashmap'),
      stdlibPath('json_dom'),
      stdlibPath('mcp'),
    ]);

    const mcpClientExe = buildAgentExe('mcp_client_bin', String.raw`
      program
      extern fn r4_argv(i: Int) -> Int
      extern fn r4_print_h(h: Int) -> Int
      extern fn r4_proc_spawn(cmd_h: Int, arg1_h_or_neg1: Int, arg2_h_or_neg1: Int) -> Int
      extern fn r4_proc_close_stdin(proc_h: Int) -> Int
      extern fn r4_proc_wait(proc_h: Int, timeout_ms: Int) -> Int
      extern fn r4_proc_kill(proc_h: Int) -> Int

      fn main() -> Int {
        let srv_path = r4_argv(1)

        // Verify pure encode/decode framing round-trip (Content-Length & newline JSON)
        let enc = mcp_encode_msg("{\"jsonrpc\":\"2.0\",\"id\":1}")
        let dec = mcp_decode_msg(enc)
        geis str_eq(dec, "{\"jsonrpc\":\"2.0\",\"id\":1}") == 1
        str_free(enc)
        str_free(dec)
        let dec_nl = mcp_decode_msg("{\"ping\":1}\n")
        geis str_eq(dec_nl, "{\"ping\":1}") == 1
        str_free(dec_nl)

        // Spawn pure-Runelle MCP server over direct fork/execvp pipes
        let proc = r4_proc_spawn(srv_path, -1, -1)
        geis proc > 0

        let init_r = mcp_client_init(proc, "runelle-agent", "0.9.0")
        geis init_r > 0 && jobj_has(init_r, "result") != 0
        let sinfo = jobj_get(jobj_get(init_r, "result"), "serverInfo")
        geis str_eq(jval_as_str(jobj_get(sinfo, "name")), "runelle-native-mcp") == 1
        jval_free(init_r)

        let list_r = mcp_list_tools(proc, 2)
        geis list_r > 0
        let tools = jobj_get(jobj_get(list_r, "result"), "tools")
        geis jarr_len(tools) == 2
        geis str_eq(jval_as_str(jobj_get(jarr_get(tools, 0), "name")), "add_ints") == 1
        geis str_eq(jval_as_str(jobj_get(jarr_get(tools, 1), "name")), "cosine_2d") == 1
        jval_free(list_r)

        let args1 = jobj_new()
        jobj_set(args1, "a", jval_int(19))
        jobj_set(args1, "b", jval_int(23))
        let call1 = mcp_call_tool(proc, 3, "add_ints", args1)
        geis call1 > 0
        let c1 = jarr_get(jobj_get(jobj_get(call1, "result"), "content"), 0)
        geis str_eq(jval_as_str(jobj_get(c1, "text")), "42") == 1
        jval_free(call1)

        let args2 = jobj_new()
        jobj_set(args2, "ax", jval_int(3))
        jobj_set(args2, "ay", jval_int(4))
        jobj_set(args2, "bx", jval_int(6))
        jobj_set(args2, "by", jval_int(8))
        let call2 = mcp_call_tool(proc, 4, "cosine_2d", args2)
        geis call2 > 0
        let c2 = jarr_get(jobj_get(jobj_get(call2, "result"), "content"), 0)
        let cos_s = str_from_lit(jval_as_str(jobj_get(c2, "text")))
        geis str_eq(cos_s, "1.0000") == 1
        jval_free(call2)

        // Unknown tool must return JSON-RPC -32602 error
        let call_bad = mcp_call_tool(proc, 5, "nonexistent", 0)
        geis call_bad > 0 && jobj_has(call_bad, "error") != 0
        geis jval_as_int(jobj_get(jobj_get(call_bad, "error"), "code")) == -32602
        jval_free(call_bad)

        geis r4_proc_close_stdin(proc) == 0
        geis r4_proc_wait(proc, 5000) == 0

        // Also verify r4_proc_wait timeout (-2) and r4_proc_kill on a sleeping subprocess
        let sleeper = r4_proc_spawn("/bin/sleep", "5", -1)
        geis sleeper > 0
        geis r4_proc_wait(sleeper, 20) == -2
        geis r4_proc_kill(sleeper) == 0

        r4_print_h("MCP_OK:")
        r4_print_h(cos_s)
        str_free(cos_s)
        return 0
      }
    `, [
      stdlibPath('buf'),
      stdlibPath('vec'),
      stdlibPath('str'),
      stdlibPath('hashmap'),
      stdlibPath('json_dom'),
      stdlibPath('mcp'),
    ]);

    const r = runBoundedSync(mcpClientExe, [mcpServerExe], { env: cleanEnv });
    assert.equal(r.status, 0, `MCP client exited ${r.status}, stderr: ${r.stderr.toString()}`);
    assert.equal(r.stdout.toString('utf8'), 'MCP_OK:1.0000');
  });

  test('4. IEEE-754 f64 cosine similarity + deterministic NaN/Inf exit(3) and UAF exit(2) traps', () => {
    const mathExe = buildAgentExe('test_f64_cosine', String.raw`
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

      fn main() -> Int {
        // Cosine similarity of [1.0, 2.0, 3.0] and [4.0, 5.0, 6.0] = 32 / sqrt(14 * 77) = 0.974632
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
        geis r4_f64_is_finite(cos) == 1

        let s = r4_f64_to_str(cos, 6)
        geis str_eq(s, "0.974632") == 1

        // Comparisons & parse edge cases
        let half = r4_f64_parse("0.5")
        let one = r4_f64_from_i32(1)
        let diff = r4_f64_sub(one, half)
        geis r4_f64_cmp(diff, half) == 0
        geis r4_f64_cmp(half, one) == -1
        geis r4_f64_cmp(one, half) == 1

        // Non-finite values parsed cleanly for inspection via r4_f64_is_finite
        let nan_v = r4_f64_parse("NaN")
        geis nan_v > 0 && r4_f64_is_finite(nan_v) == 0
        let inf_v = r4_f64_parse("Infinity")
        geis inf_v > 0 && r4_f64_is_finite(inf_v) == 0
        geis r4_f64_parse("not-a-number") == -1
        geis r4_f64_parse("") == -1

        r4_f64_free(nan_v)
        r4_f64_free(inf_v)
        r4_print_h(s)
        str_free(s)
        return 0
      }
    `, [stdlibPath('str')]);

    const rOk = runBoundedSync(mathExe, [], { env: cleanEnv });
    assert.equal(rOk.status, 0, `f64 cosine exited ${rOk.status}`);
    assert.equal(rOk.stdout.toString('utf8'), '0.974632');

    // Deterministic trap cases: exit 3 on NaN/Inf/div0/overflow, exit 2 on UAF/double-free
    const trapExe = buildAgentExe('test_f64_traps', String.raw`
      program
      extern fn r4_argv(i: Int) -> Int
      extern fn r4_f64_from_i32(v: Int) -> Int
      extern fn r4_f64_parse(str_h: Int) -> Int
      extern fn r4_f64_add(a: Int, b: Int) -> Int
      extern fn r4_f64_mul(a: Int, b: Int) -> Int
      extern fn r4_f64_div(a: Int, b: Int) -> Int
      extern fn r4_f64_sqrt(a: Int) -> Int
      extern fn r4_f64_free(id: Int) -> Int

      fn main() -> Int {
        let mode = str_to_i32(r4_argv(1))
        if mode == 1 {
          return r4_f64_div(r4_f64_from_i32(1), r4_f64_from_i32(0))
        }
        if mode == 2 {
          return r4_f64_sqrt(r4_f64_from_i32(-1))
        }
        if mode == 3 {
          return r4_f64_mul(r4_f64_parse("1e308"), r4_f64_from_i32(10))
        }
        if mode == 4 {
          return r4_f64_add(r4_f64_parse("NaN"), r4_f64_from_i32(1))
        }
        if mode == 5 {
          let x = r4_f64_from_i32(7)
          r4_f64_free(x)
          return r4_f64_free(x)
        }
        if mode == 6 {
          let x = r4_f64_from_i32(7)
          r4_f64_free(x)
          let _reused = r4_f64_from_i32(99)
          return r4_f64_add(x, _reused)
        }
        return 0
      }
    `, [stdlibPath('str')]);

    for (const [mode, expectedExit, label] of [
      ['1', 3, 'f64 div by zero'],
      ['2', 3, 'f64 sqrt(-1) NaN'],
      ['3', 3, 'f64 overflow to Inf'],
      ['4', 3, 'f64 add(NaN, 1)'],
      ['5', 2, 'f64 double-free'],
      ['6', 2, 'f64 use-after-free across slot reuse'],
    ]) {
      const r = runBoundedSync(trapExe, [mode], { env: cleanEnv });
      assert.equal(r.status, expectedExit, `${label}: expected exit ${expectedExit}, got ${r.status}`);
    }
  });

  test('5. Deterministic Virtual-I/O (r4_vsys_*) mock filesystem, clock, and HTTP/SSE agent loop', () => {
    const vsysExe = buildAgentExe('test_vsys', String.raw`
      program
      extern fn r4_print_h(h: Int) -> Int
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
        geis r4_vsys_is_enabled() == 0
        geis r4_vsys_enable(1) == 0
        geis r4_vsys_is_enabled() == 1

        // Deterministic clock
        geis r4_vsys_set_clock_ms(1000) == 1000
        geis r4_vsys_clock_ms() == 1000
        geis r4_vsys_advance_clock_ms(250) == 1250
        geis r4_vsys_clock_ms() == 1250

        // In-memory virtual files + overwrite
        geis r4_vsys_put_file("/agent/prompt.txt", "plan v1") == 0
        let f1 = r4_vsys_get_file("/agent/prompt.txt")
        geis f1 > 0 && str_eq(f1, "plan v1") == 1
        str_free(f1)
        geis r4_vsys_put_file("/agent/prompt.txt", "plan v2") == 0
        let f2 = r4_vsys_get_file("/agent/prompt.txt")
        geis f2 > 0 && str_eq(f2, "plan v2") == 1
        str_free(f2)
        geis r4_vsys_get_file("/agent/missing.txt") == -1

        // Mock chunked SSE HTTP response executed through real http.runelle + sse parser
        let mock_raw = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n1a\r\ndata: {\"step\":\"tool_ok\"}\n\n\r\nd\r\ndata: [DONE]\n\r\n1\r\n\n\r\n0\r\n\r\n"
        geis r4_vsys_put_http("POST /v1/responses", mock_raw) == 0
        let raw_chk = r4_vsys_get_http("POST /v1/responses")
        geis raw_chk > 0 && str_eq(raw_chk, mock_raw) == 1
        str_free(raw_chk)

        let resp = http_vsys_request("POST", "/v1/responses")
        geis resp > 0 && http_resp_status(resp) == 200 && http_resp_is_chunked(resp) == 1
        let sse = sse_parse_all(http_resp_body(resp))
        geis sse_parser_count(sse) == 2
        let j = json_parse(sse_parser_event_data(sse, 0))
        geis json_is_err(j) == 0
        let step_val = str_from_lit(jval_as_str(jobj_get(j, "step")))
        geis str_eq(step_val, "tool_ok") == 1
        geis sse_is_done(sse_parser_event_data(sse, 1)) == 1
        jval_free(j)
        sse_parser_free(sse)
        http_resp_free(resp)

        // Reset clears all virtual files, mock HTTP responses, clock, and disables vsys
        geis r4_vsys_reset() == 0
        geis r4_vsys_is_enabled() == 0
        geis r4_vsys_get_file("/agent/prompt.txt") == -1
        geis r4_vsys_get_http("POST /v1/responses") == -1

        r4_print_h(step_val)
        str_free(step_val)
        return 0
      }
    `, [
      stdlibPath('buf'),
      stdlibPath('vec'),
      stdlibPath('str'),
      stdlibPath('hashmap'),
      stdlibPath('json_dom'),
      stdlibPath('http'),
    ]);

    const t0 = Date.now();
    const r = runBoundedSync(vsysExe, [], { env: cleanEnv });
    const elapsed = Date.now() - t0;
    assert.equal(r.status, 0, `vsys test exited ${r.status}, stderr: ${r.stderr.toString()}`);
    assert.equal(r.stdout.toString('utf8'), 'tool_ok');
    assert.ok(elapsed < 5000, `vsys test should finish rapidly, took ${elapsed}ms`);
  });

  test('6. Repository integrity: tools/macos/SHA256SUMS 73/73 PASS and zero forbidden paths', () => {
    const sums = fs.readFileSync(path.join(REPO_ROOT, 'tools', 'macos', 'SHA256SUMS'), 'utf8')
      .trim().split('\n');
    assert.equal(sums.length, 73, 'tools/macos/SHA256SUMS must remain 73 lines');
    const r = spawnSync('/usr/bin/sha256sum', ['--quiet', '-c', 'tools/macos/SHA256SUMS'], {
      cwd: REPO_ROOT,
      env: cleanEnv,
      timeout: 15000,
    });
    assert.equal(r.status, 0, `SHA256SUMS failed: ${r.stderr.toString()}`);
  });
});
