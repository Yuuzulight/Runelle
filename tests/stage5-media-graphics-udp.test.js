'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const REPO_ROOT = path.resolve(__dirname, '..');
const STAGE4_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage4');
const STDLIB_S4_DIR = path.join(REPO_ROOT, 'stdlib', 'stage4');
const EFFECT_CHECK = path.join(REPO_ROOT, 'tools', 'verify', 'effect-check.js');
const { bootstrapStage4Compilers } = require(path.join(REPO_ROOT, 'tools', 'ci', 'stage4-cross-verify.js'));

const SKIP = process.platform !== 'linux' || process.arch !== 'x64';
const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };

const NEW_MODS = ['png', 'canvas2d', 'math3d', 'audio_dsp', 'ipc'];

function runBounded(exe, args = [], opts = {}) {
  const { input, cwd, env = CLEAN_ENV, timeout = 30000 } = opts;
  const r = spawnSync('/usr/bin/setpriv', [
    '--no-new-privs', '/usr/bin/prlimit', '--cpu=20', '--', exe, ...args,
  ], {
    cwd,
    env,
    input,
    maxBuffer: 32 << 20,
    timeout,
  });
  if (r.error) throw r.error;
  return r;
}

function crc32Buf(buf) {
  let c = 0xffffffff >>> 0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let j = 0; j < 8; j++) {
      c = (c & 1) ? ((c >>> 1) ^ 0xedb88320) >>> 0 : (c >>> 1);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function makePngChunk(typeStr, data) {
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(typeStr, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32Buf(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

// Reference Node PNG encoder supporting explicit single filter (0..4) + split IDAT + tEXt.
function encodePngWithFilter(rgba, width, height, filterType, splitIdat = false) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const bpp = 4;
  const stride = width * bpp;
  const raw = Buffer.alloc((1 + stride) * height);
  for (let y = 0; y < height; y++) {
    const outRow = y * (1 + stride);
    raw[outRow] = filterType;
    for (let x = 0; x < stride; x++) {
      const cur = rgba[y * stride + x];
      const a = x >= bpp ? rgba[y * stride + x - bpp] : 0;
      const b = y > 0 ? rgba[(y - 1) * stride + x] : 0;
      const c = (y > 0 && x >= bpp) ? rgba[(y - 1) * stride + x - bpp] : 0;
      let pred = 0;
      if (filterType === 1) pred = a;
      else if (filterType === 2) pred = b;
      else if (filterType === 3) pred = (a + b) >> 1;
      else if (filterType === 4) pred = paethPredictor(a, b, c);
      raw[outRow + 1 + x] = (cur - pred) & 0xff;
    }
  }
  const z = zlib.deflateSync(raw, { level: 6 });
  const chunks = [sig, makePngChunk('IHDR', ihdr)];
  chunks.push(makePngChunk('tEXt', Buffer.from('Software\0RunelleTest', 'ascii')));
  if (splitIdat && z.length > 8) {
    const mid = Math.floor(z.length / 2);
    chunks.push(makePngChunk('IDAT', z.subarray(0, mid)));
    chunks.push(makePngChunk('IDAT', z.subarray(mid)));
  } else {
    chunks.push(makePngChunk('IDAT', z));
  }
  chunks.push(makePngChunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(chunks);
}

// Reference Node PNG decoder validating signature, chunk CRC32, zlib, and all 5 filters.
function decodePngRef(pngBuf) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  assert.ok(pngBuf.subarray(0, 8).equals(sig), 'bad PNG signature');
  let pos = 8;
  let width = 0, height = 0, colorType = 0;
  const idats = [];
  let sawIend = false;
  while (pos < pngBuf.length) {
    const clen = pngBuf.readUInt32BE(pos);
    const type = pngBuf.subarray(pos + 4, pos + 8).toString('ascii');
    const data = pngBuf.subarray(pos + 8, pos + 8 + clen);
    const wantCrc = pngBuf.readUInt32BE(pos + 8 + clen);
    const gotCrc = crc32Buf(pngBuf.subarray(pos + 4, pos + 8 + clen));
    assert.equal(gotCrc, wantCrc, `CRC mismatch in chunk ${type}`);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      assert.equal(data[8], 8);
      colorType = data[9];
      assert.equal(data[10], 0);
      assert.equal(data[11], 0);
      assert.equal(data[12], 0);
    } else if (type === 'IDAT') {
      idats.push(data);
    } else if (type === 'IEND') {
      sawIend = true;
      break;
    }
    pos += 12 + clen;
  }
  assert.ok(sawIend, 'missing IEND');
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : -1;
  assert.ok(bpp > 0, `unexpected colorType ${colorType}`);
  const raw = zlib.inflateSync(Buffer.concat(idats));
  const stride = width * bpp;
  assert.equal(raw.length, (1 + stride) * height);
  const out = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (1 + stride)];
    assert.ok(f >= 0 && f <= 4, `bad filter ${f}`);
    for (let x = 0; x < stride; x++) {
      const v = raw[y * (1 + stride) + 1 + x];
      const a = x >= bpp ? out[y * stride + x - bpp] : 0;
      const b = y > 0 ? out[(y - 1) * stride + x] : 0;
      const c = (y > 0 && x >= bpp) ? out[(y - 1) * stride + x - bpp] : 0;
      let pred = 0;
      if (f === 1) pred = a;
      else if (f === 2) pred = b;
      else if (f === 3) pred = (a + b) >> 1;
      else if (f === 4) pred = paethPredictor(a, b, c);
      out[y * stride + x] = (v + pred) & 0xff;
    }
  }
  return { width, height, colorType, data: out };
}

function f32ToBits(v) {
  const b = Buffer.alloc(4);
  b.writeFloatBE(v, 0);
  return b.readInt32BE(0);
}

function oscStr(s) {
  const raw = Buffer.from(s, 'ascii');
  const padded = (raw.length + 4) & ~3;
  const out = Buffer.alloc(padded);
  raw.copy(out);
  return out;
}

function buildOscRef(addr, types, args) {
  const parts = [oscStr(addr), oscStr(',' + types)];
  for (let i = 0; i < types.length; i++) {
    const t = types[i];
    if (t === 'f') {
      const b = Buffer.alloc(4);
      b.writeFloatBE(args[i], 0);
      parts.push(b);
    } else if (t === 'i') {
      const b = Buffer.alloc(4);
      b.writeInt32BE(args[i], 0);
      parts.push(b);
    } else if (t === 's') {
      parts.push(oscStr(args[i]));
    }
  }
  return Buffer.concat(parts);
}

function combineLibs(libs, mainSrc) {
  const parts = libs.map(m => fs.readFileSync(path.join(STDLIB_S4_DIR, `${m}.runelle`), 'utf8'));
  parts.push(mainSrc);
  return parts.join('\n\n') + '\n';
}

let cachedFx = null;
function getFixture() {
  if (cachedFx) return cachedFx;
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-p16-media-'));
  const compDir = path.join(workDir, 'compilers');
  fs.mkdirSync(compDir, { recursive: true });
  const compilers = bootstrapStage4Compilers(compDir, ['linux-x64']);
  const rc4 = compilers['linux-x64'];

  const rt4Obj = path.join(workDir, 'runtime-stage4.o');
  const rtPortObj = path.join(workDir, 'runtime-stage4-portable.o');
  const rtEvObj = path.join(workDir, 'runtime-stage4-eventloop.o');
  const rtGuiObj = path.join(workDir, 'runtime-stage4-gui.o');

  execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c',
    path.join(STAGE4_DIR, 'runtime-stage4.c'), '-o', rt4Obj], { env: CLEAN_ENV });
  execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-c',
    path.join(STAGE4_DIR, 'runtime-stage4-portable.c'), '-o', rtPortObj], { env: CLEAN_ENV });
  for (const cc of ['gcc', 'clang']) {
    const tmpObj = path.join(workDir, `check-ev-${cc}.o`);
    execFileSync(cc, ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c',
      path.join(STAGE4_DIR, 'runtime-stage4-eventloop.c'), '-o', tmpObj], { env: CLEAN_ENV });
    const tmpGui = path.join(workDir, `check-gui-${cc}.o`);
    execFileSync(cc, ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c',
      path.join(STAGE4_DIR, 'runtime-stage4-gui.c'), '-o', tmpGui], { env: CLEAN_ENV });
  }
  execFileSync('gcc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c',
    path.join(STAGE4_DIR, 'runtime-stage4-eventloop.c'), '-o', rtEvObj], { env: CLEAN_ENV });
  execFileSync('gcc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c',
    path.join(STAGE4_DIR, 'runtime-stage4-gui.c'), '-o', rtGuiObj], { env: CLEAN_ENV });

  // Also bootstrap rc4opt_3 to verify all 5 modules under optimizer
  const rc4optObj = path.join(workDir, 'rc4opt.o');
  const rc4optExe = path.join(workDir, 'rc4opt_3');
  const optSrc = fs.readFileSync(path.join(STAGE4_DIR, 'runellec4-opt.runelle'));
  const rOpt = runBounded(rc4, [], { input: optSrc });
  assert.equal(rOpt.status, 0, `rc4opt_3 build failed: ${rOpt.stderr.toString()}`);
  fs.writeFileSync(rc4optObj, rOpt.stdout);
  execFileSync('cc', [rt4Obj, rc4optObj, '-Wl,-z,noexecstack', '-o', rc4optExe], { env: CLEAN_ENV });

  const compileAndRun = (name, libs, mainSrc, opts = {}) => {
    const src = combineLibs(libs, mainSrc);
    const compiler = opts.useOpt ? rc4optExe : rc4;
    const objPath = path.join(workDir, `${name}.o`);
    const exePath = path.join(workDir, name);
    const cr = runBounded(compiler, [], { input: src });
    assert.equal(cr.status, 0, `${name} compile failed (exit ${cr.status}): ${cr.stderr.toString()}`);
    fs.writeFileSync(objPath, cr.stdout);
    const linkObjs = [opts.portable ? rtPortObj : rt4Obj];
    if (libs.includes('event_loop')) linkObjs.push(rtEvObj);
    if (libs.includes('gui')) linkObjs.push(rtGuiObj);
    linkObjs.push(objPath);
    execFileSync('cc', [...linkObjs, '-Wl,-z,noexecstack', '-o', exePath], { env: CLEAN_ENV });
    return runBounded(exePath, opts.args || [], { env: { ...CLEAN_ENV, ...(opts.env || {}) } });
  };

  cachedFx = { workDir, rc4, rc4optExe, rtEvObj, rtGuiObj, compileAndRun };
  return cachedFx;
}

test.after(() => {
  if (cachedFx) {
    fs.rmSync(cachedFx.workDir, { recursive: true, force: true });
    cachedFx = null;
  }
});

test('effect-check, zero export collisions, and rc4_3 + rc4opt_3 compile clean', { skip: SKIP }, () => {
  const ecFiles = [...NEW_MODS, 'event_loop', 'gui'].map(m => path.join(STDLIB_S4_DIR, `${m}.runelle`));
  const ec = spawnSync(process.execPath, [EFFECT_CHECK, ...ecFiles], { encoding: 'utf8' });
  assert.equal(ec.status, 0, `effect-check failed: ${ec.stdout} ${ec.stderr}`);
  assert.match(ec.stdout, /violations=0 parseErrors=0/);

  // Zero export collisions across ALL stdlib/stage4/*.runelle
  const seen = new Map();
  for (const f of fs.readdirSync(STDLIB_S4_DIR).sort()) {
    if (!f.endsWith('.runelle')) continue;
    const s = fs.readFileSync(path.join(STDLIB_S4_DIR, f), 'utf8');
    for (const m of s.matchAll(/^\s*export\s+(?:fn|const)\s+([A-Za-z0-9_]+)/gm)) {
      assert.ok(!seen.has(m[1]), `export collision: ${m[1]} in ${seen.get(m[1])} and ${f}`);
      seen.set(m[1], f);
    }
  }

  // Zero forbidden cross-module imports inside the 5 new modules
  for (const m of NEW_MODS) {
    const s = fs.readFileSync(path.join(STDLIB_S4_DIR, `${m}.runelle`), 'utf8');
    assert.ok(!/^\s*(?:import|access)\s+/m.test(s), `${m}.runelle must have zero cross-module imports`);
  }

  const fx = getFixture();
  // Verify NEEDED: [libc.so.6] only (zero libm) on linked eventloop+gui executable
  const rProbe = fx.compileAndRun('abi_probe', ['event_loop', 'gui', ...NEW_MODS], `
program
fn main() -> Int {
  let cv = c2d_new(4, 4)
  let h = c2d_hash(cv)
  c2d_free(cv)
  return if h != 0 { 0 } else { 1 }
}
`);
  assert.equal(rProbe.status, 0, rProbe.stderr.toString());
  const readelfOut = execFileSync('readelf', ['-d', path.join(fx.workDir, 'abi_probe')], { encoding: 'utf8' });
  const needed = [...readelfOut.matchAll(/\(NEEDED\)\s+Shared library: \[([^\]]+)\]/g)].map(m => m[1]);
  assert.deepEqual(needed, ['libc.so.6'], `unexpected NEEDED libs: ${needed.join(', ')}`);

  // Verify all 5 modules combined under rc4opt_3 and Spell-style program
  const rOpt = fx.compileAndRun('opt_probe', NEW_MODS, `
program
fn main() -> Int {
  let v = vec3_new(M3D_ONE, 0, 0)
  let l = vec3_len(v)
  vec3_free(v)
  return if l == M3D_ONE { 0 } else { 1 }
}
`, { useOpt: true });
  assert.equal(rOpt.status, 0, rOpt.stderr.toString());

  const rSpell = fx.compileAndRun('spell_probe', NEW_MODS, `
system
art main() -> Int {
  let v = vec2_new(M3D_ONE, 0)
  geis vec2_len(v) == M3D_ONE
  vec2_free(v)
  return 0
}
`);
  assert.equal(rSpell.status, 0, rSpell.stderr.toString());
});

test('UDP epoll loopback echo, OSC/VMC round-trip, and safety traps', { skip: SKIP }, () => {
  const fx = getFixture();
  const vmcBits = [
    f32ToBits(1.25), f32ToBits(-2.5), f32ToBits(0.125),
    f32ToBits(0.0), f32ToBits(0.70710677), f32ToBits(0.0), f32ToBits(0.70710677),
  ];
  const rEcho = fx.compileAndRun('udp_osc_echo', ['event_loop', 'ipc', 'mem', 'io', 'str'], `
program
fn main() -> Int {
  let ev = ev_new()
  let srv = ev_udp_bind(0)
  let cli = ev_udp_bind(0)
  geis srv > 0 && cli > 0
  let sp = ev_udp_local_port(srv)
  let cp = ev_udp_local_port(cli)
  geis sp >= 1 && sp <= 65535 && cp >= 1 && cp <= 65535 && sp != cp

  geis ev_watch(ev, srv, EV_READ, 11) == 0
  geis ev_watch(ev, cli, EV_READ, 22) == 0

  let bone = "Hips"
  let args = alloc(8 * 4)
  set32(args, 0, bone)
  set32(args, 1, ${vmcBits[0]})
  set32(args, 2, ${vmcBits[1]})
  set32(args, 3, ${vmcBits[2]})
  set32(args, 4, ${vmcBits[3]})
  set32(args, 5, ${vmcBits[4]})
  set32(args, 6, ${vmcBits[5]})
  set32(args, 7, ${vmcBits[6]})

  let pkt = osc_encode_msg("/VMC/Ext/Bone/Pos", "sfffffff", args, 8)
  geis pkt > 0
  let pkt_len = len(pkt)
  geis (pkt_len & 3) == 0
  geis ev_udp_send(cli, "127.0.0.1", sp, pkt, 0, pkt_len) == pkt_len

  let rbuf = alloc(512)
  let meta = alloc(4)
  let mut srv_got = 0
  let mut cli_got = 0
  let mut iters = 0
  while iters < 200 && (srv_got == 0 || cli_got == 0) {
    let nev = ev_poll(ev, 50)
    let mut i = 0
    while i < nev {
      let tag = ev_event_tag(ev, i)
      let kind = ev_event_kind(ev, i)
      if tag == 11 && ev_has_kind(kind, EV_READ) == 1 {
        let n = ev_udp_recv(srv, rbuf, 0, 512, meta)
        geis n == pkt_len
        geis get32(meta, 0) == cp
        geis ev_udp_send(srv, "localhost", cp, rbuf, 0, n) == n
        srv_got = 1
      } else if tag == 22 && ev_has_kind(kind, EV_READ) == 1 {
        let n = ev_udp_recv(cli, rbuf, 0, 512, meta)
        geis n == pkt_len
        geis get32(meta, 0) == sp
        let msg = osc_parse_msg(rbuf, 0, n)
        geis msg > 0
        geis str_eq(osc_get_addr(msg), "/VMC/Ext/Bone/Pos") == 1
        geis osc_get_arg_count(msg) == 8
        geis osc_get_arg_type(msg, 0) == 115
        geis str_eq(osc_get_arg_str(msg, 0), "Hips") == 1
        geis osc_get_arg_type(msg, 1) == 102
        geis osc_get_arg_f32_bits(msg, 1) == ${vmcBits[0]}
        geis osc_get_arg_f32_bits(msg, 2) == ${vmcBits[1]}
        geis osc_get_arg_f32_bits(msg, 7) == ${vmcBits[6]}
        osc_msg_free(msg)
        cli_got = 1
      }
      i = i + 1
    }
    iters = iters + 1
  }
  geis srv_got == 1 && cli_got == 1

  // Non-blocking empty recv returns -1 (EAGAIN)
  geis ev_udp_recv(cli, rbuf, 0, 64, 0) == -1

  // Bad host returns -1 without crashing
  geis ev_udp_send(cli, "999.999.999.999", sp, pkt, 0, pkt_len) == -1

  // IPC 4-byte LE framing round-trip (JSON + binary NUL bytes + offset)
  let payload = alloc(8)
  set8(payload, 0, 123); set8(payload, 1, 0); set8(payload, 2, 255); set8(payload, 3, 125)
  set8(payload, 4, 65); set8(payload, 5, 66); set8(payload, 6, 67); set8(payload, 7, 10)
  let frame = ipc_frame_encode(payload)
  geis len(frame) == 12
  geis get8(frame, 0) == 8 && get8(frame, 1) == 0 && get8(frame, 2) == 0 && get8(frame, 3) == 0
  let stream = alloc(16)
  copy(stream, 4, frame, 0, 12)
  let dec = ipc_frame_decode(stream, 4)
  geis dec > 0 && len(dec) == 8
  geis get8(dec, 1) == 0 && get8(dec, 2) == 255 && get8(dec, 7) == 10
  geis ipc_frame_decode(stream, 13) == -1
  geis ipc_frame_decode(frame, 0) > 0
  free(dec); free(stream); free(frame); free(payload)

  // Malformed OSC rejected cleanly
  let bad = alloc(8)
  set8(bad, 0, 65); set8(bad, 1, 0)
  geis osc_parse_msg(bad, 0, 8) == -1
  geis osc_parse_msg(bad, 0, 5) == -1
  free(bad)

  free(meta); free(rbuf); free(pkt); free(args)
  geis ev_udp_close(cli) == 0
  geis ev_udp_close(srv) == 0
  geis ev_free(ev) == 0
  io_println("UDP_OSC_IPC_OK")
  return 0
}
`);
  assert.equal(rEcho.status, 0, `stderr=${rEcho.stderr.toString()} stdout=${rEcho.stdout.toString()}`);
  assert.equal(rEcho.stdout.toString(), 'UDP_OSC_IPC_OK\n');

  // Deterministic OSC byte-for-byte parity vs Node reference encoder
  const refOsc = buildOscRef('/avatar/state', 'fis', [3.5, -42, 'hi']);
  const refPath = path.join(fx.workDir, 'ref.osc');
  const outPath = path.join(fx.workDir, 'got.osc');
  fs.writeFileSync(refPath, refOsc);
  const rOscCmp = fx.compileAndRun('osc_ref_cmp', ['ipc', 'mem', 'io', 'str'], `
program
fn main() -> Int {
  let args = alloc(12)
  set32(args, 0, ${f32ToBits(3.5)})
  set32(args, 1, -42)
  set32(args, 2, "hi")
  let enc = osc_encode_msg("/avatar/state", ",fis", args, 3)
  geis enc > 0
  geis io_file_write("${outPath}", enc) == 0
  let ref = io_file_read("${refPath}")
  geis len(ref) == len(enc)
  let msg = osc_parse_msg(ref, 0, len(ref))
  geis msg > 0
  geis str_eq(osc_get_addr(msg), "/avatar/state") == 1
  geis osc_get_arg_f32_bits(msg, 0) == ${f32ToBits(3.5)}
  geis osc_get_arg_i32(msg, 1) == -42
  geis str_eq(osc_get_arg_str(msg, 2), "hi") == 1
  osc_msg_free(msg)
  free(ref); free(enc); free(args)
  return 0
}
`);
  assert.equal(rOscCmp.status, 0, rOscCmp.stderr.toString());
  assert.ok(fs.readFileSync(outPath).equals(refOsc), 'OSC bytes mismatch vs Node reference');

  // UDP safety traps (all must exit 2)
  const traps = [
    ['udp_trap_uaf', `let u = ev_udp_bind(0); ev_udp_close(u); return ev_udp_local_port(u)`],
    ['udp_trap_dbl_close', `let u = ev_udp_bind(0); ev_udp_close(u); return ev_udp_close(u)`],
    ['udp_trap_wrong_kind', `let t = ev_tcp_listen(0, 4); return ev_udp_close(t)`],
    ['udp_trap_bad_port_bind', `return ev_udp_bind(65536)`],
    ['udp_trap_bad_port_send', `let u = ev_udp_bind(0); let b = alloc(4); return r4_ev_udp_send(u, "127.0.0.1", 0, b, 0, 4)`],
    ['udp_trap_oob', `let u = ev_udp_bind(0); let b = alloc(4); return r4_ev_udp_recv(u, b, 2147483647, 1, 0)`],
  ];
  for (const [tid, body] of traps) {
    const rt = fx.compileAndRun(tid, ['event_loop', 'mem'], `
program
fn main() -> Int {
  ${body}
}
`);
    assert.equal(rt.status, 2, `${tid} expected exit 2, got ${rt.status}: ${rt.stderr.toString()}`);
  }
});

test('GUI flags and premultiplied BGRA copy + exact bounds traps', { skip: SKIP }, () => {
  const fx = getFixture();
  const rGui = fx.compileAndRun('gui_flags_bgra', ['gui', 'mem', 'io'], `
program
fn main() -> Int {
  let w = gui_open(2, 2, "overlay", GUI_FLAG_HEADLESS)
  geis w > 0
  geis gui_set_flags(w, GUI_WIN_BORDERLESS | GUI_WIN_TRANSPARENT | GUI_WIN_ALWAYS_ON_TOP) == 0
  geis gui_set_flags(w, 0) == 0

  // (0,0): opaque red, (1,0): half-alpha cyan (0, 200, 100, 128)
  // (0,1): transparent white (255,255,255,0), (1,1): quarter-alpha (200,100,50,64)
  gui_set_pixel(w, 0, 0, gui_rgba(255, 0, 0, 255))
  gui_set_pixel(w, 1, 0, gui_rgba(0, 200, 100, 128))
  gui_set_pixel(w, 0, 1, gui_rgba(255, 255, 255, 0))
  gui_set_pixel(w, 1, 1, gui_rgba(200, 100, 50, 64))

  let straight = alloc(18)
  geis gui_copy_bgra(w, straight, 2, 0) == 16
  // BGRA order: pixel (0,0) = (0,0,255,255)
  geis get8(straight, 2) == 0 && get8(straight, 3) == 0 && get8(straight, 4) == 255 && get8(straight, 5) == 255
  // pixel (1,0) straight = (100,200,0,128)
  geis get8(straight, 6) == 100 && get8(straight, 7) == 200 && get8(straight, 8) == 0 && get8(straight, 9) == 128

  let premul = alloc(16)
  geis gui_copy_bgra(w, premul, 0, 1) == 16
  // pixel (1,0) premul: b=(100*128+127)/255=50, g=(200*128+127)/255=100, r=0, a=128
  geis get8(premul, 4) == 50 && get8(premul, 5) == 100 && get8(premul, 6) == 0 && get8(premul, 7) == 128
  // pixel (0,1) premul: a=0 -> (0,0,0,0)
  geis get8(premul, 8) == 0 && get8(premul, 9) == 0 && get8(premul, 10) == 0 && get8(premul, 11) == 0
  // pixel (1,1) premul: b=(50*64+127)/255=13, g=(100*64+127)/255=25, r=(200*64+127)/255=50, a=64
  geis get8(premul, 12) == 13 && get8(premul, 13) == 25 && get8(premul, 14) == 50 && get8(premul, 15) == 64

  free(premul); free(straight)
  gui_close(w)
  io_println("GUI_FLAGS_BGRA_OK")
  return 0
}
`);
  assert.equal(rGui.status, 0, `stderr=${rGui.stderr.toString()}`);
  assert.equal(rGui.stdout.toString(), 'GUI_FLAGS_BGRA_OK\n');

  const traps = [
    ['gui_trap_bad_flags', `let w = gui_open(2, 2, "t", GUI_FLAG_HEADLESS); return r4_gui_set_flags(w, 8)`],
    ['gui_trap_neg_flags', `let w = gui_open(2, 2, "t", GUI_FLAG_HEADLESS); return r4_gui_set_flags(w, -1)`],
    ['gui_trap_bgra_oob', `let w = gui_open(2, 2, "t", GUI_FLAG_HEADLESS); let b = alloc(16); return r4_gui_copy_bgra(w, b, 1, 0)`],
    ['gui_trap_bgra_uaf', `let w = gui_open(2, 2, "t", GUI_FLAG_HEADLESS); gui_close(w); let b = alloc(16); return gui_copy_bgra(w, b, 0, 0)`],
  ];
  for (const [tid, body] of traps) {
    const rt = fx.compileAndRun(tid, ['gui', 'mem'], `
program
fn main() -> Int {
  ${body}
}
`);
    assert.equal(rt.status, 2, `${tid} expected exit 2, got ${rt.status}: ${rt.stderr.toString()}`);
  }
});

test('PNG byte-exact round-trip across all 5 filters + Node zlib interop + corrupt rejection', { skip: SKIP }, () => {
  const fx = getFixture();
  const W = 24, H = 18;
  const rgba = Buffer.alloc(W * H * 4);
  let seed = 0x12345678;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const i = (y * W + x) * 4;
      if (y < 6) {
        rgba[i] = (x * 11) & 255; rgba[i + 1] = (y * 37) & 255; rgba[i + 2] = 180; rgba[i + 3] = 255;
      } else if (y < 12) {
        const chk = ((x >> 1) + (y >> 1)) & 1;
        rgba[i] = chk ? 240 : 20; rgba[i + 1] = chk ? 80 : 200; rgba[i + 2] = chk ? 10 : 220; rgba[i + 3] = chk ? 255 : 128;
      } else {
        rgba[i] = seed & 255; rgba[i + 1] = (seed >>> 8) & 255; rgba[i + 2] = (seed >>> 16) & 255; rgba[i + 3] = (seed >>> 24) & 255;
      }
    }
  }
  const rawPath = path.join(fx.workDir, 'src.rgba');
  fs.writeFileSync(rawPath, rgba);

  const fPaths = [];
  for (let f = 0; f < 5; f++) {
    const p = path.join(fx.workDir, `filter_${f}.png`);
    fs.writeFileSync(p, encodePngWithFilter(rgba, W, H, f, f === 4));
    fPaths.push(p);
  }
  const badPng = Buffer.from(fs.readFileSync(fPaths[0]));
  badPng[badPng.length - 1] ^= 0xff;
  const badPath = path.join(fx.workDir, 'bad.png');
  fs.writeFileSync(badPath, badPng);

  const encRgbaPath = path.join(fx.workDir, 'r4_rgba.png');
  const encRgbPath = path.join(fx.workDir, 'r4_rgb.png');

  const rPng = fx.compileAndRun('png_all_filters', ['png', 'mem', 'io'], `
program
fn check_file(path_h: Int, ref_h: Int, w: Int, h: Int) -> Int {
  let buf = io_file_read(path_h)
  let img = png_decode(buf)
  geis png_is_err(img) == 0
  geis png_width(img) == w
  geis png_height(img) == h
  let px = png_pixels(img)
  let n = w * h * 4
  geis len(px) == n
  let mut i = 0
  while i < n {
    if get8(px, i) != get8(ref_h, i) {
      return 1
    }
    i = i + 1
  }
  png_free(img)
  free(buf)
  return 0
}
fn main() -> Int {
  let ref = io_file_read("${rawPath}")
  geis check_file("${fPaths[0]}", ref, ${W}, ${H}) == 0
  geis check_file("${fPaths[1]}", ref, ${W}, ${H}) == 0
  geis check_file("${fPaths[2]}", ref, ${W}, ${H}) == 0
  geis check_file("${fPaths[3]}", ref, ${W}, ${H}) == 0
  geis check_file("${fPaths[4]}", ref, ${W}, ${H}) == 0

  // Encode RGBA -> write -> self-decode
  let enc = png_encode_rgba(ref, ${W}, ${H})
  geis io_file_write("${encRgbaPath}", enc) == 0
  let dec = png_decode(enc)
  geis png_is_err(dec) == 0 && png_width(dec) == ${W} && png_height(dec) == ${H}
  let mut i = 0
  while i < len(ref) {
    geis get8(png_pixels(dec), i) == get8(ref, i)
    i = i + 1
  }
  png_free(dec); free(enc)

  // Encode RGB -> write -> self-decode (alpha=255)
  let rgb = alloc(${W * H * 3})
  let mut p = 0
  while p < ${W * H} {
    set8(rgb, p * 3 + 0, get8(ref, p * 4 + 0))
    set8(rgb, p * 3 + 1, get8(ref, p * 4 + 1))
    set8(rgb, p * 3 + 2, get8(ref, p * 4 + 2))
    p = p + 1
  }
  let enc_rgb = png_encode_rgb(rgb, ${W}, ${H})
  geis io_file_write("${encRgbPath}", enc_rgb) == 0
  let dec_rgb = png_decode(enc_rgb)
  geis png_is_err(dec_rgb) == 0
  p = 0
  while p < ${W * H} {
    geis get8(png_pixels(dec_rgb), p * 4 + 0) == get8(rgb, p * 3 + 0)
    geis get8(png_pixels(dec_rgb), p * 4 + 1) == get8(rgb, p * 3 + 1)
    geis get8(png_pixels(dec_rgb), p * 4 + 2) == get8(rgb, p * 3 + 2)
    geis get8(png_pixels(dec_rgb), p * 4 + 3) == 255
    p = p + 1
  }
  png_free(dec_rgb); free(enc_rgb); free(rgb)

  // Corrupt CRC rejected cleanly
  let bad = io_file_read("${badPath}")
  let bad_img = png_decode(bad)
  geis png_is_err(bad_img) == 1 && png_width(bad_img) == 0 && png_height(bad_img) == 0 && png_pixels(bad_img) == 0
  png_free(bad_img); free(bad)
  free(ref)
  io_println("PNG_ALL_OK")
  return 0
}
`);
  assert.equal(rPng.status, 0, `stderr=${rPng.stderr.toString()}`);
  assert.equal(rPng.stdout.toString(), 'PNG_ALL_OK\n');

  const decRgba = decodePngRef(fs.readFileSync(encRgbaPath));
  assert.equal(decRgba.width, W);
  assert.equal(decRgba.height, H);
  assert.equal(decRgba.colorType, 6);
  assert.ok(decRgba.data.equals(rgba), 'Runelle RGBA PNG mismatch in Node zlib decode');

  const decRgb = decodePngRef(fs.readFileSync(encRgbPath));
  assert.equal(decRgb.width, W);
  assert.equal(decRgb.height, H);
  assert.equal(decRgb.colorType, 2);
  for (let i = 0; i < W * H; i++) {
    assert.equal(decRgb.data[i * 3 + 0], rgba[i * 4 + 0]);
    assert.equal(decRgb.data[i * 3 + 1], rgba[i * 4 + 1]);
    assert.equal(decRgb.data[i * 3 + 2], rgba[i * 4 + 2]);
  }
});

test('Canvas2D AA shapes, bilinear textured triangle, 8x8 font deterministic hash & PNG export', { skip: SKIP }, () => {
  const fx = getFixture();
  const outPng = path.join(fx.workDir, 'canvas.png');
  const prog = `
program
fn main() -> Int {
  let cv = c2d_new(64, 48)
  c2d_clear(cv, 0x101820ff)
  c2d_fill_round_rect(cv, 4, 4, 56, 40, 8, 0x243b55cc)
  c2d_draw_line_aa(cv, 2, 2, 61, 45, 0xffd166ff)
  c2d_draw_line_aa(cv, 61, 2, 2, 45, 0x06d6a080)

  // 2x2 RGBA texture with semi-transparent corner to test bilinear + premultiplied alpha
  let tex = alloc(16)
  set8(tex, 0, 255); set8(tex, 1, 0);   set8(tex, 2, 0);   set8(tex, 3, 255)
  set8(tex, 4, 0);   set8(tex, 5, 255); set8(tex, 6, 0);   set8(tex, 7, 128)
  set8(tex, 8, 0);   set8(tex, 9, 0);   set8(tex, 10, 255); set8(tex, 11, 255)
  set8(tex, 12, 255); set8(tex, 13, 255); set8(tex, 14, 0); set8(tex, 15, 0)

  let v0 = alloc(48)
  set32(v0, 0, 12); set32(v0, 1, 10); set32(v0, 2, 0);     set32(v0, 3, 0)
  set32(v0, 4, 52); set32(v0, 5, 14); set32(v0, 6, 65536); set32(v0, 7, 0)
  set32(v0, 8, 24); set32(v0, 9, 38); set32(v0, 10, 0);    set32(v0, 11, 65536)
  c2d_fill_triangle_tex(cv, v0, tex, 2, 2, 0xffffffff)

  // Second CCW triangle with tint
  let v1 = alloc(48)
  set32(v1, 0, 52); set32(v1, 1, 14); set32(v1, 2, 65536); set32(v1, 3, 0)
  set32(v1, 4, 24); set32(v1, 5, 38); set32(v1, 6, 0);     set32(v1, 7, 65536)
  set32(v1, 8, 54); set32(v1, 9, 40); set32(v1, 10, 65536); set32(v1, 11, 65536)
  c2d_fill_triangle_tex(cv, v1, tex, 2, 2, 0xccffffff)

  c2d_draw_text8(cv, 8, 18, "RUNELLE", 0xffffffff, 1)
  c2d_draw_text8(cv, 8, 30, "OK!", 0xffaa00ff, 1)

  let h1 = c2d_hash(cv)
  let enc = png_encode_rgba(c2d_pixels(cv), c2d_width(cv), c2d_height(cv))
  geis io_file_write("${outPng}", enc) == 0
  let dec = png_decode(enc)
  geis png_is_err(dec) == 0
  let mut i = 0
  let px = c2d_pixels(cv)
  let dpx = png_pixels(dec)
  while i < len(px) {
    geis get8(px, i) == get8(dpx, i)
    i = i + 1
  }
  png_free(dec); free(enc); free(v1); free(v0); free(tex); c2d_free(cv)
  io_print("HASH=")
  let hs = str_from_i32(h1)
  io_println(hs)
  free(hs)
  return 0
}
`;
  const r1 = fx.compileAndRun('c2d_rc4', ['canvas2d', 'png', 'mem', 'io', 'str'], prog);
  const r2 = fx.compileAndRun('c2d_opt', ['canvas2d', 'png', 'mem', 'io', 'str'], prog, { useOpt: true });
  assert.equal(r1.status, 0, r1.stderr.toString());
  assert.equal(r2.status, 0, r2.stderr.toString());
  assert.equal(r1.stdout.toString(), r2.stdout.toString(), 'rc4_3 vs rc4opt_3 canvas hash diverged');
  assert.match(r1.stdout.toString(), /^HASH=-?\d+\n$/);

  const decoded = decodePngRef(fs.readFileSync(outPng));
  assert.equal(decoded.width, 64);
  assert.equal(decoded.height, 48);
  const bgR = 0x10, bgG = 0x18, bgB = 0x20;
  let nonBg = 0;
  for (let i = 0; i < decoded.width * decoded.height; i++) {
    if (decoded.data[i * 4] !== bgR || decoded.data[i * 4 + 1] !== bgG || decoded.data[i * 4 + 2] !== bgB) nonBg++;
  }
  assert.ok(nonBg > 1200, `expected rich rendered scene, got nonBg=${nonBg}`);
});

test('Math3D Q16.16 transforms, quat slerp, and Verlet SpringBone collider convergence', { skip: SKIP }, () => {
  const fx = getFixture();
  const r = fx.compileAndRun('math3d_test', ['math3d', 'mem', 'io'], `
program
fn iabs(x: Int) -> Int {
  if x < 0 { return 0 - x }
  return x
}
fn main() -> Int {
  // vec3 cross & normalize
  let vx = vec3_new(M3D_ONE, 0, 0)
  let vy = vec3_new(0, M3D_ONE, 0)
  let vz = vec3_cross(vx, vy)
  geis vec3_get(vz, 0) == 0 && vec3_get(vz, 1) == 0 && vec3_get(vz, 2) == M3D_ONE
  let v3 = vec3_new(3 * M3D_ONE, 4 * M3D_ONE, 0)
  geis iabs(vec3_len(v3) - 5 * M3D_ONE) <= 4
  let vn = vec3_normalize(v3)
  geis iabs(vec3_len(vn) - M3D_ONE) <= 8

  // mat4 translate * rotate_y(pi/2) * (1,0,0,1) -> (10, 2, -1, 1)
  let t = mat4_translate(10 * M3D_ONE, 2 * M3D_ONE, 0)
  let ry = mat4_rotate_y(102944)
  let sc = mat4_scale(M3D_ONE, M3D_ONE, M3D_ONE)
  let m0 = mat4_mul(t, ry)
  let m = mat4_mul(m0, sc)
  let p = vec4_new(M3D_ONE, 0, 0, M3D_ONE)
  let tp = mat4_transform_vec4(m, p)
  geis iabs(vec4_get(tp, 0) - 10 * M3D_ONE) <= 64
  geis iabs(vec4_get(tp, 1) - 2 * M3D_ONE) <= 64
  geis iabs(vec4_get(tp, 2) - (0 - M3D_ONE)) <= 64
  geis vec4_get(tp, 3) == M3D_ONE

  // quat mul & slerp
  let qa = quat_identity()
  let qb = quat_new(0, 46341, 0, 46341) // ~90 deg around Y
  let qbn = quat_normalize(qb)
  let qm = quat_slerp(qa, qbn, 32768)
  geis iabs(vec4_dot(qm, qm) - M3D_ONE) <= 128
  geis quat_get(qm, 1) > 20000 && quat_get(qm, 1) < 30000
  let qid = quat_mul(qa, qbn)
  geis iabs(quat_get(qid, 1) - quat_get(qbn, 1)) <= 4

  // Verlet SpringBone chain + sphere collider directly blocking node 1/2
  let chain = spring_chain_new(4, 0, 0, 0, M3D_ONE, 13107, 58982) // seg=1.0, stiff=0.2, drag=0.9
  spring_chain_add_collider(chain, 0, -98304, 0, 49152) // sphere at (0, -1.5, 0), r=0.75

  // Swing root sideways then settle under gravity for 60 steps
  let mut s = 0
  while s < 60 {
    let rx = if s < 15 { 65536 } else { 0 }
    spring_chain_step(chain, rx, 0, 0, -655360, 1092) // g=-10, dt=1/60
    s = s + 1
  }

  // Verify root pinned at (0,0,0), every segment ~1.0, and no node penetrates sphere collider
  let p0 = spring_chain_get_pos(chain, 0)
  geis vec3_get(p0, 0) == 0 && vec3_get(p0, 1) == 0 && vec3_get(p0, 2) == 0
  vec3_free(p0)

  let center = vec3_new(0, -98304, 0)
  let mut i = 1
  while i < 4 {
    let cur = spring_chain_get_pos(chain, i)
    let prv = spring_chain_get_pos(chain, i - 1)
    let seg = vec3_sub(cur, prv)
    let d_seg = vec3_len(seg)
    geis iabs(d_seg - M3D_ONE) <= 2048
    let rel_c = vec3_sub(cur, center)
    geis vec3_len(rel_c) >= 49152 - 512
    vec3_free(rel_c); vec3_free(seg); vec3_free(prv); vec3_free(cur)
    i = i + 1
  }
  vec3_free(center); spring_chain_free(chain)
  quat_free(qid); quat_free(qm); quat_free(qbn); quat_free(qb); quat_free(qa)
  vec4_free(tp); vec4_free(p); mat4_free(m); mat4_free(m0); mat4_free(sc); mat4_free(ry); mat4_free(t)
  vec3_free(vn); vec3_free(v3); vec3_free(vz); vec3_free(vy); vec3_free(vx)
  io_println("MATH3D_OK")
  return 0
}
`);
  assert.equal(r.status, 0, `stderr=${r.stderr.toString()}`);
  assert.equal(r.stdout.toString(), 'MATH3D_OK\n');
});

test('Audio DSP FFT peak bins (440Hz/1000Hz), RMS, lip-sync, and linear resampler', { skip: SKIP }, () => {
  const fx = getFixture();
  const SR = 16000;
  const N = 1024;
  const makeSine = (freq, amp) => {
    const b = Buffer.alloc(N * 4);
    for (let i = 0; i < N; i++) {
      b.writeInt32LE(Math.round(amp * Math.sin(2 * Math.PI * freq * i / SR)), i * 4);
    }
    return b;
  };
  const p440 = path.join(fx.workDir, 's440.i32');
  const p1000 = path.join(fx.workDir, 's1000.i32');
  fs.writeFileSync(p440, makeSine(440, 24000));
  fs.writeFileSync(p1000, makeSine(1000, 24000));

  const r = fx.compileAndRun('dsp_test', ['audio_dsp', 'mem', 'io'], `
program
fn argmax(arr: Int, count: Int) -> Int {
  let mut best_i = 0
  let mut best_v = -1
  let mut i = 1
  while i < count {
    let v = get32(arr, i)
    if v > best_v {
      best_v = v
      best_i = i
    }
    i = i + 1
  }
  return best_i
}
fn main() -> Int {
  let s440 = io_file_read("${p440}")
  let s1000 = io_file_read("${p1000}")
  let m440 = dsp_fft_mag(s440, ${N})
  let m1000 = dsp_fft_mag(s1000, ${N})
  geis m440 > 0 && m1000 > 0
  geis len(m440) == ${N * 2}

  // 440Hz at 16kHz/1024 -> bin 28 (437.5Hz); 1000Hz -> exact bin 64
  geis argmax(m440, ${N / 2}) == 28
  geis argmax(m1000, ${N / 2}) == 64

  // RMS checks: silence=0, 24000 sine ~ 33941, square(20000)=40000
  let sil = alloc(${N * 4})
  geis dsp_rms_q16(sil, ${N}) == 0
  let rms440 = dsp_rms_q16(s440, ${N})
  geis rms440 > 32000 && rms440 < 36000
  let sq = alloc(256 * 4)
  let mut i = 0
  while i < 256 {
    set32(sq, i, if (i & 1) == 0 { 20000 } else { -20000 })
    i = i + 1
  }
  geis dsp_rms_q16(sq, 256) == 40000

  // Lip-sync response: silence -> low/zero; 440Hz opens; 1000Hz has higher vowel form; silence decays
  let st = dsp_lipsync_step(0, sil, ${N}, ${SR})
  geis get32(st, 0) == 0
  dsp_lipsync_step(st, s440, ${N}, ${SR})
  let open_440 = get32(st, 0)
  let form_440 = get32(st, 1)
  geis open_440 > 20000
  dsp_lipsync_step(st, s1000, ${N}, ${SR})
  let form_1000 = get32(st, 1)
  geis form_1000 > form_440
  let open_peak = get32(st, 0)
  dsp_lipsync_step(st, sil, ${N}, ${SR})
  geis get32(st, 0) < open_peak

  // Linear resampler: 16k -> 8k halves length, 8k -> 16k doubles length & interpolates
  let down = dsp_resample_linear(s1000, ${N}, 16000, 8000)
  geis len(down) == ${N * 2}
  let ramp = alloc(4 * 4)
  set32(ramp, 0, 0); set32(ramp, 1, 1000); set32(ramp, 2, 2000); set32(ramp, 3, 3000)
  let up = dsp_resample_linear(ramp, 4, 8000, 16000)
  geis len(up) == 32
  geis get32(up, 0) == 0 && get32(up, 1) == 500 && get32(up, 2) == 1000 && get32(up, 3) == 1500

  free(up); free(ramp); free(down); free(st); free(sq); free(sil)
  free(m1000); free(m440); free(s1000); free(s440)
  io_println("DSP_OK")
  return 0
}
`);
  assert.equal(r.status, 0, `stderr=${r.stderr.toString()}`);
  assert.equal(r.stdout.toString(), 'DSP_OK\n');
});
