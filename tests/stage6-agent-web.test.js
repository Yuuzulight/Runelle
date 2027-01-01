'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const STDLIB_S6_DIR = path.join(REPO_ROOT, 'stdlib', 'stage6');
const STAGE4_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage4');
const STAGE6_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage6');
const RT4_SRC = path.join(STAGE4_DIR, 'runtime-stage4.c');
const RC4_OPT_SRC = path.join(STAGE4_DIR, 'runellec4-opt.runelle');
const RT6_VHEAP_SRC = path.join(STAGE6_DIR, 'runtime-stage6-vheap.c');
const RC6_SSA_SRC = path.join(STAGE6_DIR, 'runellec6-ssa.runelle');
const RC6_SELFHOST_SRC = path.join(STAGE6_DIR, 'runellec6-selfhost.runelle');

const SHARED_RC6 = '/tmp/rc6_shared/rc6_3';
const SHARED_RT6_OBJ = '/tmp/rc6_shared/runtime-stage6-vheap.o';
const TEST_BASE_DIR = '/tmp/test_s6_agent_web';

const SKIP = process.platform !== 'linux' || process.arch !== 'x64';
const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };

function runRc6(compiler, args) {
  return spawnSync(compiler, args, { env: CLEAN_ENV, maxBuffer: 32 * 1024 * 1024, timeout: 60000 });
}

function mustRunRc6(compiler, args) {
  const res = runRc6(compiler, args);
  assert.equal(
    res.status,
    0,
    `${path.basename(compiler)} ${args.join(' ')} failed (${res.status}): ${res.stderr ? res.stderr.toString() : ''}`
  );
  return res;
}

function ensureToolchain(tmp) {
  if (fs.existsSync(SHARED_RC6) && fs.existsSync(SHARED_RT6_OBJ)) {
    return { rc6: SHARED_RC6, rt6Obj: SHARED_RT6_OBJ };
  }
  const { bootstrapStage4Compilers } = require(path.join(REPO_ROOT, 'tools', 'ci', 'stage4-cross-verify.js'));
  const rt4Obj = path.join(tmp, 'runtime-stage4.o');
  const rt6Obj = path.join(tmp, 'runtime-stage6-vheap.o');
  execFileSync('gcc', ['-std=c11', '-O2', '-c', RT4_SRC, '-o', rt4Obj], { env: CLEAN_ENV, timeout: 30000 });
  execFileSync('gcc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic', '-c', RT6_VHEAP_SRC, '-o', rt6Obj], {
    env: CLEAN_ENV,
    timeout: 30000,
  });

  const boot = bootstrapStage4Compilers(path.join(tmp, 'boot'), ['linux-x64']);
  const rc4 = boot['linux-x64'];
  const c4 = (c, src, out) => {
    const r = spawnSync(c, [], { input: src, env: CLEAN_ENV, maxBuffer: 64 * 1024 * 1024, timeout: 60000 });
    assert.equal(r.status, 0);
    fs.writeFileSync(out, r.stdout);
  };
  const rc4optSrc = fs.readFileSync(RC4_OPT_SRC);
  for (let i = 1; i <= 3; i++) {
    const prev = i === 1 ? rc4 : path.join(tmp, `rc4opt_${i - 1}`);
    c4(prev, rc4optSrc, path.join(tmp, `rc4opt_${i}.o`));
    execFileSync('gcc', ['-no-pie', path.join(tmp, `rc4opt_${i}.o`), rt4Obj, '-o', path.join(tmp, `rc4opt_${i}`)], {
      env: CLEAN_ENV,
      timeout: 30000,
    });
  }
  c4(path.join(tmp, 'rc4opt_3'), fs.readFileSync(RC6_SSA_SRC), path.join(tmp, 's0.o'));
  const s0 = path.join(tmp, 's0');
  execFileSync('gcc', ['-no-pie', path.join(tmp, 's0.o'), rt4Obj, '-o', s0], { env: CLEAN_ENV, timeout: 30000 });

  for (let i = 1; i <= 3; i++) {
    const prev = i === 1 ? s0 : path.join(tmp, `rc6_${i - 1}`);
    const o = path.join(tmp, `rc6_${i}.o`);
    mustRunRc6(prev, [RC6_SELFHOST_SRC, '-o', o]);
    execFileSync('gcc', ['-no-pie', o, rt6Obj, '-o', path.join(tmp, `rc6_${i}`)], { env: CLEAN_ENV, timeout: 30000 });
  }
  return { rc6: path.join(tmp, 'rc6_3'), rt6Obj };
}

function assertCleanElfExe(exePath) {
  const ph = execFileSync('readelf', ['-lW', exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  assert.match(ph, /GNU_STACK.* RW /, `${exePath} missing GNU_STACK RW`);
  const dyn = execFileSync('readelf', ['-d', exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  const needed = [...dyn.matchAll(/\(NEEDED\)\s+Shared library:\s+\[([^\]]+)\]/g)].map((m) => m[1]);
  assert.deepEqual(needed, ['libc.so.6'], `${exePath} must only link libc.so.6, got: ${JSON.stringify(needed)}`);
  const nmOut = execFileSync('nm', [exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  assert.doesNotMatch(nmOut, /\br4_/, `${exePath} must not reference any Stage-4 r4_* symbols`);
}

function compileAndRun(rc6, rt6Obj, tmp, name, src, extraObjs = [], extraFlags = []) {
  const sp = path.join(tmp, `${name}.runelle`);
  const op = path.join(tmp, `${name}.o`);
  const ep = path.join(tmp, name);
  fs.writeFileSync(sp, src);
  mustRunRc6(rc6, [sp, ...extraFlags, '-o', op]);
  execFileSync('gcc', ['-no-pie', op, ...extraObjs, rt6Obj, '-o', ep], { env: CLEAN_ENV, timeout: 30000 });
  assertCleanElfExe(ep);
  const r = spawnSync(ep, [], { env: CLEAN_ENV, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 20000 });
  return { res: r, objPath: op, exePath: ep };
}

function extractTextSection(target, buf) {
  if (target === 'arm64-elf') {
    const shoff = Number(buf.readBigUInt64LE(40));
    const off = Number(buf.readBigUInt64LE(shoff + 64 + 24));
    const sz = Number(buf.readBigUInt64LE(shoff + 64 + 32));
    return buf.subarray(off, off + sz);
  }
  if (target === 'arm64-macho') {
    const sz = Number(buf.readBigUInt64LE(32 + 72 + 40));
    const off = buf.readUInt32LE(32 + 72 + 48);
    return buf.subarray(off, off + sz);
  }
  throw new Error(`Unsupported target ${target}`);
}

test('Runelle Stage-6 Agent Web Stdlib: HTTP/1.1, RFC 6455 WebSocket, HTML DOM & MCP JSON-RPC + Spell capabilities', { skip: SKIP, timeout: 240000 }, async (t) => {
  fs.mkdirSync(TEST_BASE_DIR, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(TEST_BASE_DIR, 'run-'));
  try {
    const { rc6, rt6Obj } = ensureToolchain(tmp);

    const mods = ['http', 'ws', 'html', 'mcp'];
    const built = {};

    await t.test('1. Compile all 4 stdlib/stage6 modules (--lib --emit-rmi) across 4 OS targets with zero r4_* symbols', () => {
      for (const m of mods) {
        const srcPath = path.join(STDLIB_S6_DIR, `${m}.runelle`);
        assert.ok(fs.existsSync(srcPath), `missing ${srcPath}`);
        const objPath = path.join(tmp, `s6_${m}.o`);
        const rmiPath = path.join(tmp, `s6_${m}.rmi`);
        mustRunRc6(rc6, [srcPath, '--lib', '--emit-rmi', rmiPath, '-o', objPath]);
        const rmi = fs.readFileSync(rmiPath, 'utf8');
        assert.match(rmi, new RegExp(`^MODULE s6_${m}$`, 'm'), `unexpected RMI module name for ${m}:\n${rmi}`);
        const nmOut = execFileSync('nm', [objPath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
        assert.doesNotMatch(nmOut, /\br4_/, `s6_${m}.o must not reference any Stage-4 r4_* symbols`);

        // Verify Linux x64 ELF magic + machine (EM_X86_64 = 62)
        const x64Buf = fs.readFileSync(objPath);
        assert.equal(x64Buf.readUInt32BE(0), 0x7f454c46, `s6_${m}.o invalid ELF magic`);
        assert.equal(x64Buf.readUInt16LE(18), 62, `s6_${m}.o expected EM_X86_64`);

        // Cross-target verification: win64-coff, arm64-elf, arm64-macho (identical AArch64 .text words)
        const winObj = path.join(tmp, `s6_${m}.obj`);
        const a64Elf = path.join(tmp, `s6_${m}.arm64.o`);
        const a64Macho = path.join(tmp, `s6_${m}.macho.o`);
        mustRunRc6(rc6, [srcPath, '--lib', '--target', 'win64-coff', '-o', winObj]);
        mustRunRc6(rc6, [srcPath, '--lib', '--target', 'arm64-elf', '-o', a64Elf]);
        mustRunRc6(rc6, [srcPath, '--lib', '--target', 'arm64-macho', '-o', a64Macho]);

        const winBuf = fs.readFileSync(winObj);
        assert.equal(winBuf.readUInt16LE(0), 0x8664, `s6_${m}.obj expected IMAGE_FILE_MACHINE_AMD64`);
        const a64ElfBuf = fs.readFileSync(a64Elf);
        assert.equal(a64ElfBuf.readUInt32BE(0), 0x7f454c46, `s6_${m}.arm64.o invalid ELF magic`);
        assert.equal(a64ElfBuf.readUInt16LE(18), 183, `s6_${m}.arm64.o expected EM_AARCH64`);
        const a64MachoBuf = fs.readFileSync(a64Macho);
        assert.equal(a64MachoBuf.readUInt32LE(0), 0xfeedfacf, `s6_${m}.macho.o invalid MH_MAGIC_64`);

        const elfText = extractTextSection('arm64-elf', a64ElfBuf);
        const machoText = extractTextSection('arm64-macho', a64MachoBuf);
        assert.ok(elfText.length > 0 && (elfText.length % 4) === 0, `s6_${m}: invalid AArch64 .text size ${elfText.length}`);
        assert.ok(elfText.equals(machoText), `s6_${m}: arm64-elf vs arm64-macho .text mismatch`);

        built[m] = { srcPath, objPath, rmiPath, rmi };
      }
      assert.match(built.mcp.rmi, /^SERVICE McpPolicy 2 allow_tool:\d+:1:Handle->i64 consume_budget:\d+:1:i64->i64$/m);
    });

    await t.test('2. s6_http: HTTP/1.1 request/response parse & build, chunked decoder, :param routing & 0 leaks', () => {
      const src = `program
import s6_http

extern fn r6_free(h: Handle) -> i64
extern fn r6_len(h: Handle) -> u64
extern fn r6_print_str(s: str) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn main() -> i64 {
  // 1) Parse valid HTTP/1.1 POST request with mixed-case headers and body
  let raw_req: Handle = "POST /api/v1/agents/42?mode=fast HTTP/1.1\\r\\nHost: api.runelle.dev\\r\\nContent-Type: application/json\\r\\nX-Custom-Token:   abc-123  \\r\\n\\r\\n{\\"prompt\\":\\"hello\\"}"
  let req: Handle = http_parse_req(raw_req)
  r6_free(raw_req)

  r6_print_str(http_req_method(req))
  r6_print_str(http_req_path(req))

  let hk1: Handle = "content-type"
  let hk2: Handle = "HOST"
  let hk3: Handle = "x-custom-token"
  let hk4: Handle = "X-Missing"
  r6_print_str(http_req_header(req, hk1))
  r6_print_str(http_req_header(req, hk2))
  r6_print_str(http_req_header(req, hk3))
  r6_print_u64(u64(http_req_header(req, hk4)))
  r6_print_str(http_req_body(req))
  r6_free(hk1)
  r6_free(hk2)
  r6_free(hk3)
  r6_free(hk4)
  http_req_free(req)

  // Malformed request -> returns 0 with no leak
  let bad_req_s: Handle = "INVALID_LINE\\r\\n\\r\\n"
  r6_print_u64(u64(http_parse_req(bad_req_s)))
  r6_free(bad_req_s)

  let trunc_req_s: Handle = "GET / HTTP/1.1\\r\\nHost: x\\r\\n"
  r6_print_u64(u64(http_parse_req(trunc_req_s)))
  r6_free(trunc_req_s)

  // 2) Build HTTP/1.1 response & parse status codes
  let ct: Handle = "application/json"
  let body: Handle = "{\\"ok\\":true}"
  let resp: Handle = http_build_resp(200i64, ct, body)
  r6_free(ct)
  r6_free(body)
  r6_print_i64(http_parse_status(resp))
  r6_print_u64(r6_len(resp))
  r6_free(resp)

  let ct2: Handle = "text/plain"
  let body2: Handle = "not found"
  let resp404: Handle = http_build_resp(404i64, ct2, body2)
  r6_free(ct2)
  r6_free(body2)
  r6_print_i64(http_parse_status(resp404))
  r6_free(resp404)

  let bad_resp: Handle = "GARBAGE 200 OK"
  r6_print_i64(http_parse_status(bad_resp))
  r6_free(bad_resp)

  // 3) Chunked transfer-encoding decode (with hex uppercase/lowercase + chunk ext)
  let chunked: Handle = "4;ext=1\\r\\nWiki\\r\\n5\\r\\npedia\\r\\nE\\r\\n in\\r\\n\\r\\nchunks.\\r\\n0\\r\\n\\r\\n"
  let decoded: Handle = http_decode_chunked(chunked)
  r6_free(chunked)
  r6_print_u64(r6_len(decoded))
  r6_print_str(decoded)
  r6_free(decoded)

  let empty_ch: Handle = "0\\r\\n\\r\\n"
  let empty_dec: Handle = http_decode_chunked(empty_ch)
  r6_free(empty_ch)
  r6_print_u64(r6_len(empty_dec))
  r6_free(empty_dec)

  let corrupt_ch: Handle = "5\\r\\nabc"
  r6_print_u64(u64(http_decode_chunked(corrupt_ch)))
  r6_free(corrupt_ch)

  // 4) Route matcher with :param capture + query string stripping
  let pat1: Handle = "/users/:id/posts/:post_id"
  let p_ok: Handle = "/users/42/posts/99?sort=asc"
  let p_bad1: Handle = "/users/42/posts/"
  let p_bad2: Handle = "/users/42/posts/99/extra"
  let p_bad3: Handle = "/other/42/posts/99"
  r6_print_i64(http_route_match(pat1, p_ok))
  r6_print_i64(http_route_match(pat1, p_bad1))
  r6_print_i64(http_route_match(pat1, p_bad2))
  r6_print_i64(http_route_match(pat1, p_bad3))

  let k_id: Handle = "id"
  let k_pid: Handle = ":post_id"
  let k_miss: Handle = "missing"
  let v_id: Handle = http_route_param(pat1, p_ok, k_id)
  let v_pid: Handle = http_route_param(pat1, p_ok, k_pid)
  r6_print_str(v_id)
  r6_print_str(v_pid)
  r6_print_u64(u64(http_route_param(pat1, p_ok, k_miss)))
  r6_free(v_id)
  r6_free(v_pid)
  r6_free(k_id)
  r6_free(k_pid)
  r6_free(k_miss)
  r6_free(pat1)
  r6_free(p_ok)
  r6_free(p_bad1)
  r6_free(p_bad2)
  r6_free(p_bad3)

  let root_pat: Handle = "/"
  let root_ok: Handle = "/?v=1"
  let root_no: Handle = "/abc"
  r6_print_i64(http_route_match(root_pat, root_ok))
  r6_print_i64(http_route_match(root_pat, root_no))
  r6_free(root_pat)
  r6_free(root_ok)
  r6_free(root_no)

  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'test_http', src, [built.http.objPath], ['--import-rmi', built.http.rmiPath]);
      assert.equal(res.status, 0, `test_http failed (${res.status}): ${res.stderr}`);
      const expected = [
        'POST',
        '/api/v1/agents/42?mode=fast',
        'application/json',
        'api.runelle.dev',
        'abc-123',
        '0',
        '{"prompt":"hello"}',
        '0',
        '0',
        '200',
        String('HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{"ok":true}'.length),
        '404',
        '-1',
        '23',
        'Wikipedia in\r',
        '\r',
        'chunks.',
        '0',
        '0',
        '1',
        '0',
        '0',
        '0',
        '42',
        '99',
        '0',
        '1',
        '0',
        '0', // r6_vheap_live_handles() == 0
      ];
      assert.deepEqual(res.stdout.trimEnd().split('\n'), expected);
    });

    await t.test('3. s6_ws: RFC 6455 small (<=125B), medium (16-bit), large (64-bit) masked & unmasked round-trips + RFC vector + 0 leaks', () => {
      const src = `program
import s6_ws

extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_len(h: Handle) -> u64
extern fn r6_get8(h: Handle, idx: u64) -> i64
extern fn r6_set8(h: Handle, idx: u64, v: i64) -> i64
extern fn r6_str_eq(a: str, b: str) -> i64
extern fn r6_print_str(s: str) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn fill_pattern(n: u64) -> Handle {
  let h: Handle = r6_alloc(n)
  tether h as p, len {
    let mut i: u64 = 0u64
    while i < len {
      ptr_set8(p, i, len, i64((i * 31u64 + 7u64) & 255u64))
      i = i + 1u64
    }
  }
  return h
}

fn buf_eq(a: Handle, b: Handle) -> i64 {
  if r6_len(a) != r6_len(b) { return 0i64 }
  let mut eq: i64 = 1i64
  tether a as ap, an {
    tether b as bp, bn {
      let mut i: u64 = 0u64
      while i < an {
        if ptr_get8(ap, i, an) != ptr_get8(bp, i, bn) {
          eq = 0i64
          break
        }
        i = i + 1u64
      }
    }
  }
  return eq
}

fn main() -> i64 {
  // 1) RFC 6455 Section 5.7 official masked "Hello" vector (mask 0x37FA213D)
  // Wire bytes must be: 81 85 37 fa 21 3d 7f 9f 4d 51 58
  let hello: Handle = "Hello"
  let wf1: Handle = ws_encode_frame(1i64, 1i64, 1i64, 0x37FA213Du64, hello)
  r6_print_u64(r6_len(wf1))
  let mut wi: u64 = 0u64
  let mut wire_ok: i64 = 1i64
  if r6_get8(wf1, 0u64) != 0x81i64 { wire_ok = 0i64 }
  if r6_get8(wf1, 1u64) != 0x85i64 { wire_ok = 0i64 }
  if r6_get8(wf1, 2u64) != 0x37i64 { wire_ok = 0i64 }
  if r6_get8(wf1, 3u64) != 0xFAi64 { wire_ok = 0i64 }
  if r6_get8(wf1, 4u64) != 0x21i64 { wire_ok = 0i64 }
  if r6_get8(wf1, 5u64) != 0x3Di64 { wire_ok = 0i64 }
  if r6_get8(wf1, 6u64) != 0x7Fi64 { wire_ok = 0i64 }
  if r6_get8(wf1, 7u64) != 0x9Fi64 { wire_ok = 0i64 }
  if r6_get8(wf1, 8u64) != 0x4Di64 { wire_ok = 0i64 }
  if r6_get8(wf1, 9u64) != 0x51i64 { wire_ok = 0i64 }
  if r6_get8(wf1, 10u64) != 0x58i64 { wire_ok = 0i64 }
  let _w: u64 = wi
  r6_print_i64(wire_ok)

  let df1: Handle = ws_decode_frame(wf1)
  r6_print_i64(ws_frame_opcode(df1))
  r6_print_i64(ws_frame_fin(df1))
  r6_print_i64(ws_frame_masked(df1))
  r6_print_i64(ws_frame_consumed(df1))
  r6_print_str(ws_frame_payload(df1))
  ws_frame_free(df1)
  r6_free(wf1)

  // 2) Small unmasked frame
  let wf2: Handle = ws_encode_frame(1i64, 1i64, 0i64, 0u64, hello)
  r6_print_u64(r6_len(wf2))
  let df2: Handle = ws_decode_frame(wf2)
  r6_print_i64(ws_frame_opcode(df2))
  r6_print_i64(ws_frame_masked(df2))
  r6_print_i64(r6_str_eq(ws_frame_payload(df2), hello))
  ws_frame_free(df2)
  r6_free(wf2)
  r6_free(hello)

  // 3) Medium 16-bit extended length (300 bytes) — both unmasked and masked
  let med: Handle = fill_pattern(300u64)
  let wf3u: Handle = ws_encode_frame(2i64, 1i64, 0i64, 0u64, med)
  r6_print_u64(r6_len(wf3u)) // 2 + 2 + 300 = 304
  r6_print_i64(r6_get8(wf3u, 1u64)) // 126
  let df3u: Handle = ws_decode_frame(wf3u)
  r6_print_i64(ws_frame_opcode(df3u))
  r6_print_i64(ws_frame_consumed(df3u))
  r6_print_i64(buf_eq(ws_frame_payload(df3u), med))
  ws_frame_free(df3u)
  r6_free(wf3u)

  let wf3m: Handle = ws_encode_frame(2i64, 0i64, 1i64, 0xA55A1234u64, med)
  r6_print_u64(r6_len(wf3m)) // 2 + 2 + 4 + 300 = 308
  r6_print_i64(r6_get8(wf3m, 1u64)) // 0x80 | 126 = 254
  let df3m: Handle = ws_decode_frame(wf3m)
  r6_print_i64(ws_frame_fin(df3m))
  r6_print_i64(ws_frame_masked(df3m))
  r6_print_i64(ws_frame_consumed(df3m))
  r6_print_i64(buf_eq(ws_frame_payload(df3m), med))
  ws_frame_free(df3m)
  r6_free(wf3m)
  r6_free(med)

  // 4) Large 64-bit extended length (70000 bytes) — masked round-trip
  let big: Handle = fill_pattern(70000u64)
  let wf4: Handle = ws_encode_frame(2i64, 1i64, 1i64, 0xDEADBEEFu64, big)
  r6_print_u64(r6_len(wf4)) // 2 + 8 + 4 + 70000 = 70014
  r6_print_i64(r6_get8(wf4, 1u64)) // 0x80 | 127 = 255
  let df4: Handle = ws_decode_frame(wf4)
  r6_print_i64(ws_frame_consumed(df4))
  r6_print_i64(buf_eq(ws_frame_payload(df4), big))
  ws_frame_free(df4)
  r6_free(wf4)
  r6_free(big)

  // 5) Exact RFC 6455 length boundaries (125, 126, 65535, 65536) + multi-frame consumed + RSV rejection
  let b125: Handle = fill_pattern(125u64)
  let f125: Handle = ws_encode_frame(2i64, 1i64, 0i64, 0u64, b125)
  r6_print_u64(r6_len(f125)) // 2 + 125 = 127
  let d125: Handle = ws_decode_frame(f125)
  r6_print_i64(buf_eq(ws_frame_payload(d125), b125))
  ws_frame_free(d125)
  r6_free(f125)
  r6_free(b125)

  let b126: Handle = fill_pattern(126u64)
  let f126: Handle = ws_encode_frame(2i64, 1i64, 0i64, 0u64, b126)
  r6_print_u64(r6_len(f126)) // 2 + 2 + 126 = 130
  let d126: Handle = ws_decode_frame(f126)
  r6_print_i64(buf_eq(ws_frame_payload(d126), b126))
  ws_frame_free(d126)
  r6_free(f126)
  r6_free(b126)

  let b65535: Handle = fill_pattern(65535u64)
  let f65535: Handle = ws_encode_frame(2i64, 1i64, 0i64, 0u64, b65535)
  r6_print_u64(r6_len(f65535)) // 2 + 2 + 65535 = 65539
  let d65535: Handle = ws_decode_frame(f65535)
  r6_print_i64(buf_eq(ws_frame_payload(d65535), b65535))
  ws_frame_free(d65535)
  r6_free(f65535)
  r6_free(b65535)

  let b65536: Handle = fill_pattern(65536u64)
  let f65536: Handle = ws_encode_frame(2i64, 1i64, 0i64, 0u64, b65536)
  r6_print_u64(r6_len(f65536)) // 2 + 8 + 65536 = 65546
  let d65536: Handle = ws_decode_frame(f65536)
  r6_print_i64(buf_eq(ws_frame_payload(d65536), b65536))
  ws_frame_free(d65536)
  r6_free(f65536)
  r6_free(b65536)

  // Empty Ping control frame (opcode=9) + truncated & invalid-RSV frame rejection
  let empty_p: Handle = r6_alloc(0u64)
  let ping_f: Handle = ws_encode_frame(9i64, 1i64, 0i64, 0u64, empty_p)
  let ping_d: Handle = ws_decode_frame(ping_f)
  r6_print_i64(ws_frame_opcode(ping_d))
  r6_print_u64(r6_len(ws_frame_payload(ping_d)))
  ws_frame_free(ping_d)
  r6_free(ping_f)
  r6_free(empty_p)

  let trunc_f: Handle = r6_alloc(3u64)
  r6_set8(trunc_f, 0u64, 0x81i64)
  r6_set8(trunc_f, 1u64, 10i64)
  r6_set8(trunc_f, 2u64, 65i64)
  r6_print_u64(u64(ws_decode_frame(trunc_f)))
  r6_free(trunc_f)

  let bad_rsv: Handle = r6_alloc(2u64)
  r6_set8(bad_rsv, 0u64, 0xC1i64) // RSV1 set
  r6_set8(bad_rsv, 1u64, 0i64)
  r6_print_u64(u64(ws_decode_frame(bad_rsv)))
  r6_free(bad_rsv)

  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'test_ws', src, [built.ws.objPath], ['--import-rmi', built.ws.rmiPath]);
      assert.equal(res.status, 0, `test_ws failed (${res.status}): ${res.stderr}`);
      assert.deepEqual(res.stdout.trim().split('\n'), [
        '11', '1', '1', '1', '1', '11', 'Hello',
        '7', '1', '0', '1',
        '304', '126', '2', '304', '1',
        '308', '254', '0', '1', '308', '1',
        '70014', '255', '70014', '1',
        '127', '1',
        '130', '1',
        '65539', '1',
        '65546', '1',
        '9', '0',
        '0',
        '0',
        '0', // r6_vheap_live_handles() == 0
      ]);
    });

    await t.test('4. s6_html: text extraction, <script>/<style> stripping, entities, tag counts, attr & #id lookup + 0 leaks', () => {
      const src = `program
import s6_html

extern fn r6_free(h: Handle) -> i64
extern fn r6_print_str(s: str) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn main() -> i64 {
  let doc: Handle = "<!DOCTYPE html><html><head><meta charset=\\"utf-8\\"><meta name=\\"description\\" content=\\"Runelle &amp; AI &quot;Web&quot; Engine\\"><style>body { color: red; }</style><script type=\\"text/javascript\\">if (a < b) { x = \\"<a href='evil'>hack</a>\\"; }</script></head><body><!-- comment <a href=\\"nope\\">ignored</a> --><h1 id=\\"title\\">  Runelle   &lt;2.0&gt; &amp;   Friends  </h1><div id=\\"card\\"><p>Price: &quot;Free&quot; &#39;Now&#39;</p><div class=\\"inner\\"><script>alert(1)</script><span>Nested <b>Text</b></span></div></div><a title=\\"1 > 0\\" href=\\"https://runelle.dev/docs?a=1&amp;b=2\\">Docs</a> <A HREF='/api'>API</A></body></html>"

  let txt: Handle = html_extract_text(doc)
  r6_print_str(txt)
  r6_free(txt)

  let t_a: Handle = "a"
  let t_p: Handle = "p"
  let t_sc: Handle = "script"
  let t_meta: Handle = "meta"
  r6_print_i64(html_count_tag(doc, t_a))
  r6_print_i64(html_count_tag(doc, t_p))
  r6_print_i64(html_count_tag(doc, t_sc))

  let a_href: Handle = "href"
  let a_content: Handle = "content"
  let h0: Handle = html_find_attr(doc, t_a, a_href, 0i64)
  let h1: Handle = html_find_attr(doc, t_a, a_href, 1i64)
  let h2: Handle = html_find_attr(doc, t_a, a_href, 2i64)
  let mc0: Handle = html_find_attr(doc, t_meta, a_content, 0i64)
  r6_print_str(h0)
  r6_print_str(h1)
  r6_print_u64(u64(h2))
  r6_print_str(mc0)
  r6_free(h0)
  r6_free(h1)
  r6_free(mc0)

  let id1: Handle = "title"
  let id2: Handle = "card"
  let id3: Handle = "missing-id"
  let tx1: Handle = html_find_by_id_text(doc, id1)
  let tx2: Handle = html_find_by_id_text(doc, id2)
  let tx3: Handle = html_find_by_id_text(doc, id3)
  r6_print_str(tx1)
  r6_print_str(tx2)
  r6_print_u64(u64(tx3))
  r6_free(tx1)
  r6_free(tx2)

  r6_free(t_a)
  r6_free(t_p)
  r6_free(t_sc)
  r6_free(t_meta)
  r6_free(a_href)
  r6_free(a_content)
  r6_free(id1)
  r6_free(id2)
  r6_free(id3)
  r6_free(doc)

  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'test_html', src, [built.html.objPath], ['--import-rmi', built.html.rmiPath]);
      assert.equal(res.status, 0, `test_html failed (${res.status}): ${res.stderr}`);
      assert.deepEqual(res.stdout.trim().split('\n'), [
        'Runelle <2.0> & Friends Price: "Free" \'Now\' Nested Text Docs API',
        '2',
        '1',
        '2',
        'https://runelle.dev/docs?a=1&b=2',
        '/api',
        '0',
        'Runelle & AI "Web" Engine',
        'Runelle <2.0> & Friends',
        'Price: "Free" \'Now\' Nested Text',
        '0',
        '0', // r6_vheap_live_handles() == 0
      ]);
    });

    await t.test('5. s6_mcp: JSON-RPC 2.0 framing, dynamic fn-pointer tool registry, policy/budget via provide & Spell foundation/channel + exit-2 guard', () => {
      // 5a: Standard Runelle consumer with `provide McpPolicy` + budget tracking via r6_root_set/r6_sget/r6_sput
      const stdSrc = `program
import s6_mcp

extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_len(h: Handle) -> u64
extern fn r6_str_eq(a: str, b: str) -> i64
extern fn r6_str_concat(a: str, b: str) -> String
extern fn r6_root_set(h: Handle) -> i64
extern fn r6_sget(idx: u64) -> i64
extern fn r6_sput(idx: u64, v: i64) -> i64
extern fn r6_print_str(s: str) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn tool_echo(args: Handle) -> Handle {
  let pre: Handle = "{\\"echo\\":"
  let suf: Handle = "}"
  let t1: Handle = r6_str_concat(pre, args)
  let out: Handle = r6_str_concat(t1, suf)
  r6_free(pre)
  r6_free(suf)
  r6_free(t1)
  return out
}

fn tool_calc(args: Handle) -> Handle {
  let _a: u64 = r6_len(args)
  return "{\\"answer\\":42}"
}

fn tool_danger(args: Handle) -> Handle {
  let _a: u64 = r6_len(args)
  return "{\\"pwned\\":true}"
}

fn policy_block_danger(tool_name: Handle) -> i64 {
  let bad: Handle = "danger_tool"
  let is_bad: i64 = r6_str_eq(tool_name, bad)
  r6_free(bad)
  if is_bad != 0i64 { return 0i64 }
  return 1i64
}

fn budget_two_calls(cost: i64) -> i64 {
  let rem: i64 = r6_sget(0u64)
  if rem < cost { return 0i64 }
  r6_sput(0u64, rem - cost)
  return 1i64
}

fn main() -> i64 {
  // Init root cell for call budget = 2
  let state_h: Handle = r6_alloc(16u64)
  r6_root_set(state_h)
  r6_sput(0u64, 2i64)

  // Test JSON-RPC builders & extractors (including nested params with decoy keys)
  let m0: Handle = "search_web"
  let p0: Handle = "{\\"id\\":999,\\"method\\":\\"decoy\\",\\"q\\":\\"runelle\\"}"
  let req0: Handle = mcp_build_request(7i64, m0, p0)
  r6_print_str(req0)
  r6_print_i64(mcp_extract_id(req0))
  let em0: Handle = mcp_extract_method(req0)
  r6_print_str(em0)
  r6_free(em0)
  r6_free(req0)
  r6_free(m0)
  r6_free(p0)

  // Also test params appearing BEFORE id/method in JSON object
  let tricky: Handle = "{\\"params\\":{\\"id\\":999,\\"method\\":\\"fake\\"},\\"id\\":55,\\"method\\":\\"real_op\\"}"
  r6_print_i64(mcp_extract_id(tricky))
  let em_t: Handle = mcp_extract_method(tricky)
  r6_print_str(em_t)
  r6_free(em_t)
  r6_free(tricky)

  let ok_body: Handle = "{\\"status\\":\\"ready\\"}"
  let ok_res: Handle = mcp_build_result(7i64, ok_body)
  r6_print_str(ok_res)
  r6_free(ok_res)
  r6_free(ok_body)

  let err_msg: Handle = "Method not found"
  let err_res: Handle = mcp_build_error(7i64, -32601i64, err_msg)
  r6_print_str(err_res)
  r6_free(err_res)
  r6_free(err_msg)

  // Register tools using Stage-6c function pointers
  let reg: Handle = mcp_registry_new()
  let n1: Handle = "echo_tool"
  let n2: Handle = "calc_tool"
  let n3: Handle = "danger_tool"
  mcp_registry_register(reg, n1, tool_echo)
  mcp_registry_register(reg, n2, tool_calc)
  mcp_registry_register(reg, n3, tool_danger)

  provide McpPolicy { allow_tool: policy_block_danger, consume_budget: budget_two_calls } {
    // 1) Direct JSON-RPC tool dispatch (budget 2 -> 1)
    let a1: Handle = "{\\"msg\\":\\"hi\\"}"
    let q1: Handle = mcp_build_request(1i64, n1, a1)
    let r1: Handle = mcp_registry_dispatch(reg, q1)
    r6_print_str(r1)
    r6_free(r1)
    r6_free(q1)
    r6_free(a1)

    // 2) MCP tools/call envelope dispatch (budget 1 -> 0)
    let tc_m: Handle = "tools/call"
    let tc_p: Handle = "{\\"name\\":\\"calc_tool\\",\\"arguments\\":{\\"x\\":6}}"
    let q2: Handle = mcp_build_request(2i64, tc_m, tc_p)
    let r2: Handle = mcp_registry_dispatch(reg, q2)
    r6_print_str(r2)
    r6_free(r2)
    r6_free(q2)
    r6_free(tc_m)
    r6_free(tc_p)

    // 3) Denied by policy (-32001)
    let a3: Handle = "{}"
    let q3: Handle = mcp_build_request(3i64, n3, a3)
    let r3: Handle = mcp_registry_dispatch(reg, q3)
    r6_print_str(r3)
    r6_free(r3)
    r6_free(q3)
    r6_free(a3)

    // 4) Method not found (-32601)
    let unk: Handle = "no_such_tool"
    let a4: Handle = "{}"
    let q4: Handle = mcp_build_request(4i64, unk, a4)
    let r4: Handle = mcp_registry_dispatch(reg, q4)
    r6_print_str(r4)
    r6_free(r4)
    r6_free(q4)
    r6_free(unk)
    r6_free(a4)

    // 5) Budget exhausted (-32002)
    let a5: Handle = "{\\"again\\":1}"
    let q5: Handle = mcp_build_request(5i64, n1, a5)
    let r5: Handle = mcp_registry_dispatch(reg, q5)
    r6_print_str(r5)
    r6_free(r5)
    r6_free(q5)
    r6_free(a5)

    // 6) Nested provide override restores outer policy cleanly
    provide McpPolicy { allow_tool: mcp_policy_allow_all, consume_budget: mcp_budget_unlimited } {
      let a6: Handle = "{\\"nested\\":true}"
      let q6: Handle = mcp_build_request(6i64, n1, a6)
      let r6_resp: Handle = mcp_registry_dispatch(reg, q6)
      r6_print_str(r6_resp)
      r6_free(r6_resp)
      r6_free(q6)
      r6_free(a6)
    }

    // Back in outer scope: budget still 0 -> -32002
    let a7: Handle = "{}"
    let q7: Handle = mcp_build_request(7i64, n1, a7)
    let r7: Handle = mcp_registry_dispatch(reg, q7)
    r6_print_str(r7)
    r6_free(r7)
    r6_free(q7)
    r6_free(a7)
  }

  r6_free(n1)
  r6_free(n2)
  r6_free(n3)
  mcp_registry_free(reg)
  r6_free(state_h)
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res: stdRes } = compileAndRun(rc6, rt6Obj, tmp, 'test_mcp_std', stdSrc, [built.mcp.objPath], ['--import-rmi', built.mcp.rmiPath]);
      assert.equal(stdRes.status, 0, `test_mcp_std failed (${stdRes.status}): ${stdRes.stderr}`);
      const lines = stdRes.stdout.trim().split('\n');
      assert.deepEqual(lines, [
        '{"jsonrpc":"2.0","id":7,"method":"search_web","params":{"id":999,"method":"decoy","q":"runelle"}}',
        '7',
        'search_web',
        '55',
        'real_op',
        '{"jsonrpc":"2.0","id":7,"result":{"status":"ready"}}',
        '{"jsonrpc":"2.0","id":7,"error":{"code":-32601,"message":"Method not found"}}',
        '{"jsonrpc":"2.0","id":1,"result":{"echo":{"msg":"hi"}}}',
        '{"jsonrpc":"2.0","id":2,"result":{"answer":42}}',
        '{"jsonrpc":"2.0","id":3,"error":{"code":-32001,"message":"Policy denied"}}',
        '{"jsonrpc":"2.0","id":4,"error":{"code":-32601,"message":"Method not found"}}',
        '{"jsonrpc":"2.0","id":5,"error":{"code":-32002,"message":"Budget exceeded"}}',
        '{"jsonrpc":"2.0","id":6,"result":{"echo":{"nested":true}}}',
        '{"jsonrpc":"2.0","id":7,"error":{"code":-32002,"message":"Budget exceeded"}}',
        '0', // r6_vheap_live_handles() == 0
      ]);
      // Validate every JSON line is strictly parseable JSON-RPC 2.0
      for (const idx of [0, 5, 6, 7, 8, 9, 10, 11, 12, 13]) {
        const obj = JSON.parse(lines[idx]);
        assert.equal(obj.jsonrpc, '2.0', `invalid JSON-RPC 2.0 envelope at line ${idx}: ${lines[idx]}`);
      }

      // 5b: Spell syntax consumer using `spell`, `foundation`, `channel`, `art`, `bind`, `ward`, `anchor`
      const spellSrc = `spell
import s6_mcp

foundation SpellAudit {
  art tag(v: i64) -> i64
}

extern fn r6_free(h: Handle) -> i64
extern fn r6_len(h: Handle) -> u64
extern fn r6_str_eq(a: str, b: str) -> i64
extern fn r6_print_str(s: str) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

art audit_ok(v: i64) -> i64 {
  ward v > 0i64
  return v + 100i64
}

art spell_greet(args: Handle) -> Handle {
  anchor args as p, n {
    bind _first: i64 = if n > 0u64 { ptr_get8(p, 0u64, n) } else { 0i64 }
  }
  return "{\\"realm\\":\\"spell\\"}"
}

art spell_only_greet(name: Handle) -> i64 {
  bind ok_name: Handle = "greet"
  bind ok: i64 = r6_str_eq(name, ok_name)
  r6_free(ok_name)
  return ok
}

art main() -> i64 {
  bind reg: Handle = mcp_registry_new()
  bind tname: Handle = "greet"
  bind fname: Handle = "forbidden"
  mcp_registry_register(reg, tname, spell_greet)
  mcp_registry_register(reg, fname, spell_greet)

  channel SpellAudit { tag: audit_ok } {
    channel McpPolicy { allow_tool: spell_only_greet, consume_budget: mcp_budget_unlimited } {
      bind p1: Handle = "{\\"who\\":\\"agent\\"}"
      bind q1: Handle = mcp_build_request(11i64, tname, p1)
      bind r1: Handle = mcp_registry_dispatch(reg, q1)
      r6_print_str(r1)
      r6_free(r1)
      r6_free(q1)
      r6_free(p1)

      bind p2: Handle = "{}"
      bind q2: Handle = mcp_build_request(12i64, fname, p2)
      bind r2: Handle = mcp_registry_dispatch(reg, q2)
      r6_print_str(r2)
      r6_free(r2)
      r6_free(q2)
      r6_free(p2)

      r6_print_i64(SpellAudit::tag(7i64))
    }
  }

  r6_free(tname)
  r6_free(fname)
  mcp_registry_free(reg)
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res: spellRes } = compileAndRun(rc6, rt6Obj, tmp, 'test_mcp_spell', spellSrc, [built.mcp.objPath], ['--import-rmi', built.mcp.rmiPath]);
      assert.equal(spellRes.status, 0, `test_mcp_spell failed (${spellRes.status}): ${spellRes.stderr}`);
      assert.deepEqual(spellRes.stdout.trim().split('\n'), [
        '{"jsonrpc":"2.0","id":11,"result":{"realm":"spell"}}',
        '{"jsonrpc":"2.0","id":12,"error":{"code":-32001,"message":"Policy denied"}}',
        '107',
        '0', // r6_vheap_live_handles() == 0
      ]);

      // 5c: Negative capability test — dispatching without `provide`/`channel McpPolicy` MUST trap with exit 2
      const trapSrc = `program
import s6_mcp
extern fn r6_free(h: Handle) -> i64
fn h_noop(args: Handle) -> Handle {
  let _x: u64 = u64(args)
  return "{}"
}
fn main() -> i64 {
  let reg: Handle = mcp_registry_new()
  let nm: Handle = "noop"
  let pm: Handle = "{}"
  mcp_registry_register(reg, nm, h_noop)
  let req: Handle = mcp_build_request(1i64, nm, pm)
  let resp: Handle = mcp_registry_dispatch(reg, req)
  r6_free(resp)
  r6_free(req)
  r6_free(nm)
  r6_free(pm)
  mcp_registry_free(reg)
  return 0i64
}
`;
      const { res: trapRes } = compileAndRun(rc6, rt6Obj, tmp, 'test_mcp_trap', trapSrc, [built.mcp.objPath], ['--import-rmi', built.mcp.rmiPath]);
      assert.equal(trapRes.status, 2, `unhandled McpPolicy dispatch must trap with exit 2, got ${trapRes.status}`);
    });

    await t.test('6. Integrated all-4-module agent web pipeline (HTTP -> MCP -> HTML -> WS -> HTTP) & hygiene check', () => {
      const pipeSrc = `program
import s6_http
import s6_ws
import s6_html
import s6_mcp

extern fn r6_free(h: Handle) -> i64
extern fn r6_str_concat(a: str, b: str) -> String
extern fn r6_print_str(s: str) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn tool_scrape_summary(args: Handle) -> Handle {
  let _unused: u64 = u64(args)
  let page: Handle = "<html><body><script>bad()</script><article id=\\"summary\\">Stage-6 &amp; Web Ready</article></body></html>"
  let id_k: Handle = "summary"
  let txt: Handle = html_find_by_id_text(page, id_k)
  let pre: Handle = "{\\"summary\\":\\""
  let suf: Handle = "\\"}"
  let t1: Handle = r6_str_concat(pre, txt)
  let out: Handle = r6_str_concat(t1, suf)
  r6_free(page)
  r6_free(id_k)
  r6_free(txt)
  r6_free(pre)
  r6_free(suf)
  r6_free(t1)
  return out
}

fn main() -> i64 {
  let raw_http: Handle = "POST /mcp/v1/tools HTTP/1.1\\r\\nHost: agent.local\\r\\nContent-Type: application/json\\r\\n\\r\\n{\\"jsonrpc\\":\\"2.0\\",\\"id\\":99,\\"method\\":\\"scrape_summary\\",\\"params\\":{}}"
  let req: Handle = http_parse_req(raw_http)
  r6_free(raw_http)

  let route_pat: Handle = "/mcp/:ver/tools"
  let matched: i64 = http_route_match(route_pat, http_req_path(req))
  let ver_k: Handle = "ver"
  let ver_v: Handle = http_route_param(route_pat, http_req_path(req), ver_k)
  r6_print_i64(matched)
  r6_print_str(ver_v)
  r6_free(ver_v)
  r6_free(ver_k)
  r6_free(route_pat)

  let reg: Handle = mcp_registry_new()
  let tname: Handle = "scrape_summary"
  mcp_registry_register(reg, tname, tool_scrape_summary)
  r6_free(tname)

  let mut mcp_resp: Handle = Handle(0u64)
  provide McpPolicy { allow_tool: mcp_policy_allow_all, consume_budget: mcp_budget_unlimited } {
    mcp_resp = mcp_registry_dispatch(reg, http_req_body(req))
  }
  http_req_free(req)
  mcp_registry_free(reg)

  // Wrap MCP response into masked WebSocket text frame and decode back
  let ws_wire: Handle = ws_encode_frame(1i64, 1i64, 1i64, 0x11223344u64, mcp_resp)
  r6_free(mcp_resp)
  let ws_dec: Handle = ws_decode_frame(ws_wire)
  r6_free(ws_wire)

  // Wrap decoded WebSocket payload in HTTP/1.1 200 response
  let ct: Handle = "application/json"
  let http_out: Handle = http_build_resp(200i64, ct, ws_frame_payload(ws_dec))
  r6_print_str(ws_frame_payload(ws_dec))
  r6_print_i64(http_parse_status(http_out))
  r6_free(ct)
  r6_free(http_out)
  ws_frame_free(ws_dec)

  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const allObjs = [built.http.objPath, built.ws.objPath, built.html.objPath, built.mcp.objPath];
      const allRmiFlags = [
        '--import-rmi', built.http.rmiPath,
        '--import-rmi', built.ws.rmiPath,
        '--import-rmi', built.html.rmiPath,
        '--import-rmi', built.mcp.rmiPath,
      ];
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'test_pipeline', pipeSrc, allObjs, allRmiFlags);
      assert.equal(res.status, 0, `test_pipeline failed (${res.status}): ${res.stderr}`);
      assert.deepEqual(res.stdout.trim().split('\n'), [
        '1',
        'v1',
        '{"jsonrpc":"2.0","id":99,"result":{"summary":"Stage-6 & Web Ready"}}',
        '200',
        '0', // r6_vheap_live_handles() == 0
      ]);

      // Hygiene verification across all 5 owned files
      const forbiddenLang = new RegExp(['b', 'l', 'o', 'o', 'd'].join(''), 'i');
      const forbiddenHome = '/' + ['home', 'antigravity'].join('/');
      const ownedFiles = [
        path.join(STDLIB_S6_DIR, 'http.runelle'),
        path.join(STDLIB_S6_DIR, 'ws.runelle'),
        path.join(STDLIB_S6_DIR, 'html.runelle'),
        path.join(STDLIB_S6_DIR, 'mcp.runelle'),
        __filename,
      ];
      for (const fp of ownedFiles) {
        const text = fs.readFileSync(fp, 'utf8');
        assert.doesNotMatch(text, forbiddenLang, `forbidden identifier found in ${fp}`);
        assert.ok(!text.includes(forbiddenHome), `hardcoded home path found in ${fp}`);
        if (fp.endsWith('.runelle')) {
          assert.doesNotMatch(text, /\br4_/, `Stage-4 r4_* reference found in ${fp}`);
        }
      }
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
