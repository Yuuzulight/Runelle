'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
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

const SKIP = process.platform !== 'linux' || process.arch !== 'x64';
const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };

function mustRunRc6(compiler, args) {
  const res = spawnSync(compiler, args, { env: CLEAN_ENV, maxBuffer: 64 * 1024 * 1024, timeout: 60000 });
  assert.equal(
    res.status,
    0,
    `${path.basename(compiler)} ${args.join(' ')} failed (${res.status}): ${res.stderr ? res.stderr.toString('utf8') : ''}`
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
  const c4 = (comp, srcBuf, outObj) => {
    const r = spawnSync(comp, [], { input: srcBuf, env: CLEAN_ENV, maxBuffer: 64 * 1024 * 1024, timeout: 60000 });
    assert.equal(r.status, 0, `${path.basename(comp)} failed: ${r.stderr ? r.stderr.toString('utf8') : ''}`);
    fs.writeFileSync(outObj, r.stdout);
  };
  const rc4OptBuf = fs.readFileSync(RC4_OPT_SRC);
  for (let i = 1; i <= 3; i++) {
    const prev = i === 1 ? rc4 : path.join(tmp, `rc4opt_${i - 1}`);
    const obj = path.join(tmp, `rc4opt_${i}.o`);
    c4(prev, rc4OptBuf, obj);
    execFileSync('gcc', ['-no-pie', obj, rt4Obj, '-o', path.join(tmp, `rc4opt_${i}`)], { env: CLEAN_ENV, timeout: 30000 });
  }
  c4(path.join(tmp, 'rc4opt_3'), fs.readFileSync(RC6_SSA_SRC), path.join(tmp, 's0.o'));
  const s0 = path.join(tmp, 's0');
  execFileSync('gcc', ['-no-pie', path.join(tmp, 's0.o'), rt4Obj, '-o', s0], { env: CLEAN_ENV, timeout: 30000 });

  for (let i = 1; i <= 3; i++) {
    const prev = i === 1 ? s0 : path.join(tmp, `rc6_${i - 1}`);
    const obj = path.join(tmp, `rc6_${i}.o`);
    mustRunRc6(prev, [RC6_SELFHOST_SRC, '-o', obj]);
    execFileSync('gcc', ['-no-pie', obj, rt6Obj, '-o', path.join(tmp, `rc6_${i}`)], { env: CLEAN_ENV, timeout: 30000 });
  }
  return { rc6: path.join(tmp, 'rc6_3'), rt6Obj };
}

function compileAndRun(rc6, rt6Obj, tmp, name, src, extraObjs, extraRmis) {
  const sp = path.join(tmp, `${name}.runelle`);
  const op = path.join(tmp, `${name}.o`);
  const ep = path.join(tmp, name);
  fs.writeFileSync(sp, src, 'utf8');
  const rmiArgs = [];
  for (const r of extraRmis) {
    rmiArgs.push('--import-rmi', r);
  }
  mustRunRc6(rc6, [sp, ...rmiArgs, '-o', op]);
  execFileSync('gcc', ['-no-pie', op, ...extraObjs, rt6Obj, '-Wl,-z,noexecstack', '-o', ep], {
    env: CLEAN_ENV,
    timeout: 30000,
  });
  const res = spawnSync(ep, [], { env: CLEAN_ENV, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 30000 });
  return { res, objPath: op, exePath: ep };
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

function assertCleanElfExe(exePath) {
  const ph = execFileSync('readelf', ['-lW', exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  assert.match(ph, /GNU_STACK.* RW /, `${exePath} missing non-executable GNU_STACK RW`);
  const dyn = execFileSync('readelf', ['-d', exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  const needed = dyn.split('\n').filter((l) => l.includes('(NEEDED)'));
  assert.equal(needed.length, 1, `expected NEEDED: [libc.so.6] only in ${exePath}, got: ${needed.join(', ')}`);
  assert.match(needed[0], /\[libc\.so\.6\]/);
  const nm = execFileSync('nm', [exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  assert.doesNotMatch(nm, /\br4_/, `${exePath} must not reference any Stage-4 r4_* symbols`);
}

function spkiFromRawEd25519Pub(rawPub32) {
  const spkiPrefix = Buffer.from('302a300506032b6570032100', 'hex');
  return crypto.createPublicKey({
    key: Buffer.concat([spkiPrefix, rawPub32]),
    format: 'der',
    type: 'spki',
  });
}

function pkcs8FromRawEd25519Seed(rawSeed32) {
  const pkcs8Prefix = Buffer.from('302e020100300506032b657004220420', 'hex');
  return crypto.createPrivateKey({
    key: Buffer.concat([pkcs8Prefix, rawSeed32]),
    format: 'der',
    type: 'pkcs8',
  });
}

const HEX_HELPERS = `
fn hex_dig(v: u64) -> i64 {
  if v < 10u64 { return i64(48u64 + v) }
  return i64(87u64 + v)
}

fn hex_nib(ch: i64) -> i64 {
  if ch >= 48i64 && ch <= 57i64 { return ch - 48i64 }
  if ch >= 97i64 && ch <= 102i64 { return ch - 87i64 }
  if ch >= 65i64 && ch <= 70i64 { return ch - 55i64 }
  return -1i64
}

fn to_hex(h: Handle) -> Handle {
  let n: u64 = r6_len(h)
  let out: Handle = r6_alloc(n * 2u64)
  let mut i: u64 = 0u64
  while i < n {
    let b: u64 = u64(r6_get8(h, i))
    r6_set8(out, i * 2u64, hex_dig((b >> 4u64) & 0xFu64))
    r6_set8(out, i * 2u64 + 1u64, hex_dig(b & 0xFu64))
    i = i + 1u64
  }
  return out
}

fn from_hex(hx: Handle) -> Handle {
  let n: u64 = r6_len(hx) >> 1u64
  let out: Handle = r6_alloc(n)
  let mut i: u64 = 0u64
  while i < n {
    let hi: i64 = hex_nib(r6_get8(hx, i * 2u64))
    let lo: i64 = hex_nib(r6_get8(hx, i * 2u64 + 1u64))
    r6_set8(out, i, (hi << 4u64) | lo)
    i = i + 1u64
  }
  return out
}

fn print_hex_free(h: Handle) -> i64 {
  let hx: Handle = to_hex(h)
  r6_print_str(hx)
  r6_free(hx)
  r6_free(h)
  return 0i64
}
`;

test('Stage-6 Asymmetric Crypto Stdlib: s6_sha512 (FIPS 180-4 SHA-512 / HMAC-SHA512) & s6_ed25519 (RFC 8032 Ed25519)', { skip: SKIP, timeout: 240000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s6-ed25519-'));
  try {
    const { rc6, rt6Obj } = ensureToolchain(tmp);

    const mods = [
      { key: 'sha512', modName: 's6_sha512', src: path.join(STDLIB_S6_DIR, 'sha512.runelle') },
      { key: 'ed25519', modName: 's6_ed25519', src: path.join(STDLIB_S6_DIR, 'ed25519.runelle') },
    ];
    const built = {};

    await t.test('1. Separate compilation (--lib --emit-rmi), 4-target emission, bit-identical ARM64 .text & zero r4_*', () => {
      for (const m of mods) {
        assert.ok(fs.existsSync(m.src), `missing ${m.src}`);
        const obj = path.join(tmp, `${m.key}.o`);
        const rmi = path.join(tmp, `${m.key}.rmi`);
        mustRunRc6(rc6, [m.src, '--lib', '--emit-rmi', rmi, '-o', obj]);

        const rmiText = fs.readFileSync(rmi, 'utf8');
        assert.match(rmiText, new RegExp(`^MODULE ${m.modName}$`, 'm'), `missing MODULE ${m.modName}`);

        const nmOut = execFileSync('nm', [obj], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
        assert.doesNotMatch(nmOut, /\br4_/, `${m.key}.o must not reference Stage-4 r4_* symbols`);

        const winObj = path.join(tmp, `${m.key}.win64.obj`);
        const arm64Elf = path.join(tmp, `${m.key}.arm64.o`);
        const arm64Macho = path.join(tmp, `${m.key}.macho.o`);
        mustRunRc6(rc6, [m.src, '--lib', '--target', 'win64-coff', '-o', winObj]);
        mustRunRc6(rc6, [m.src, '--lib', '--target', 'arm64-elf', '-o', arm64Elf]);
        mustRunRc6(rc6, [m.src, '--lib', '--target', 'arm64-macho', '-o', arm64Macho]);

        const winBuf = fs.readFileSync(winObj);
        const elfBuf = fs.readFileSync(arm64Elf);
        const machoBuf = fs.readFileSync(arm64Macho);
        assert.equal(winBuf.readUInt16LE(0), 0x8664, `${m.key} win64-coff machine must be 0x8664`);
        assert.equal(elfBuf.subarray(0, 4).toString('latin1'), '\x7fELF', `${m.key} arm64-elf magic`);
        assert.equal(elfBuf.readUInt16LE(18), 183, `${m.key} arm64-elf e_machine must be EM_AARCH64`);
        assert.equal(machoBuf.readUInt32LE(0), 0xfeedfacf, `${m.key} arm64-macho magic must be MH_MAGIC_64`);

        const elfText = extractTextSection('arm64-elf', elfBuf);
        const machoText = extractTextSection('arm64-macho', machoBuf);
        assert.ok(elfText.length > 0, `${m.key} arm64 .text must be non-empty`);
        assert.ok(
          elfText.equals(machoText),
          `${m.key}: arm64-elf (${elfText.length}B) vs arm64-macho (${machoText.length}B) .text mismatch`
        );

        built[m.key] = { obj, rmi, rmiText };
      }

      assert.match(built.sha512.rmiText, /^FN sha512 1 Handle -> Handle$/m);
      assert.match(built.sha512.rmiText, /^FN hmac_sha512 2 Handle Handle -> Handle$/m);
      assert.match(built.ed25519.rmiText, /^FN ed25519_pubkey 1 Handle -> Handle$/m);
      assert.match(built.ed25519.rmiText, /^FN ed25519_sign 2 Handle Handle -> Handle$/m);
      assert.match(built.ed25519.rmiText, /^FN ed25519_verify 3 Handle Handle Handle -> i64$/m);
    });

    await t.test('2. s6_sha512: FIPS 180-4 SHA-512 & RFC 4231 HMAC-SHA512 official vectors + 0 leaks', () => {
      const harness = `program
import s6_sha512

extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_len(h: Handle) -> u64
extern fn r6_get8(h: Handle, idx: u64) -> i64
extern fn r6_set8(h: Handle, idx: u64, v: i64) -> i64
extern fn r6_print_str(s: str) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64
${HEX_HELPERS}

fn make_rep(bv: i64, n: u64) -> Handle {
  let h: Handle = r6_alloc(n)
  let mut i: u64 = 0u64
  while i < n {
    r6_set8(h, i, bv)
    i = i + 1u64
  }
  return h
}

fn main() -> i64 {
  // === 1. FIPS 180-4 SHA-512 official vectors & block boundaries ===
  let e: Handle = ""
  let abc: Handle = "abc"
  let v112: Handle = "abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu"
  let a111: Handle = make_rep(97i64, 111u64)
  let a112: Handle = make_rep(97i64, 112u64)
  let a127: Handle = make_rep(97i64, 127u64)
  let a128: Handle = make_rep(97i64, 128u64)
  let a129: Handle = make_rep(97i64, 129u64)
  let a64k: Handle = make_rep(97i64, 65536u64)

  print_hex_free(sha512(e))
  print_hex_free(sha512(abc))
  print_hex_free(sha512(v112))
  print_hex_free(sha512(a111))
  print_hex_free(sha512(a112))
  print_hex_free(sha512(a127))
  print_hex_free(sha512(a128))
  print_hex_free(sha512(a129))
  print_hex_free(sha512(a64k))

  r6_free(abc)
  r6_free(v112)
  r6_free(a111)
  r6_free(a112)
  r6_free(a127)
  r6_free(a128)
  r6_free(a129)
  r6_free(a64k)

  // === 2. RFC 4231 HMAC-SHA512 TC 1, 2, 3, 4, 6, 7 (incl. 131B key > 128B block size) ===
  let k1: Handle = make_rep(0x0bi64, 20u64)
  let m1: Handle = "Hi There"
  print_hex_free(hmac_sha512(k1, m1))
  r6_free(k1)
  r6_free(m1)

  let k2: Handle = "Jefe"
  let m2: Handle = "what do ya want for nothing?"
  print_hex_free(hmac_sha512(k2, m2))
  r6_free(k2)
  r6_free(m2)

  let k3: Handle = make_rep(0xaai64, 20u64)
  let m3: Handle = make_rep(0xddi64, 50u64)
  print_hex_free(hmac_sha512(k3, m3))
  r6_free(k3)
  r6_free(m3)

  let k4_hx: Handle = "0102030405060708090a0b0c0d0e0f10111213141516171819"
  let k4: Handle = from_hex(k4_hx)
  let m4: Handle = make_rep(0xcdi64, 50u64)
  print_hex_free(hmac_sha512(k4, m4))
  r6_free(k4_hx)
  r6_free(k4)
  r6_free(m4)

  let k6: Handle = make_rep(0xaai64, 131u64)
  let m6: Handle = "Test Using Larger Than Block-Size Key - Hash Key First"
  let m7: Handle = "This is a test using a larger than block-size key and a larger than block-size data. The key needs to be hashed before being used by the HMAC algorithm."
  print_hex_free(hmac_sha512(k6, m6))
  print_hex_free(hmac_sha512(k6, m7))
  print_hex_free(hmac_sha512(e, e))
  r6_free(k6)
  r6_free(m6)
  r6_free(m7)
  r6_free(e)

  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res, exePath } = compileAndRun(rc6, rt6Obj, tmp, 'test_s6_sha512', harness, [built.sha512.obj], [built.sha512.rmi]);
      assert.equal(res.status, 0, `test_s6_sha512 failed (${res.status}): ${res.stderr}`);
      assertCleanElfExe(exePath);

      const s5 = (x) => crypto.createHash('sha512').update(x).digest('hex');
      const h5 = (k, m) => crypto.createHmac('sha512', k).update(m).digest('hex');

      assert.deepEqual(res.stdout.trim().split('\n'), [
        s5(''),
        s5('abc'),
        s5('abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu'),
        s5('a'.repeat(111)),
        s5('a'.repeat(112)),
        s5('a'.repeat(127)),
        s5('a'.repeat(128)),
        s5('a'.repeat(129)),
        s5('a'.repeat(65536)),
        h5(Buffer.alloc(20, 0x0b), 'Hi There'),
        h5('Jefe', 'what do ya want for nothing?'),
        h5(Buffer.alloc(20, 0xaa), Buffer.alloc(50, 0xdd)),
        h5(Buffer.from('0102030405060708090a0b0c0d0e0f10111213141516171819', 'hex'), Buffer.alloc(50, 0xcd)),
        h5(Buffer.alloc(131, 0xaa), 'Test Using Larger Than Block-Size Key - Hash Key First'),
        h5(Buffer.alloc(131, 0xaa), 'This is a test using a larger than block-size key and a larger than block-size data. The key needs to be hashed before being used by the HMAC algorithm.'),
        h5('', ''),
        '0',
      ]);
    });

    await t.test('3. s6_ed25519: RFC 8032 Sec 7.1 TEST 1/2/3/SHA(abc), Node crypto.verify cross-check, malleability & tamper rejection + 0 leaks', () => {
      // Fresh deterministic seed & 4096-byte payload signed by Node OpenSSL for bidirectional interoperability check
      const nodeSeed = Buffer.from('000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f', 'hex');
      const nodePriv = pkcs8FromRawEd25519Seed(nodeSeed);
      const nodePub = crypto.createPublicKey(nodePriv).export({ format: 'der', type: 'spki' }).subarray(-32);
      const bigMsg = Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 53 + 11) & 0xff));
      const nodeSig = crypto.sign(null, bigMsg, nodePriv);

      const harness = `program
import s6_ed25519

extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_len(h: Handle) -> u64
extern fn r6_get8(h: Handle, idx: u64) -> i64
extern fn r6_set8(h: Handle, idx: u64, v: i64) -> i64
extern fn r6_print_str(s: str) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64
${HEX_HELPERS}

fn clone_h(src: Handle) -> Handle {
  let n: u64 = r6_len(src)
  let out: Handle = r6_alloc(n)
  let mut i: u64 = 0u64
  while i < n {
    r6_set8(out, i, r6_get8(src, i))
    i = i + 1u64
  }
  return out
}

fn run_rfc_vec(seed_hx: Handle, msg_hx: Handle) -> i64 {
  let seed: Handle = from_hex(seed_hx)
  let msg: Handle = from_hex(msg_hx)
  let pubk: Handle = ed25519_pubkey(seed)
  let sig: Handle = ed25519_sign(seed, msg)
  let ok: i64 = ed25519_verify(pubk, msg, sig)
  let phx: Handle = to_hex(pubk)
  let shx: Handle = to_hex(sig)
  r6_print_str(phx)
  r6_print_str(shx)
  r6_print_i64(ok)
  r6_free(phx)
  r6_free(shx)
  r6_free(seed)
  r6_free(msg)
  r6_free(pubk)
  r6_free(sig)
  return 0i64
}

fn main() -> i64 {
  // === 1. RFC 8032 Section 7.1 TEST 1 (empty message) ===
  let s1: Handle = "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"
  let m1: Handle = ""
  run_rfc_vec(s1, m1)

  // === 2. RFC 8032 Section 7.1 TEST 2 (1-byte message 0x72) ===
  let s2: Handle = "4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb"
  let m2: Handle = "72"
  run_rfc_vec(s2, m2)

  // === 3. RFC 8032 Section 7.1 TEST 3 (2-byte message 0xaf82) ===
  let s3: Handle = "c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7"
  let m3: Handle = "af82"
  run_rfc_vec(s3, m3)

  // === 4. RFC 8032 Section 7.1 TEST SHA(abc) (64-byte message) ===
  let s4: Handle = "833fe62409237b9d62ec77587520911e9a759cec1d19755b7da901b96dca3d42"
  let m4: Handle = "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f"
  run_rfc_vec(s4, m4)

  // === 5. Bidirectional OpenSSL/Node interop on 4096-byte message ===
  let ns_hx: Handle = "${nodeSeed.toString('hex')}"
  let nsig_hx: Handle = "${nodeSig.toString('hex')}"
  let npub_hx: Handle = "${nodePub.toString('hex')}"
  let nseed: Handle = from_hex(ns_hx)
  let nsig: Handle = from_hex(nsig_hx)
  let npub: Handle = from_hex(npub_hx)
  let bigm: Handle = r6_alloc(4096u64)
  let mut bi: u64 = 0u64
  while bi < 4096u64 {
    r6_set8(bigm, bi, i64((bi * 53u64 + 11u64) & 0xFFu64))
    bi = bi + 1u64
  }
  let our_pub: Handle = ed25519_pubkey(nseed)
  let our_sig: Handle = ed25519_sign(nseed, bigm)
  let verify_node_sig: i64 = ed25519_verify(npub, bigm, nsig)
  let verify_our_sig: i64 = ed25519_verify(our_pub, bigm, our_sig)
  let our_pub_hx: Handle = to_hex(our_pub)
  let our_sig_hx: Handle = to_hex(our_sig)
  r6_print_str(our_pub_hx)
  r6_print_str(our_sig_hx)
  r6_print_i64(if verify_node_sig == 1i64 && verify_our_sig == 1i64 { 1i64 } else { 0i64 })
  r6_free(our_pub_hx)
  r6_free(our_sig_hx)
  r6_free(ns_hx)
  r6_free(nsig_hx)
  r6_free(npub_hx)
  r6_free(nseed)
  r6_free(nsig)
  r6_free(npub)

  // === 6. Exhaustive tamper, malleability (S >= L), non-canonical y >= p & invalid-point rejection ===
  let mut rej: i64 = 1i64

  // (a) Message bit-flip
  let bad_m: Handle = clone_h(bigm)
  r6_set8(bad_m, 2048u64, r6_get8(bad_m, 2048u64) ^ 1i64)
  if ed25519_verify(our_pub, bad_m, our_sig) != 0i64 { rej = 0i64 }
  r6_free(bad_m)

  // (b) Signature R bit-flip (byte 0 and byte 31)
  let bad_r0: Handle = clone_h(our_sig)
  r6_set8(bad_r0, 0u64, r6_get8(bad_r0, 0u64) ^ 1i64)
  if ed25519_verify(our_pub, bigm, bad_r0) != 0i64 { rej = 0i64 }
  r6_free(bad_r0)

  let bad_r31: Handle = clone_h(our_sig)
  r6_set8(bad_r31, 31u64, r6_get8(bad_r31, 31u64) ^ 0x80i64)
  if ed25519_verify(our_pub, bigm, bad_r31) != 0i64 { rej = 0i64 }
  r6_free(bad_r31)

  // (c) Signature S bit-flip (byte 32 and byte 63)
  let bad_s0: Handle = clone_h(our_sig)
  r6_set8(bad_s0, 32u64, r6_get8(bad_s0, 32u64) ^ 1i64)
  if ed25519_verify(our_pub, bigm, bad_s0) != 0i64 { rej = 0i64 }
  r6_free(bad_s0)

  let bad_s63: Handle = clone_h(our_sig)
  r6_set8(bad_s63, 63u64, r6_get8(bad_s63, 63u64) ^ 0x01i64)
  if ed25519_verify(our_pub, bigm, bad_s63) != 0i64 { rej = 0i64 }
  r6_free(bad_s63)

  // (d) Public key bit-flip & wrong public key
  let bad_pk: Handle = clone_h(our_pub)
  r6_set8(bad_pk, 0u64, r6_get8(bad_pk, 0u64) ^ 1i64)
  if ed25519_verify(bad_pk, bigm, our_sig) != 0i64 { rej = 0i64 }
  r6_free(bad_pk)

  let seed2: Handle = from_hex(s2)
  let pub2: Handle = ed25519_pubkey(seed2)
  if ed25519_verify(pub2, bigm, our_sig) != 0i64 { rej = 0i64 }
  r6_free(seed2)
  r6_free(pub2)

  // (e) Malleability attack: S = L (exact group order) and S = S_valid + L (RFC 8032 Sec 5.1.7)
  let l_hx: Handle = "edd3f55c1a631258d69cf7a2def9de1400000000000000000000000000000010"
  let l_bytes: Handle = from_hex(l_hx)
  let sig_eq_l: Handle = clone_h(our_sig)
  let sig_plus_l: Handle = clone_h(our_sig)
  let mut carry: u64 = 0u64
  let mut li: u64 = 0u64
  while li < 32u64 {
    let lb: u64 = u64(r6_get8(l_bytes, li))
    r6_set8(sig_eq_l, 32u64 + li, i64(lb))
    let sb: u64 = u64(r6_get8(our_sig, 32u64 + li))
    let sum: u64 = sb + lb + carry
    r6_set8(sig_plus_l, 32u64 + li, i64(sum & 0xFFu64))
    carry = sum >> 8u64
    li = li + 1u64
  }
  if ed25519_verify(our_pub, bigm, sig_eq_l) != 0i64 { rej = 0i64 }
  if ed25519_verify(our_pub, bigm, sig_plus_l) != 0i64 { rej = 0i64 }
  r6_free(l_hx)
  r6_free(l_bytes)
  r6_free(sig_eq_l)
  r6_free(sig_plus_l)

  // (f) Non-canonical public key y == p (2^255 - 19), off-curve y == 2, and negative zero (y=1, sign=1)
  let pk_p_hx: Handle = "edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f"
  let pk_off_hx: Handle = "0200000000000000000000000000000000000000000000000000000000000000"
  let pk_neg0_hx: Handle = "0100000000000000000000000000000000000000000000000000000000000080"
  let pk_p: Handle = from_hex(pk_p_hx)
  let pk_off: Handle = from_hex(pk_off_hx)
  let pk_neg0: Handle = from_hex(pk_neg0_hx)
  if ed25519_verify(pk_p, bigm, our_sig) != 0i64 { rej = 0i64 }
  if ed25519_verify(pk_off, bigm, our_sig) != 0i64 { rej = 0i64 }
  if ed25519_verify(pk_neg0, bigm, our_sig) != 0i64 { rej = 0i64 }
  r6_free(pk_p_hx)
  r6_free(pk_off_hx)
  r6_free(pk_neg0_hx)
  r6_free(pk_p)
  r6_free(pk_off)
  r6_free(pk_neg0)

  // (g) Invalid lengths
  let short31: Handle = r6_alloc(31u64)
  let short63: Handle = r6_alloc(63u64)
  if u64(ed25519_pubkey(short31)) != 0u64 { rej = 0i64 }
  if u64(ed25519_sign(short31, bigm)) != 0u64 { rej = 0i64 }
  if ed25519_verify(short31, bigm, our_sig) != 0i64 { rej = 0i64 }
  if ed25519_verify(our_pub, bigm, short63) != 0i64 { rej = 0i64 }
  r6_free(short31)
  r6_free(short63)

  r6_print_i64(rej)

  r6_free(s1)
  r6_free(m1)
  r6_free(s2)
  r6_free(m2)
  r6_free(s3)
  r6_free(m3)
  r6_free(s4)
  r6_free(m4)
  r6_free(bigm)
  r6_free(our_pub)
  r6_free(our_sig)

  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res, exePath } = compileAndRun(rc6, rt6Obj, tmp, 'test_s6_ed25519', harness, [built.ed25519.obj], [built.ed25519.rmi]);
      assert.equal(res.status, 0, `test_s6_ed25519 failed (${res.status}): ${res.stderr}`);
      assertCleanElfExe(exePath);

      const lines = res.stdout.trim().split('\n');
      assert.deepEqual(lines, [
        // RFC 8032 Sec 7.1 TEST 1
        'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a',
        'e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b',
        '1',
        // RFC 8032 Sec 7.1 TEST 2
        '3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c',
        '92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00',
        '1',
        // RFC 8032 Sec 7.1 TEST 3
        'fc51cd8e6218a1a38da47ed00230f0580816ed13ba3303ac5deb911548908025',
        '6291d657deec24024827e69c3abe01a30ce548a284743a445e3680d7db5ac3ac18ff9b538d16f290ae67f760984dc6594a7c15e9716ed28dc027beceea1ec40a',
        '1',
        // RFC 8032 Sec 7.1 TEST SHA(abc)
        'ec172b93ad5e563bf4932c70e1245034c35467ef2efd4d64ebf819683467e2bf',
        'dc2a4459e7369633a52b1bf277839a00201009a3efbf3ecb69bea2186c26b58909351fc9ac90b3ecfdfbc7c66431e0303dca179c138ac17ad9bef1177331a704',
        '1',
        // Bidirectional OpenSSL/Node interop on 4096-byte message
        nodePub.toString('hex'),
        nodeSig.toString('hex'),
        '1',
        // All tamper / malleability / non-canonical / invalid point rejections
        '1',
        // Zero live handles
        '0',
      ]);

      // Independent verification of our native-produced signatures via Node's crypto.verify(null, msg, pubKeyObj, sig)
      const checkCases = [
        { pubHex: lines[0], sigHex: lines[1], msg: Buffer.alloc(0) },
        { pubHex: lines[3], sigHex: lines[4], msg: Buffer.from('72', 'hex') },
        { pubHex: lines[6], sigHex: lines[7], msg: Buffer.from('af82', 'hex') },
        { pubHex: lines[9], sigHex: lines[10], msg: crypto.createHash('sha512').update('abc').digest() },
        { pubHex: lines[12], sigHex: lines[13], msg: bigMsg },
      ];
      for (const tc of checkCases) {
        const pubKeyObj = spkiFromRawEd25519Pub(Buffer.from(tc.pubHex, 'hex'));
        assert.equal(
          crypto.verify(null, tc.msg, pubKeyObj, Buffer.from(tc.sigHex, 'hex')),
          true,
          `Node crypto.verify rejected native Ed25519 signature for pub=${tc.pubHex}`
        );
      }
    });

    await t.test('4. Combined link (s6_sha512 + s6_ed25519 + s6_crypto): zero symbol collisions, signed digest envelope & 0 leaks', () => {
      const cryptoObj = path.join(tmp, 'crypto.o');
      const cryptoRmi = path.join(tmp, 'crypto.rmi');
      mustRunRc6(rc6, [path.join(STDLIB_S6_DIR, 'crypto.runelle'), '--lib', '--emit-rmi', cryptoRmi, '-o', cryptoObj]);

      const harness = `program
import s6_sha512
import s6_ed25519
import s6_crypto

extern fn r6_free(h: Handle) -> i64
extern fn r6_get8(h: Handle, idx: u64) -> i64
extern fn r6_set8(h: Handle, idx: u64, v: i64) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn main() -> i64 {
  let seed_hx: Handle = "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"
  let seed: Handle = hex_decode(seed_hx)
  let pubk: Handle = ed25519_pubkey(seed)

  let payload: Handle = "Runelle 2.0 Release Artifact Manifest v2.0.0-stage6"
  let digest: Handle = sha512(payload)
  let mac_key: Handle = "release-signing-hmac-key"
  let mac: Handle = hmac_sha512(mac_key, digest)
  let sig: Handle = ed25519_sign(seed, mac)
  let sig_b64: Handle = base64_encode(sig)

  // Receiver decodes Base64 signature, recomputes SHA-512 + HMAC-SHA512, verifies Ed25519
  let rx_sig: Handle = base64_decode(sig_b64)
  let rx_digest: Handle = sha512(payload)
  let rx_mac: Handle = hmac_sha512(mac_key, rx_digest)
  let eq_ok: i64 = ct_eq(mac, rx_mac)
  let ver_ok: i64 = ed25519_verify(pubk, rx_mac, rx_sig)

  // Tamper 1 bit of MAC and ensure verify rejects
  r6_set8(rx_mac, 63u64, r6_get8(rx_mac, 63u64) ^ 1i64)
  let tamper_rej: i64 = if ed25519_verify(pubk, rx_mac, rx_sig) == 0i64 { 1i64 } else { 0i64 }

  r6_free(seed_hx)
  r6_free(seed)
  r6_free(pubk)
  r6_free(payload)
  r6_free(digest)
  r6_free(mac_key)
  r6_free(mac)
  r6_free(sig)
  r6_free(sig_b64)
  r6_free(rx_sig)
  r6_free(rx_digest)
  r6_free(rx_mac)

  r6_print_i64(eq_ok)
  r6_print_i64(ver_ok)
  r6_print_i64(tamper_rej)
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res, exePath } = compileAndRun(
        rc6,
        rt6Obj,
        tmp,
        'test_s6_ed25519_combined',
        harness,
        [built.sha512.obj, built.ed25519.obj, cryptoObj],
        [built.sha512.rmi, built.ed25519.rmi, cryptoRmi]
      );
      assert.equal(res.status, 0, `test_s6_ed25519_combined failed (${res.status}): ${res.stderr}`);
      assertCleanElfExe(exePath);

      assert.deepEqual(res.stdout.trim().split('\n'), [
        '1', // ct_eq(mac, rx_mac)
        '1', // ed25519_verify valid
        '1', // tampered MAC rejected
        '0', // zero live handles
      ]);
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
