'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const STDLIB6_DIR = path.join(REPO_ROOT, 'stdlib', 'stage6');
const STAGE4_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage4');
const STAGE6_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage6');

const SKIP = process.platform !== 'linux' || process.arch !== 'x64';
const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };

const SHARED_RC6 = '/tmp/rc6_shared/rc6_3';
const SHARED_RT6_OBJ = '/tmp/rc6_shared/runtime-stage6-vheap.o';

const MODULES = ['hlc', 'crdt', 'merkle'];

function runRc6(compiler, args) {
  return spawnSync(compiler, args, { env: CLEAN_ENV, maxBuffer: 64 << 20, timeout: 60000 });
}

function mustRunRc6(compiler, args) {
  const res = runRc6(compiler, args);
  assert.equal(
    res.status,
    0,
    `${path.basename(compiler)} ${args.join(' ')} failed (${res.status}): ${res.stderr ? res.stderr.toString('utf8') : ''}`
  );
  return res;
}

function acquireCompiler(tmp) {
  if (fs.existsSync(SHARED_RC6) && fs.existsSync(SHARED_RT6_OBJ)) {
    return { rc6: SHARED_RC6, rt6Obj: SHARED_RT6_OBJ };
  }
  const { bootstrapStage4Compilers } = require(path.join(REPO_ROOT, 'tools', 'ci', 'stage4-cross-verify.js'));
  const rt4Src = path.join(STAGE4_DIR, 'runtime-stage4.c');
  const rc4OptSrc = path.join(STAGE4_DIR, 'runellec4-opt.runelle');
  const rt6Src = path.join(STAGE6_DIR, 'runtime-stage6-vheap.c');
  const rc6SsaSrc = path.join(STAGE6_DIR, 'runellec6-ssa.runelle');
  const rc6SelfSrc = path.join(STAGE6_DIR, 'runellec6-selfhost.runelle');

  const rt4Obj = path.join(tmp, 'runtime-stage4.o');
  const rt6Obj = path.join(tmp, 'runtime-stage6-vheap.o');
  execFileSync('gcc', ['-std=c11', '-O2', '-c', rt4Src, '-o', rt4Obj], { env: CLEAN_ENV, timeout: 30000 });
  execFileSync('gcc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic', '-c', rt6Src, '-o', rt6Obj], {
    env: CLEAN_ENV,
    timeout: 30000,
  });

  const boot = bootstrapStage4Compilers(path.join(tmp, 'boot'), ['linux-x64']);
  const rc4 = boot['linux-x64'];
  const c4 = (comp, srcBuf, outObj) => {
    const r = spawnSync(comp, [], { input: srcBuf, env: CLEAN_ENV, maxBuffer: 64 << 20, timeout: 60000 });
    assert.equal(r.status, 0, `${path.basename(comp)} failed: ${r.stderr.toString('utf8')}`);
    fs.writeFileSync(outObj, r.stdout);
  };
  const rc4OptBuf = fs.readFileSync(rc4OptSrc);
  for (let i = 1; i <= 3; i++) {
    const prev = i === 1 ? rc4 : path.join(tmp, `rc4opt_${i - 1}`);
    const obj = path.join(tmp, `rc4opt_${i}.o`);
    c4(prev, rc4OptBuf, obj);
    execFileSync('gcc', ['-no-pie', obj, rt4Obj, '-o', path.join(tmp, `rc4opt_${i}`)], { env: CLEAN_ENV, timeout: 30000 });
  }
  c4(path.join(tmp, 'rc4opt_3'), fs.readFileSync(rc6SsaSrc), path.join(tmp, 's0.o'));
  const s0 = path.join(tmp, 's0');
  execFileSync('gcc', ['-no-pie', path.join(tmp, 's0.o'), rt4Obj, '-o', s0], { env: CLEAN_ENV, timeout: 30000 });
  for (let i = 1; i <= 3; i++) {
    const prev = i === 1 ? s0 : path.join(tmp, `rc6_${i - 1}`);
    const o = path.join(tmp, `rc6_${i}.o`);
    mustRunRc6(prev, [rc6SelfSrc, '-o', o]);
    execFileSync('gcc', ['-no-pie', o, rt6Obj, '-o', path.join(tmp, `rc6_${i}`)], { env: CLEAN_ENV, timeout: 30000 });
  }
  return { rc6: path.join(tmp, 'rc6_3'), rt6Obj };
}

function extractArm64Text(target, buf) {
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
  throw new Error(`Unsupported target: ${target}`);
}

function assertCleanElfExe(exePath) {
  const ph = execFileSync('readelf', ['-lW', exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  assert.match(ph, /GNU_STACK.* RW /, `${exePath} missing GNU_STACK RW`);
  const dyn = execFileSync('readelf', ['-d', exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  const needed = dyn.split('\n').filter((l) => l.includes('(NEEDED)'));
  assert.equal(needed.length, 1, `expected libc.so.6 only in ${exePath}, got: ${needed.join(', ')}`);
  assert.match(needed[0], /\[libc\.so\.6\]/);
}

function buildAndRun(rc6, rt6Obj, tmp, name, src, rmis, objs) {
  const srcPath = path.join(tmp, `${name}.runelle`);
  const objPath = path.join(tmp, `${name}.o`);
  const binPath = path.join(tmp, name);
  fs.writeFileSync(srcPath, src);
  const rcArgs = [srcPath];
  for (const r of rmis) rcArgs.push('--import-rmi', r);
  rcArgs.push('-o', objPath);
  mustRunRc6(rc6, rcArgs);
  execFileSync('gcc', ['-no-pie', objPath, ...objs, rt6Obj, '-Wl,-z,noexecstack', '-o', binPath], {
    env: CLEAN_ENV,
    timeout: 30000,
  });
  assertCleanElfExe(binPath);
  return spawnSync(binPath, [], { encoding: 'utf8', env: CLEAN_ENV, timeout: 30000 });
}

// Reference RFC 6962 Merkle Tree Hash in Node.js for exact cryptographic cross-verification.
function rfc6962Mth(leaves) {
  if (leaves.length === 0) {
    return crypto.createHash('sha256').update(Buffer.alloc(0)).digest();
  }
  if (leaves.length === 1) {
    return crypto.createHash('sha256').update(Buffer.concat([Buffer.from([0x00]), leaves[0]])).digest();
  }
  let k = 1;
  while (k * 2 < leaves.length) k *= 2;
  const left = rfc6962Mth(leaves.slice(0, k));
  const right = rfc6962Mth(leaves.slice(k));
  return crypto.createHash('sha256').update(Buffer.concat([Buffer.from([0x01]), left, right])).digest();
}

function makeRefLeaf(i) {
  // Deterministic 16-byte leaf matching Runelle helper make_leaf_bytes(i)
  const b = Buffer.alloc(16);
  for (let j = 0; j < 16; j++) {
    b[j] = ((i * 37 + j * 13 + 7) & 0xff);
  }
  return b;
}

test('Runelle Stage-6d Distributed stdlib (hlc, crdt, merkle): 4-target compile, ACI laws, RFC 6962 proofs & zero leaks', { skip: SKIP, timeout: 240000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s6-dist-'));
  try {
    const { rc6, rt6Obj } = acquireCompiler(tmp);
    const objsByMod = {};
    const rmisByMod = {};

    await t.test('1. Hygiene, 4-target compile (x64-elf, win64-coff, arm64-elf, arm64-macho), .rmi & bit-identical ARM64 .text', () => {
      const forbiddenWord = ['b', 'l', 'o', 'o', 'd'].join('');
      const forbiddenPath = '/' + 'home' + '/';
      const stage4Prefix = 'r4' + '_';
      const forbiddenRe = new RegExp(`(${forbiddenWord}|${forbiddenPath}|\\b${stage4Prefix})`, 'i');
      const stage4SymRe = new RegExp(`\\b${stage4Prefix}`);

      for (const m of MODULES) {
        const srcPath = path.join(STDLIB6_DIR, `${m}.runelle`);
        const text = fs.readFileSync(srcPath, 'utf8');
        assert.equal(forbiddenRe.test(text), false, `${m}.runelle contains forbidden pattern`);

        const objX64 = path.join(tmp, `${m}.o`);
        const rmiPath = path.join(tmp, `${m}.rmi`);
        const objWin = path.join(tmp, `${m}.win64.obj`);
        const objA64Elf = path.join(tmp, `${m}.arm64.o`);
        const objA64Macho = path.join(tmp, `${m}.macho.o`);

        mustRunRc6(rc6, [srcPath, '--lib', '--emit-rmi', rmiPath, '-o', objX64]);
        mustRunRc6(rc6, [srcPath, '--lib', '--target', 'win64-coff', '-o', objWin]);
        mustRunRc6(rc6, [srcPath, '--lib', '--target', 'arm64-elf', '-o', objA64Elf]);
        mustRunRc6(rc6, [srcPath, '--lib', '--target', 'arm64-macho', '-o', objA64Macho]);

        const rmi = fs.readFileSync(rmiPath, 'utf8');
        assert.match(rmi, /^RMI1$/m);
        assert.match(rmi, /^HASH [0-9a-f]{16}$/m);
        assert.match(rmi, new RegExp(`^MODULE s6_${m}$`, 'm'));

        const nmOut = execFileSync('nm', [objX64], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
        assert.doesNotMatch(nmOut, stage4SymRe, `${m}.o must not reference Stage-4 runtime symbols`);

        const coff = fs.readFileSync(objWin);
        assert.equal(coff.readUInt16LE(0), 0x8664, `${m}.win64.obj must be AMD64 COFF`);

        const eBuf = fs.readFileSync(objA64Elf);
        const mBuf = fs.readFileSync(objA64Macho);
        assert.equal(eBuf.readUInt16LE(18), 183, `${m}.arm64.o must be EM_AARCH64`);
        assert.equal(mBuf.readUInt32LE(0), 0xfeedfacf, `${m}.macho.o must be MH_MAGIC_64`);
        const eText = extractArm64Text('arm64-elf', eBuf);
        const mText = extractArm64Text('arm64-macho', mBuf);
        assert.ok(eText.equals(mText), `${m}: arm64-elf and arm64-macho .text must be bit-identical`);

        objsByMod[m] = objX64;
        rmisByMod[m] = rmiPath;
        t.diagnostic(`${m}: x64=${fs.statSync(objX64).size}B, win64=${coff.length}B, arm64 .text=${eText.length}B IDENTICAL`);
      }

      const selfText = fs.readFileSync(__filename, 'utf8');
      assert.equal(forbiddenRe.test(selfText), false, 'test file itself must stay hygienic');
    });

    await t.test('2. s6_hlc: monotonicity, causal recv under clock skew, pack_u64 order preservation, HlcClock service, drift bounds & 0 leaks', () => {
      const src = `program

extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_get8(h: Handle, idx: u64) -> i64
extern fn r6_root_set(h: Handle) -> i64
extern fn r6_sget(idx: u64) -> i64
extern fn r6_sput(idx: u64, v: i64) -> i64
extern fn r6_print_str(s: str) -> i64
extern fn r6_vheap_live_handles() -> u64

fn clk_a() -> u64 { return 1700000001000u64 }
fn clk_b() -> u64 { return 1700000009000u64 }
fn clk_dyn() -> u64 {
  let cur: u64 = u64(r6_sget(0u64))
  r6_sput(0u64, i64(cur + 5u64))
  return cur
}

fn checked_chain(local: Hlc, rem: Hlc, phys: u64, max_drift: u64) -> HlcRes {
  let packed: u64 = hlc_recv_checked(local, rem, phys, max_drift)?
  return HlcRes::Ok(packed)
}

fn bytes_lex_cmp(a: Handle, b: Handle) -> i64 {
  let mut i: u64 = 0u64
  while i < 24u64 {
    let ba: i64 = r6_get8(a, i)
    let bb: i64 = r6_get8(b, i)
    if ba < bb { return -1i64 }
    if ba > bb { return 1i64 }
    i = i + 1u64
  }
  return 0i64
}

fn main() -> i64 {
  let root: Handle = r6_alloc(16u64)
  r6_root_set(root)
  r6_sput(0u64, 1700000000000i64)

  // 1. Tick monotonicity under forward, equal, and backward wall-clock jumps
  let c0: Hlc = hlc_zero(1u64)
  let c1: Hlc = hlc_tick(c0, 1700000000100u64)
  geis c1.physical == 1700000000100u64 && c1.logical == 0u64 && c1.node_id == 1u64
  let c2: Hlc = hlc_tick(c1, 1700000000100u64)
  geis c2.physical == 1700000000100u64 && c2.logical == 1u64
  let c3: Hlc = hlc_tick(c2, 1699999999000u64) // backward clock skew!
  geis c3.physical == 1700000000100u64 && c3.logical == 2u64
  geis hlc_compare(c1, c2) < 0i64 && hlc_compare(c2, c3) < 0i64

  // 2. All 4 Kulkarni recv branches
  // Branch A: local.phys == remote.phys == max
  let ra: Hlc = hlc_new(1700000000100u64, 5u64, 2u64)
  let m1: Hlc = hlc_recv(c3, ra, 1700000000050u64)
  geis m1.physical == 1700000000100u64 && m1.logical == 6u64 && m1.node_id == 1u64
  geis hlc_compare(m1, c3) > 0i64 && hlc_compare(m1, ra) > 0i64

  // Branch B: local.phys strictly ahead of remote & phys_ms
  let rb: Hlc = hlc_new(1700000000000u64, 99u64, 3u64)
  let m2: Hlc = hlc_recv(m1, rb, 1700000000090u64)
  geis m2.physical == 1700000000100u64 && m2.logical == 7u64
  geis hlc_compare(m2, m1) > 0i64 && hlc_compare(m2, rb) > 0i64

  // Branch C: remote.phys strictly ahead of local & phys_ms
  let rc: Hlc = hlc_new(1700000000500u64, 3u64, 4u64)
  let m3: Hlc = hlc_recv(m2, rc, 1700000000120u64)
  geis m3.physical == 1700000000500u64 && m3.logical == 4u64
  geis hlc_compare(m3, m2) > 0i64 && hlc_compare(m3, rc) > 0i64

  // Branch D: phys_ms strictly ahead of both local & remote
  let m4: Hlc = hlc_recv(m3, rc, 1700000000900u64)
  geis m4.physical == 1700000000900u64 && m4.logical == 0u64
  geis hlc_compare(m4, m3) > 0i64 && hlc_compare(m4, rc) > 0i64

  // 3. Lexical HlcClock service (nested provide + restore)
  provide HlcClock { now_ms: clk_a } {
    let s1: Hlc = hlc_tick_clock(hlc_zero(7u64))
    geis s1.physical == 1700000001000u64 && s1.logical == 0u64
    provide HlcClock { now_ms: clk_b } {
      let s2: Hlc = hlc_recv_clock(s1, hlc_new(1700000005000u64, 2u64, 8u64))
      geis s2.physical == 1700000009000u64 && s2.logical == 0u64
    }
    let s3: Hlc = hlc_tick_clock(s1)
    geis s3.physical == 1700000001000u64 && s3.logical == 1u64
  }

  // 4. Pack/unpack u64 (48+16 and 44+12+8) + 24-byte big-endian order preservation
  let mut prev: Hlc = hlc_zero(0u64)
  let mut prev_p48: u64 = 0u64
  let mut prev_p44: u64 = 0u64
  let mut prev_bytes: Handle = hlc_encode_bytes(prev)
  provide HlcClock { now_ms: clk_dyn } {
    let mut step: u64 = 0u64
    while step < 120u64 {
      let cur: Hlc = if (step % 3u64) == 0u64 {
        hlc_tick_clock(prev)
      } else {
        hlc_tick(prev, prev.physical)
      }
      let p48: u64 = hlc_pack_u64(cur)
      let u48: Hlc = hlc_unpack_u64(p48, cur.node_id)
      geis hlc_eq(cur, u48)
      geis p48 > prev_p48

      let p44: u64 = hlc_pack_with_node_u64(cur)
      let u44: Hlc = hlc_unpack_with_node_u64(p44)
      geis hlc_eq(cur, u44)
      geis p44 > prev_p44

      let cb: Handle = hlc_encode_bytes(cur)
      let dec: Hlc = hlc_decode_bytes(cb)
      geis hlc_eq(cur, dec)
      geis bytes_lex_cmp(prev_bytes, cb) < 0i64

      r6_free(prev_bytes)
      prev_bytes = cb
      prev = cur
      prev_p48 = p48
      prev_p44 = p44
      step = step + 1u64
    }
  }
  r6_free(prev_bytes)

  // Node tie-breaking in pack_with_node_u64 & hlc_max
  let tn1: Hlc = hlc_new(1700000000000u64, 42u64, 3u64)
  let tn2: Hlc = hlc_new(1700000000000u64, 42u64, 9u64)
  geis hlc_compare(tn1, tn2) < 0i64
  geis hlc_pack_with_node_u64(tn1) < hlc_pack_with_node_u64(tn2)
  geis hlc_eq(hlc_max(tn1, tn2), tn2)

  // 5. Bounded drift + logical overflow checked receive & '?' propagation
  let ok_res: HlcRes = checked_chain(tn1, hlc_new(1700000000050u64, 1u64, 2u64), 1700000000000u64, 500u64)
  let ok_p: u64 = match ok_res { HlcRes::Ok(v) => v, HlcRes::ErrDrift(_) => 0u64, HlcRes::ErrOverflow(_) => 0u64 }
  geis ok_p == hlc_pack_u64(hlc_new(1700000000050u64, 2u64, 3u64))

  let drift_res: HlcRes = checked_chain(tn1, hlc_new(1700000010000u64, 0u64, 2u64), 1700000000000u64, 500u64)
  let drift_v: u64 = match drift_res { HlcRes::ErrDrift(d) => d, _ => 0u64 }
  geis drift_v == 10000u64

  let ovf_res: HlcRes = checked_chain(hlc_new(1000u64, 65535u64, 1u64), hlc_new(1000u64, 65535u64, 2u64), 1000u64, 500u64)
  let ovf_v: u64 = match ovf_res { HlcRes::ErrOverflow(c) => c, _ => 0u64 }
  geis ovf_v == 65536u64

  r6_free(root)
  geis r6_vheap_live_handles() == 0u64
  let msg: str = "HLC_OK"
  r6_print_str(msg)
  r6_free(msg)
  geis r6_vheap_live_handles() == 0u64
  return 0i64
}
`;
      const run = buildAndRun(rc6, rt6Obj, tmp, 'test_hlc', src, [rmisByMod.hlc], [objsByMod.hlc]);
      assert.equal(run.status, 0, `test_hlc failed: stdout=${run.stdout} stderr=${run.stderr}`);
      assert.equal(run.stdout.trim(), 'HLC_OK');
    });

    await t.test('3. s6_crdt: G-Counter, PN-Counter, LWW-Register, Add-Wins OR-Set + randomized ACI semilattice proofs + 0 leaks', () => {
      const src = `program

extern fn r6_free(h: Handle) -> i64
extern fn r6_len(h: Handle) -> u64
extern fn r6_get64(h: Handle, idx: u64) -> i64
extern fn r6_print_str(s: str) -> i64
extern fn r6_vheap_live_handles() -> u64

fn sm64(x_in: u64) -> u64 {
  let mut z: u64 = x_in + 0x9E3779B97F4A7C15u64
  z = (z ^ (z >> 30u64)) * 0xBF58476D1CE4E5B9u64
  z = (z ^ (z >> 27u64)) * 0x94D049BB133111EBu64
  return z ^ (z >> 31u64)
}

fn rand_gcounter(seed_in: u64, n: u64) -> Handle {
  let gc: Handle = gcounter_new(n)
  let mut s: u64 = seed_in
  let mut i: u64 = 0u64
  while i < n {
    s = sm64(s)
    gcounter_inc(gc, i, s % 500u64)
    i = i + 1u64
  }
  return gc
}

fn rand_pncounter(seed_in: u64, n: u64) -> Handle {
  let pn: Handle = pncounter_new(n)
  let mut s: u64 = seed_in
  let mut i: u64 = 0u64
  while i < n {
    s = sm64(s)
    pncounter_inc(pn, i, s % 300u64)
    s = sm64(s)
    pncounter_dec(pn, i, s % 400u64)
    i = i + 1u64
  }
  return pn
}

fn rand_orset(seed_in: u64, replica: u64) -> Handle {
  let os: Handle = orset_new()
  let mut s: u64 = seed_in
  let mut i: u64 = 0u64
  while i < 18u64 {
    s = sm64(s)
    let elem: i64 = i64(s % 12u64) - 4i64
    let op: u64 = (s >> 8u64) % 3u64
    if op == 0u64 || op == 1u64 {
      let tag_n: u64 = (s >> 16u64) % 3u64
      let tag_s: u64 = ((s >> 24u64) % 6u64) + 1u64
      orset_add_tagged(os, elem, tag_n, tag_s)
    } else {
      orset_remove(os, elem)
    }
    i = i + 1u64
  }
  orset_add(os, i64(replica) + 100i64, replica)
  return os
}

fn test_gcounter_and_pncounter() -> i64 {
  // Basic G-Counter partition & convergence
  let g0: Handle = gcounter_new(3u64)
  let g1: Handle = gcounter_new(3u64)
  let g2: Handle = gcounter_new(3u64)
  gcounter_inc(g0, 0u64, 10u64)
  gcounter_inc(g1, 1u64, 25u64)
  gcounter_inc(g2, 2u64, 7u64)
  gcounter_inc(g0, 0u64, 5u64)
  geis gcounter_value(g0) == 15u64 && gcounter_slot(g0, 0u64) == 15u64

  gcounter_merge(g0, g1)
  gcounter_merge(g0, g2)
  geis gcounter_value(g0) == 47u64
  geis gcounter_leq(g1, g0) && gcounter_leq(g2, g0) && !gcounter_leq(g0, g1)
  gcounter_free(g0)
  gcounter_free(g1)
  gcounter_free(g2)

  // Randomized 40-triple G-Counter ACI laws
  let mut k: u64 = 0u64
  while k < 40u64 {
    let a: Handle = rand_gcounter(1000u64 + k * 3u64, 5u64)
    let b: Handle = rand_gcounter(2000u64 + k * 3u64, 5u64)
    let c: Handle = rand_gcounter(3000u64 + k * 3u64, 5u64)

    // Idempotency: a U a == a
    let aa: Handle = gcounter_join(a, a)
    geis gcounter_eq(aa, a)

    // Commutativity: a U b == b U a
    let ab: Handle = gcounter_join(a, b)
    let ba: Handle = gcounter_join(b, a)
    geis gcounter_eq(ab, ba)

    // Associativity: (a U b) U c == a U (b U c)
    let ab_c: Handle = gcounter_join(ab, c)
    let bc: Handle = gcounter_join(b, c)
    let a_bc: Handle = gcounter_join(a, bc)
    geis gcounter_eq(ab_c, a_bc)

    // Partial order monotonicity
    geis gcounter_leq(a, ab_c) && gcounter_leq(b, ab_c) && gcounter_leq(c, ab_c)

    gcounter_free(a)
    gcounter_free(b)
    gcounter_free(c)
    gcounter_free(aa)
    gcounter_free(ab)
    gcounter_free(ba)
    gcounter_free(ab_c)
    gcounter_free(bc)
    gcounter_free(a_bc)
    k = k + 1u64
  }

  // PN-Counter negative crossing + convergence
  let p0: Handle = pncounter_new(3u64)
  let p1: Handle = pncounter_new(3u64)
  pncounter_inc(p0, 0u64, 10u64)
  pncounter_dec(p0, 0u64, 35u64)
  geis pncounter_value(p0) == -25i64
  pncounter_inc(p1, 1u64, 40u64)
  pncounter_dec(p1, 1u64, 5u64)
  geis pncounter_value(p1) == 35i64
  pncounter_merge(p0, p1)
  pncounter_merge(p1, p0)
  geis pncounter_eq(p0, p1) && pncounter_value(p0) == 10i64
  pncounter_free(p0)
  pncounter_free(p1)

  // Randomized 40-triple PN-Counter ACI laws
  k = 0u64
  while k < 40u64 {
    let a: Handle = rand_pncounter(4000u64 + k * 7u64, 5u64)
    let b: Handle = rand_pncounter(5000u64 + k * 7u64, 5u64)
    let c: Handle = rand_pncounter(6000u64 + k * 7u64, 5u64)

    let aa: Handle = pncounter_join(a, a)
    geis pncounter_eq(aa, a)
    let ab: Handle = pncounter_join(a, b)
    let ba: Handle = pncounter_join(b, a)
    geis pncounter_eq(ab, ba)
    let ab_c: Handle = pncounter_join(ab, c)
    let bc: Handle = pncounter_join(b, c)
    let a_bc: Handle = pncounter_join(a, bc)
    geis pncounter_eq(ab_c, a_bc)

    pncounter_free(a)
    pncounter_free(b)
    pncounter_free(c)
    pncounter_free(aa)
    pncounter_free(ab)
    pncounter_free(ba)
    pncounter_free(ab_c)
    pncounter_free(bc)
    pncounter_free(a_bc)
    k = k + 1u64
  }
  return 0i64
}

fn test_lww_register() -> i64 {
  let r0: LwwReg = lww_new(100i64, 1700000000100u64, 0u64, 1u64)
  // Stale write ignored
  let r1: LwwReg = lww_set(r0, 999i64, 1700000000050u64, 9u64, 9u64)
  geis lww_value(r1) == 100i64
  // Same phys/logical -> higher node_id wins
  let r2: LwwReg = lww_set(r1, 200i64, 1700000000100u64, 0u64, 5u64)
  geis lww_value(r2) == 200i64
  // Degenerate identical timestamp+node -> deterministic higher value wins (strict commutativity!)
  let d1: LwwReg = lww_new(-10i64, 5000u64, 2u64, 3u64)
  let d2: LwwReg = lww_new(42i64, 5000u64, 2u64, 3u64)
  geis lww_eq(lww_merge(d1, d2), lww_merge(d2, d1))
  geis lww_value(lww_merge(d1, d2)) == 42i64

  // Randomized 100-triple LWW-Register ACI proof
  let mut s: u64 = 0xCAFEBABEu64
  let mut k: u64 = 0u64
  while k < 100u64 {
    s = sm64(s)
    let a: LwwReg = lww_new(i64(s % 200u64) - 100i64, (s >> 8u64) % 5u64, (s >> 16u64) % 3u64, (s >> 24u64) % 3u64)
    s = sm64(s)
    let b: LwwReg = lww_new(i64(s % 200u64) - 100i64, (s >> 8u64) % 5u64, (s >> 16u64) % 3u64, (s >> 24u64) % 3u64)
    s = sm64(s)
    let c: LwwReg = lww_new(i64(s % 200u64) - 100i64, (s >> 8u64) % 5u64, (s >> 16u64) % 3u64, (s >> 24u64) % 3u64)

    geis lww_eq(lww_merge(a, a), a)
    geis lww_eq(lww_merge(a, b), lww_merge(b, a))
    geis lww_eq(lww_merge(lww_merge(a, b), c), lww_merge(a, lww_merge(b, c)))
    k = k + 1u64
  }
  return 0i64
}

fn test_orset() -> i64 {
  // 1. Add-Wins concurrency scenario + Re-add after remove
  let ra: Handle = orset_new()
  orset_add(ra, 100i64, 1u64)
  orset_add(ra, -42i64, 1u64)
  geis orset_len(ra) == 2u64 && orset_contains(ra, 100i64) && orset_contains(ra, -42i64)

  // Replicate ra -> rb
  let rb: Handle = orset_clone(ra)

  // Network partition:
  //   ra removes 100 (tombstones tag (1,1))
  //   rb concurrently adds 100 (creates fresh unseen tag (2,2)) and adds 500
  let rem_cnt: u64 = orset_remove(ra, 100i64)
  geis rem_cnt == 1u64 && !orset_contains(ra, 100i64)
  orset_add(rb, 100i64, 2u64)
  orset_add(rb, 500i64, 2u64)

  // Bidirectional merge -> Add-Wins: 100 MUST survive on both replicas!
  let m_ab: Handle = orset_join(ra, rb)
  let m_ba: Handle = orset_join(rb, ra)
  geis orset_eq(m_ab, m_ba)
  geis orset_contains(m_ab, 100i64) && orset_contains(m_ab, -42i64) && orset_contains(m_ab, 500i64)
  geis orset_len(m_ab) == 3u64

  // Verify sorted orset_elements == [-42, 100, 500]
  let elems: Handle = orset_elements(m_ab)
  geis r6_len(elems) == 24u64
  geis r6_get64(elems, 0u64) == -42i64
  geis r6_get64(elems, 1u64) == 100i64
  geis r6_get64(elems, 2u64) == 500i64
  r6_free(elems)

  // Causal remove after observing both tags removes 100 cleanly, then re-add resurrects it
  orset_remove(m_ab, 100i64)
  geis !orset_contains(m_ab, 100i64) && orset_len(m_ab) == 2u64
  orset_add(m_ab, 100i64, 1u64)
  geis orset_contains(m_ab, 100i64) && orset_len(m_ab) == 3u64

  orset_free(ra)
  orset_free(rb)
  orset_free(m_ab)
  orset_free(m_ba)

  // 2. Randomized 30-triple OR-Set ACI semilattice proof
  let mut k: u64 = 0u64
  while k < 30u64 {
    let a: Handle = rand_orset(7000u64 + k * 11u64, 0u64)
    let b: Handle = rand_orset(8000u64 + k * 11u64, 1u64)
    let c: Handle = rand_orset(9000u64 + k * 11u64, 2u64)

    let aa: Handle = orset_join(a, a)
    geis orset_eq(aa, a) && orset_live_eq(aa, a)

    let ab: Handle = orset_join(a, b)
    let ba: Handle = orset_join(b, a)
    geis orset_eq(ab, ba) && orset_live_eq(ab, ba)

    let ab_c: Handle = orset_join(ab, c)
    let bc: Handle = orset_join(b, c)
    let a_bc: Handle = orset_join(a, bc)
    geis orset_eq(ab_c, a_bc) && orset_live_eq(ab_c, a_bc)

    orset_free(a)
    orset_free(b)
    orset_free(c)
    orset_free(aa)
    orset_free(ab)
    orset_free(ba)
    orset_free(ab_c)
    orset_free(bc)
    orset_free(a_bc)
    k = k + 1u64
  }
  return 0i64
}

fn main() -> i64 {
  test_gcounter_and_pncounter()
  test_lww_register()
  test_orset()
  geis r6_vheap_live_handles() == 0u64
  let msg: str = "CRDT_ACI_OK"
  r6_print_str(msg)
  r6_free(msg)
  geis r6_vheap_live_handles() == 0u64
  return 0i64
}
`;
      const run = buildAndRun(rc6, rt6Obj, tmp, 'test_crdt', src, [rmisByMod.crdt], [objsByMod.crdt]);
      assert.equal(run.status, 0, `test_crdt failed: stdout=${run.stdout} stderr=${run.stderr}`);
      assert.equal(run.stdout.trim(), 'CRDT_ACI_OK');
    });

    await t.test('4. s6_merkle: FIPS 180-4 SHA-256, RFC 6962 roots across N=0..37, O(log N) proofs, anti-malleability & 0 leaks', () => {
      const sizes = [0, 1, 2, 3, 4, 5, 6, 7, 8, 11, 13, 16, 37];
      const expectedRoots = {};
      for (const n of sizes) {
        const leaves = [];
        for (let i = 0; i < n; i++) leaves.push(makeRefLeaf(i));
        expectedRoots[n] = rfc6962Mth(leaves).toString('hex');
      }

      const src = `program

extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_get8(h: Handle, idx: u64) -> i64
extern fn r6_set8(h: Handle, idx: u64, v: i64) -> i64
extern fn r6_set64(h: Handle, idx: u64, v: i64) -> i64
extern fn r6_str_eq(a: str, b: str) -> i64
extern fn r6_print_str(s: str) -> i64
extern fn r6_vheap_live_handles() -> u64

fn make_leaf_bytes(idx: u64) -> Handle {
  let b: Handle = r6_alloc(16u64)
  let mut j: u64 = 0u64
  while j < 16u64 {
    let v: u64 = (idx * 37u64 + j * 13u64 + 7u64) & 0xFFu64
    r6_set8(b, j, i64(v))
    j = j + 1u64
  }
  return b
}

fn ceil_log2(n: u64) -> u64 {
  if n <= 1u64 { return 0u64 }
  let mut p: u64 = 1u64
  let mut bits: u64 = 0u64
  while p < n {
    p = p << 1u64
    bits = bits + 1u64
  }
  return bits
}

fn verify_tree_size(n: u64, expected_hex: str) -> i64 {
  let t: Handle = merkle_new()
  let mut i: u64 = 0u64
  while i < n {
    let leaf: Handle = make_leaf_bytes(i)
    let pos: u64 = merkle_push_leaf(t, leaf)
    geis pos == i
    r6_free(leaf)
    i = i + 1u64
  }
  geis merkle_len(t) == n

  let root: Handle = merkle_root(t)
  let rhex: Handle = merkle_hash_to_hex(root)
  geis r6_str_eq(rhex, expected_hex) == 1i64
  r6_free(rhex)
  r6_free(expected_hex)

  let max_steps: u64 = ceil_log2(n)
  i = 0u64
  while i < n {
    let leaf: Handle = make_leaf_bytes(i)
    let proof: Handle = merkle_proof(t, i)
    let steps: u64 = merkle_proof_steps(proof)
    geis steps <= max_steps
    geis merkle_verify(leaf, proof, root)
    geis merkle_verify_index(leaf, i, n, proof, root)

    // Tamper leaf byte -> MUST reject
    r6_set8(leaf, 0u64, r6_get8(leaf, 0u64) ^ 1i64)
    geis !merkle_verify(leaf, proof, root)
    r6_set8(leaf, 0u64, r6_get8(leaf, 0u64) ^ 1i64)

    // Wrong index -> MUST reject positional check when n > 1
    if n > 1u64 {
      let wrong_i: u64 = (i + 1u64) % n
      geis !merkle_verify_index(leaf, wrong_i, n, proof, root)
    }

    // Tamper proof sibling byte (when steps > 0) -> MUST reject
    if steps > 0u64 {
      r6_set8(proof, 9u64, r6_get8(proof, 9u64) ^ 0x80i64)
      geis !merkle_verify(leaf, proof, root)
      r6_set8(proof, 9u64, r6_get8(proof, 9u64) ^ 0x80i64)
    }

    merkle_proof_free(proof)
    r6_free(leaf)
    i = i + 1u64
  }

  // Tamper root -> MUST reject
  if n > 0u64 {
    let leaf0: Handle = make_leaf_bytes(0u64)
    let prf0: Handle = merkle_proof(t, 0u64)
    r6_set8(root, 31u64, r6_get8(root, 31u64) ^ 1i64)
    geis !merkle_verify(leaf0, prf0, root)
    merkle_proof_free(prf0)
    r6_free(leaf0)
  }

  r6_free(root)
  merkle_free(t)
  return 0i64
}

fn main() -> i64 {
  // 1. Standard FIPS 180-4 SHA-256 reference vectors
  let s_empty: str = ""
  let d_empty: Handle = merkle_sha256(s_empty)
  let h_empty: Handle = merkle_hash_to_hex(d_empty)
  let exp_empty: str = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
  geis r6_str_eq(h_empty, exp_empty) == 1i64
  r6_free(s_empty)
  r6_free(d_empty)
  r6_free(h_empty)
  r6_free(exp_empty)

  let s_abc: str = "abc"
  let d_abc: Handle = merkle_sha256(s_abc)
  let h_abc: Handle = merkle_hash_to_hex(d_abc)
  let exp_abc: str = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
  geis r6_str_eq(h_abc, exp_abc) == 1i64
  r6_free(s_abc)
  r6_free(d_abc)
  r6_free(h_abc)
  r6_free(exp_abc)

  // 2. Exact RFC 6962 roots & exhaustive O(log N) proofs across 13 tree sizes (N=0..37)
${sizes.map((n) => `  verify_tree_size(${n}u64, "${expectedRoots[n]}")`).join('\n')}

  // 3. Second-preimage resistance (0x00 leaf vs 0x01 internal node domain separation)
  let la: Handle = make_leaf_bytes(10u64)
  let lb: Handle = make_leaf_bytes(20u64)
  let t2: Handle = merkle_new()
  merkle_push_leaf(t2, la)
  merkle_push_leaf(t2, lb)
  let r2: Handle = merkle_root(t2)
  let ha: Handle = merkle_leaf_hash(t2, 0u64)
  let hb: Handle = merkle_leaf_hash(t2, 1u64)
  let direct_node: Handle = merkle_hash_node(ha, hb)
  geis merkle_hash_eq(r2, direct_node)

  // Try forging 64-byte leaf = ha || hb inside a 1-leaf tree
  let forged_leaf: Handle = r6_alloc(64u64)
  let mut k: u64 = 0u64
  while k < 32u64 {
    r6_set8(forged_leaf, k, r6_get8(ha, k))
    r6_set8(forged_leaf, 32u64 + k, r6_get8(hb, k))
    k = k + 1u64
  }
  let t_forge: Handle = merkle_new()
  merkle_push_leaf(t_forge, forged_leaf)
  let r_forge: Handle = merkle_root(t_forge)
  geis !merkle_hash_eq(r2, r_forge)
  r6_free(forged_leaf)
  r6_free(r_forge)
  merkle_free(t_forge)
  r6_free(direct_node)
  r6_free(ha)
  r6_free(hb)
  r6_free(r2)
  merkle_free(t2)

  // 4. Duplicate-tail resistance: root([A, B, C]) != root([A, B, C, C])
  let lc: Handle = make_leaf_bytes(30u64)
  let t3: Handle = merkle_new()
  merkle_push_leaf(t3, la)
  merkle_push_leaf(t3, lb)
  merkle_push_leaf(t3, lc)
  let r3: Handle = merkle_root(t3)

  let t4: Handle = merkle_new()
  merkle_push_leaf(t4, la)
  merkle_push_leaf(t4, lb)
  merkle_push_leaf(t4, lc)
  merkle_push_leaf(t4, lc)
  let r4: Handle = merkle_root(t4)
  geis !merkle_hash_eq(r3, r4)

  // 5. Malformed / truncated / bad-dir proofs fail closed without trapping
  let bad_empty: Handle = r6_alloc(4u64)
  geis !merkle_verify(la, bad_empty, r3)
  let bad_dir: Handle = r6_alloc(8u64 + 33u64)
  r6_set64(bad_dir, 0u64, 1i64)
  r6_set8(bad_dir, 8u64, 2i64) // invalid dir != 0 and != 1
  geis !merkle_verify(la, bad_dir, r3)
  r6_free(bad_empty)
  r6_free(bad_dir)

  r6_free(la)
  r6_free(lb)
  r6_free(lc)
  r6_free(r3)
  r6_free(r4)
  merkle_free(t3)
  merkle_free(t4)

  geis r6_vheap_live_handles() == 0u64
  let msg: str = "MERKLE_RFC6962_OK"
  r6_print_str(msg)
  r6_free(msg)
  geis r6_vheap_live_handles() == 0u64
  return 0i64
}
`;
      const run = buildAndRun(rc6, rt6Obj, tmp, 'test_merkle', src, [rmisByMod.merkle], [objsByMod.merkle]);
      assert.equal(run.status, 0, `test_merkle failed: stdout=${run.stdout} stderr=${run.stderr}`);
      assert.equal(run.stdout.trim(), 'MERKLE_RFC6962_OK');
    });

    await t.test('5. Combined 3-module link (s6_hlc + s6_crdt + s6_merkle): 3-replica convergence + Merkle audit + safety traps', () => {
      const combinedSrc = `program

extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_len(h: Handle) -> u64
extern fn r6_get64(h: Handle, idx: u64) -> i64
extern fn r6_set64(h: Handle, idx: u64, v: i64) -> i64
extern fn r6_root_set(h: Handle) -> i64
extern fn r6_sget(idx: u64) -> i64
extern fn r6_sput(idx: u64, v: i64) -> i64
extern fn r6_print_str(s: str) -> i64
extern fn r6_vheap_live_handles() -> u64

fn sim_clock() -> u64 {
  let t: u64 = u64(r6_sget(0u64))
  r6_sput(0u64, i64(t + 10u64))
  return t
}

// Build a canonical Merkle tree committing the converged CRDT snapshot + HLC epoch.
fn commit_replica_merkle(gc: Handle, pn: Handle, reg: LwwReg, os: Handle, ts: Hlc) -> Handle {
  let mt: Handle = merkle_new()

  let l_hlc: Handle = hlc_encode_bytes(ts)
  merkle_push_leaf(mt, l_hlc)
  r6_free(l_hlc)

  let l_cnt: Handle = r6_alloc(16u64)
  r6_set64(l_cnt, 0u64, i64(gcounter_value(gc)))
  r6_set64(l_cnt, 1u64, pncounter_value(pn))
  merkle_push_leaf(mt, l_cnt)
  r6_free(l_cnt)

  let l_lww: Handle = r6_alloc(32u64)
  r6_set64(l_lww, 0u64, reg.value)
  r6_set64(l_lww, 1u64, i64(reg.ts_phys))
  r6_set64(l_lww, 2u64, i64(reg.ts_logical))
  r6_set64(l_lww, 3u64, i64(reg.node_id))
  merkle_push_leaf(mt, l_lww)
  r6_free(l_lww)

  let elems: Handle = orset_elements(os)
  let n_el: u64 = r6_len(elems) / 8u64
  let mut i: u64 = 0u64
  while i < n_el {
    let eb: Handle = r6_alloc(8u64)
    r6_set64(eb, 0u64, r6_get64(elems, i))
    merkle_push_leaf(mt, eb)
    r6_free(eb)
    i = i + 1u64
  }
  r6_free(elems)
  return mt
}

fn main() -> i64 {
  let clk_root: Handle = r6_alloc(16u64)
  r6_root_set(clk_root)
  r6_sput(0u64, 1700000000000i64)

  provide HlcClock { now_ms: sim_clock } {
    // 3 partitioned replicas perform independent local mutations stamped by HLC
    let mut h0: Hlc = hlc_zero(0u64)
    let mut h1: Hlc = hlc_zero(1u64)
    let mut h2: Hlc = hlc_zero(2u64)

    let g0: Handle = gcounter_new(3u64)
    let g1: Handle = gcounter_new(3u64)
    let g2: Handle = gcounter_new(3u64)
    gcounter_inc(g0, 0u64, 12u64)
    gcounter_inc(g1, 1u64, 34u64)
    gcounter_inc(g2, 2u64, 56u64)

    let p0: Handle = pncounter_new(3u64)
    let p1: Handle = pncounter_new(3u64)
    let p2: Handle = pncounter_new(3u64)
    pncounter_inc(p0, 0u64, 100u64)
    pncounter_dec(p1, 1u64, 45u64)
    pncounter_inc(p2, 2u64, 5u64)
    pncounter_dec(p2, 2u64, 20u64)

    h0 = hlc_tick_clock(h0)
    let r0: LwwReg = lww_new(111i64, h0.physical, h0.logical, h0.node_id)
    h1 = hlc_tick_clock(h1)
    let r1: LwwReg = lww_new(222i64, h1.physical, h1.logical, h1.node_id)
    h2 = hlc_tick_clock(h2)
    let r2: LwwReg = lww_new(333i64, h2.physical, h2.logical, h2.node_id)

    let o0: Handle = orset_new()
    let o1: Handle = orset_new()
    let o2: Handle = orset_new()
    orset_add(o0, 10i64, 0u64)
    orset_add(o0, 20i64, 0u64)
    orset_add(o1, 20i64, 1u64)
    orset_add(o1, 30i64, 1u64)
    orset_add(o2, 40i64, 2u64)
    orset_add(o2, 50i64, 2u64)

    // Sync in 3 DIFFERENT gossip orders:
    //   Node 0 receives 1 then 2
    //   Node 1 receives 2 then 0
    //   Node 2 receives 0 then 1
    let g01: Handle = gcounter_join(g0, g1)
    let g_sync0: Handle = gcounter_join(g01, g2)
    gcounter_free(g01)
    let g12: Handle = gcounter_join(g1, g2)
    let g_sync1: Handle = gcounter_join(g12, g0)
    gcounter_free(g12)
    let g20: Handle = gcounter_join(g2, g0)
    let g_sync2: Handle = gcounter_join(g20, g1)
    gcounter_free(g20)
    geis gcounter_eq(g_sync0, g_sync1) && gcounter_eq(g_sync1, g_sync2)
    geis gcounter_value(g_sync0) == 102u64

    let p01: Handle = pncounter_join(p0, p1)
    let p_sync0: Handle = pncounter_join(p01, p2)
    pncounter_free(p01)
    let p12: Handle = pncounter_join(p1, p2)
    let p_sync1: Handle = pncounter_join(p12, p0)
    pncounter_free(p12)
    let p20: Handle = pncounter_join(p2, p0)
    let p_sync2: Handle = pncounter_join(p20, p1)
    pncounter_free(p20)
    geis pncounter_eq(p_sync0, p_sync1) && pncounter_eq(p_sync1, p_sync2)
    geis pncounter_value(p_sync0) == 40i64

    let r_sync0: LwwReg = lww_merge(lww_merge(r0, r1), r2)
    let r_sync1: LwwReg = lww_merge(lww_merge(r1, r2), r0)
    let r_sync2: LwwReg = lww_merge(lww_merge(r2, r0), r1)
    geis lww_eq(r_sync0, r_sync1) && lww_eq(r_sync1, r_sync2)
    geis lww_value(r_sync0) == 333i64

    let o01: Handle = orset_join(o0, o1)
    let o_sync0: Handle = orset_join(o01, o2)
    orset_free(o01)
    let o12: Handle = orset_join(o1, o2)
    let o_sync1: Handle = orset_join(o12, o0)
    orset_free(o12)
    let o20: Handle = orset_join(o2, o0)
    let o_sync2: Handle = orset_join(o20, o1)
    orset_free(o20)
    geis orset_eq(o_sync0, o_sync1) && orset_eq(o_sync1, o_sync2)
    geis orset_len(o_sync0) == 5u64

    // Canonical converged HLC epoch = max(h0, h1, h2)
    let h_epoch: Hlc = hlc_max(hlc_max(h0, h1), h2)
    geis hlc_eq(h_epoch, h2)

    // Commit Merkle state snapshots on all 3 nodes -> roots MUST be bit-identical!
    let mt0: Handle = commit_replica_merkle(g_sync0, p_sync0, r_sync0, o_sync0, h_epoch)
    let mt1: Handle = commit_replica_merkle(g_sync1, p_sync1, r_sync1, o_sync1, h_epoch)
    let mt2: Handle = commit_replica_merkle(g_sync2, p_sync2, r_sync2, o_sync2, h_epoch)
    let root0: Handle = merkle_root(mt0)
    let root1: Handle = merkle_root(mt1)
    let root2: Handle = merkle_root(mt2)
    geis merkle_hash_eq(root0, root1) && merkle_hash_eq(root1, root2)
    geis merkle_len(mt0) == 8u64 // HLC + counters + LWW + 5 OR-Set elements

    // Verify inclusion proof of the LWW-Register leaf (index 2) and OR-Set element 40 (index 6)
    let p_lww: Handle = merkle_proof(mt0, 2u64)
    geis merkle_proof_steps(p_lww) == 3u64
    let chk_lww: Handle = r6_alloc(32u64)
    r6_set64(chk_lww, 0u64, 333i64)
    r6_set64(chk_lww, 1u64, i64(r_sync0.ts_phys))
    r6_set64(chk_lww, 2u64, i64(r_sync0.ts_logical))
    r6_set64(chk_lww, 3u64, i64(r_sync0.node_id))
    geis merkle_verify_index(chk_lww, 2u64, 8u64, p_lww, root2)
    r6_free(chk_lww)
    merkle_proof_free(p_lww)

    let p_el: Handle = merkle_proof(mt1, 6u64)
    let chk_el: Handle = r6_alloc(8u64)
    r6_set64(chk_el, 0u64, 40i64)
    geis merkle_verify_index(chk_el, 6u64, 8u64, p_el, root0)
    r6_free(chk_el)
    merkle_proof_free(p_el)

    // Free everything
    r6_free(root0)
    r6_free(root1)
    r6_free(root2)
    merkle_free(mt0)
    merkle_free(mt1)
    merkle_free(mt2)

    gcounter_free(g0)
    gcounter_free(g1)
    gcounter_free(g2)
    gcounter_free(g_sync0)
    gcounter_free(g_sync1)
    gcounter_free(g_sync2)

    pncounter_free(p0)
    pncounter_free(p1)
    pncounter_free(p2)
    pncounter_free(p_sync0)
    pncounter_free(p_sync1)
    pncounter_free(p_sync2)

    orset_free(o0)
    orset_free(o1)
    orset_free(o2)
    orset_free(o_sync0)
    orset_free(o_sync1)
    orset_free(o_sync2)
  }

  r6_free(clk_root)
  geis r6_vheap_live_handles() == 0u64
  let msg: str = "DIST_INTEGRATED_OK"
  r6_print_str(msg)
  r6_free(msg)
  geis r6_vheap_live_handles() == 0u64
  return 0i64
}
`;
      const run = buildAndRun(
        rc6,
        rt6Obj,
        tmp,
        'test_dist_combined',
        combinedSrc,
        [rmisByMod.hlc, rmisByMod.crdt, rmisByMod.merkle],
        [objsByMod.hlc, objsByMod.crdt, objsByMod.merkle]
      );
      assert.equal(run.status, 0, `test_dist_combined failed: stdout=${run.stdout} stderr=${run.stderr}`);
      assert.equal(run.stdout.trim(), 'DIST_INTEGRATED_OK');

      // Deterministic exit-2 safety trap checks
      const traps = [
        {
          name: 'trap_gc_oob',
          rmis: [rmisByMod.crdt],
          objs: [objsByMod.crdt],
          src: `program\nfn main() -> i64 {\n  let g: Handle = gcounter_new(3u64)\n  gcounter_inc(g, 3u64, 1u64)\n  return 0i64\n}\n`,
        },
        {
          name: 'trap_hlc_pack_ovf',
          rmis: [rmisByMod.hlc],
          objs: [objsByMod.hlc],
          src: `program\nfn main() -> i64 {\n  let h: Hlc = hlc_new(0x1000000000000u64, 0u64, 0u64)\n  let p: u64 = hlc_pack_u64(h)\n  return i64(p)\n}\n`,
        },
        {
          name: 'trap_merkle_oob',
          rmis: [rmisByMod.merkle],
          objs: [objsByMod.merkle],
          src: `program\nfn main() -> i64 {\n  let mt: Handle = merkle_new()\n  let h: Handle = merkle_leaf_hash(mt, 0u64)\n  return i64(u64(h))\n}\n`,
        },
      ];
      for (const tr of traps) {
        const res = buildAndRun(rc6, rt6Obj, tmp, tr.name, tr.src, tr.rmis, tr.objs);
        assert.equal(res.status, 2, `${tr.name} must deterministically trap with exit 2, got ${res.status}`);
        assert.equal(res.signal, null, `${tr.name} must not crash with a signal`);
      }
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
