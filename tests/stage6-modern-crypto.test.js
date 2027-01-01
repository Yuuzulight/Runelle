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

// Inline hex print helper snippet shared by test harnesses
const HEX_HELPERS_RUNELLE = `
fn hex_dig(v: u64) -> i64 {
  if v < 10u64 { return i64(48u64 + v) }
  return i64(87u64 + v)
}

fn hex_nibble(ch: i64) -> i64 {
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
    let hi: i64 = hex_nibble(r6_get8(hx, i * 2u64))
    let lo: i64 = hex_nibble(r6_get8(hx, i * 2u64 + 1u64))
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

test('Stage-6 Modern Crypto Stdlib: s6_aead (Poly1305/ChaCha20-Poly1305), s6_kdf (HKDF/PBKDF2/TOTP), s6_blake3 (BLAKE3-256/XOF/Keyed/DeriveKey)', { skip: SKIP, timeout: 240000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s6-modcrypto-'));
  try {
    const { rc6, rt6Obj } = ensureToolchain(tmp);

    const mods = [
      { key: 'aead', modName: 's6_aead', src: path.join(STDLIB_S6_DIR, 'aead.runelle') },
      { key: 'kdf', modName: 's6_kdf', src: path.join(STDLIB_S6_DIR, 'kdf.runelle') },
      { key: 'blake3', modName: 's6_blake3', src: path.join(STDLIB_S6_DIR, 'blake3.runelle') },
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

      // Verify exported RMI signatures
      assert.match(built.aead.rmiText, /^FN poly1305 2 Handle Handle -> Handle$/m);
      assert.match(built.aead.rmiText, /^FN aead_ct_eq 2 Handle Handle -> i64$/m);
      assert.match(built.aead.rmiText, /^FN aead_seal 4 Handle Handle Handle Handle -> Handle$/m);
      assert.match(built.aead.rmiText, /^FN aead_open 4 Handle Handle Handle Handle -> Handle$/m);

      assert.match(built.kdf.rmiText, /^FN hkdf_extract 2 Handle Handle -> Handle$/m);
      assert.match(built.kdf.rmiText, /^FN hkdf_expand 3 Handle Handle u64 -> Handle$/m);
      assert.match(built.kdf.rmiText, /^FN hkdf_sha256 4 Handle Handle Handle u64 -> Handle$/m);
      assert.match(built.kdf.rmiText, /^FN pbkdf2_sha256 4 Handle Handle u64 u64 -> Handle$/m);
      assert.match(built.kdf.rmiText, /^FN hotp_sha256 3 Handle u64 u64 -> i64$/m);
      assert.match(built.kdf.rmiText, /^FN totp_sha256 4 Handle u64 u64 u64 -> i64$/m);

      assert.match(built.blake3.rmiText, /^FN blake3 1 Handle -> Handle$/m);
      assert.match(built.blake3.rmiText, /^FN blake3_xof 2 Handle u64 -> Handle$/m);
      assert.match(built.blake3.rmiText, /^FN blake3_keyed 2 Handle Handle -> Handle$/m);
      assert.match(built.blake3.rmiText, /^FN blake3_derive_key 2 Handle Handle -> Handle$/m);
    });

    await t.test('2. s6_aead: RFC 8439 Poly1305 & ChaCha20-Poly1305 AEAD vectors, tamper rejection & 0 leaks', () => {
      const harness = `program
import s6_aead

extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_len(h: Handle) -> u64
extern fn r6_get8(h: Handle, idx: u64) -> i64
extern fn r6_set8(h: Handle, idx: u64, v: i64) -> i64
extern fn r6_print_str(s: str) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64
${HEX_HELPERS_RUNELLE}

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

fn make_seq(n: u64) -> Handle {
  let h: Handle = r6_alloc(n)
  let mut i: u64 = 0u64
  while i < n {
    r6_set8(h, i, i64((i * 19u64 + 7u64) & 0xFFu64))
    i = i + 1u64
  }
  return h
}

fn main() -> i64 {
  // === 1. RFC 8439 Section 2.5.2 Poly1305 test vector ===
  let pk_hx: Handle = "85d6be7857556d337f4452fe42d506a80103808afb0db2fd4abff6af4149f51b"
  let pk: Handle = from_hex(pk_hx)
  let pmsg: Handle = "Cryptographic Forum Research Group"
  let ptag: Handle = poly1305(pk, pmsg)
  print_hex_free(ptag)

  // Poly1305 empty message -> tag == otk[16..31]
  let emp: Handle = ""
  let ptag_e: Handle = poly1305(pk, emp)
  print_hex_free(ptag_e)

  // Poly1305 invalid key length rejection
  let bad_pk: Handle = r6_alloc(16u64)
  r6_print_u64(u64(poly1305(bad_pk, pmsg)))
  r6_free(bad_pk)
  r6_free(pk_hx)
  r6_free(pk)
  r6_free(pmsg)

  // === 2. RFC 8439 Section 2.8.2 ChaCha20-Poly1305 Sunscreen AEAD ===
  let k_hx: Handle = "808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9f"
  let n_hx: Handle = "070000004041424344454647"
  let a_hx: Handle = "50515253c0c1c2c3c4c5c6c7"
  let key: Handle = from_hex(k_hx)
  let nonce: Handle = from_hex(n_hx)
  let aad: Handle = from_hex(a_hx)
  let pt: Handle = "Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it."

  let sealed: Handle = aead_seal(key, nonce, aad, pt)
  let sealed_hx: Handle = to_hex(sealed)
  r6_print_str(sealed_hx)
  r6_free(sealed_hx)

  // Authentic open recovers exact plaintext
  let opened: Handle = aead_open(key, nonce, aad, sealed)
  let open_ok: i64 = if u64(opened) != 0u64 && aead_ct_eq(pt, opened) == 1i64 { 1i64 } else { 0i64 }
  r6_print_i64(open_ok)
  if u64(opened) != 0u64 { r6_free(opened) }

  // === 3. Multi-block 300B PT + 16B aligned AAD & empty AAD/PT matrix ===
  let pt300: Handle = make_seq(300u64)
  let aad16: Handle = make_seq(16u64)
  let s300: Handle = aead_seal(key, nonce, aad16, pt300)
  let s300_hx: Handle = to_hex(s300)
  r6_print_str(s300_hx)
  r6_free(s300_hx)
  let o300: Handle = aead_open(key, nonce, aad16, s300)
  let mut mat_ok: i64 = if u64(o300) != 0u64 && aead_ct_eq(pt300, o300) == 1i64 { 1i64 } else { 0i64 }
  if u64(o300) != 0u64 { r6_free(o300) }
  r6_free(s300)

  // Empty AAD + PT, AAD + empty PT, empty AAD + empty PT
  let s_ea: Handle = aead_seal(key, nonce, emp, pt)
  let o_ea: Handle = aead_open(key, nonce, emp, s_ea)
  if u64(o_ea) == 0u64 || aead_ct_eq(pt, o_ea) != 1i64 { mat_ok = 0i64 }
  if u64(o_ea) != 0u64 { r6_free(o_ea) }
  r6_free(s_ea)

  let s_ep: Handle = aead_seal(key, nonce, aad, emp)
  let o_ep: Handle = aead_open(key, nonce, aad, s_ep)
  if r6_len(s_ep) != 16u64 || u64(o_ep) == 0u64 || r6_len(o_ep) != 0u64 { mat_ok = 0i64 }
  if u64(o_ep) != 0u64 { r6_free(o_ep) }
  r6_free(s_ep)

  let s_ee: Handle = aead_seal(key, nonce, emp, emp)
  let o_ee: Handle = aead_open(key, nonce, emp, s_ee)
  if r6_len(s_ee) != 16u64 || u64(o_ee) == 0u64 || r6_len(o_ee) != 0u64 { mat_ok = 0i64 }
  if u64(o_ee) != 0u64 { r6_free(o_ee) }
  r6_free(s_ee)
  r6_print_i64(mat_ok)

  // === 4. Comprehensive tamper & invalid-input rejection ===
  let mut rej_ok: i64 = 1i64

  // Tamper ciphertext first, middle, last byte
  let t_ct0: Handle = clone_h(sealed)
  r6_set8(t_ct0, 0u64, r6_get8(t_ct0, 0u64) ^ 1i64)
  if u64(aead_open(key, nonce, aad, t_ct0)) != 0u64 { rej_ok = 0i64 }
  r6_free(t_ct0)

  let t_ctm: Handle = clone_h(sealed)
  r6_set8(t_ctm, 57u64, r6_get8(t_ctm, 57u64) ^ 0x80i64)
  if u64(aead_open(key, nonce, aad, t_ctm)) != 0u64 { rej_ok = 0i64 }
  r6_free(t_ctm)

  let t_ctl: Handle = clone_h(sealed)
  r6_set8(t_ctl, 113u64, r6_get8(t_ctl, 113u64) ^ 0x04i64)
  if u64(aead_open(key, nonce, aad, t_ctl)) != 0u64 { rej_ok = 0i64 }
  r6_free(t_ctl)

  // Tamper tag byte
  let t_tag: Handle = clone_h(sealed)
  r6_set8(t_tag, 129u64, r6_get8(t_tag, 129u64) ^ 1i64)
  if u64(aead_open(key, nonce, aad, t_tag)) != 0u64 { rej_ok = 0i64 }
  r6_free(t_tag)

  // Tamper AAD
  let t_aad: Handle = clone_h(aad)
  r6_set8(t_aad, 0u64, r6_get8(t_aad, 0u64) ^ 1i64)
  if u64(aead_open(key, nonce, t_aad, sealed)) != 0u64 { rej_ok = 0i64 }
  r6_free(t_aad)

  // Wrong nonce & wrong key
  let t_nonce: Handle = clone_h(nonce)
  r6_set8(t_nonce, 11u64, r6_get8(t_nonce, 11u64) ^ 1i64)
  if u64(aead_open(key, t_nonce, aad, sealed)) != 0u64 { rej_ok = 0i64 }
  r6_free(t_nonce)

  let t_key: Handle = clone_h(key)
  r6_set8(t_key, 31u64, r6_get8(t_key, 31u64) ^ 1i64)
  if u64(aead_open(t_key, nonce, aad, sealed)) != 0u64 { rej_ok = 0i64 }
  r6_free(t_key)

  // Truncated ct_tag (< 16B) & invalid key/nonce lengths
  let short_ct: Handle = r6_alloc(15u64)
  let bad_k: Handle = r6_alloc(31u64)
  let bad_n: Handle = r6_alloc(13u64)
  if u64(aead_open(key, nonce, aad, short_ct)) != 0u64 { rej_ok = 0i64 }
  if u64(aead_seal(bad_k, nonce, aad, pt)) != 0u64 { rej_ok = 0i64 }
  if u64(aead_seal(key, bad_n, aad, pt)) != 0u64 { rej_ok = 0i64 }
  if u64(aead_open(bad_k, nonce, aad, sealed)) != 0u64 { rej_ok = 0i64 }
  if u64(aead_open(key, bad_n, aad, sealed)) != 0u64 { rej_ok = 0i64 }
  r6_free(short_ct)
  r6_free(bad_k)
  r6_free(bad_n)

  r6_print_i64(rej_ok)

  r6_free(k_hx)
  r6_free(n_hx)
  r6_free(a_hx)
  r6_free(key)
  r6_free(nonce)
  r6_free(aad)
  r6_free(pt)
  r6_free(sealed)
  r6_free(pt300)
  r6_free(aad16)
  r6_free(emp)

  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res, exePath } = compileAndRun(rc6, rt6Obj, tmp, 'test_s6_aead', harness, [built.aead.obj], [built.aead.rmi]);
      assert.equal(res.status, 0, `test_s6_aead failed (${res.status}): ${res.stderr}`);
      assertCleanElfExe(exePath);

      const key = Buffer.from('808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9f', 'hex');
      const nonce = Buffer.from('070000004041424344454647', 'hex');
      const pt300 = Buffer.from(Array.from({ length: 300 }, (_, i) => (i * 19 + 7) & 0xff));
      const aad16 = Buffer.from(Array.from({ length: 16 }, (_, i) => (i * 19 + 7) & 0xff));
      const c300 = crypto.createCipheriv('chacha20-poly1305', key, nonce, { authTagLength: 16 });
      c300.setAAD(aad16);
      const s300Ref = Buffer.concat([c300.update(pt300), c300.final(), c300.getAuthTag()]).toString('hex');

      const rfc282Ct =
        'd31a8d34648e60db7b86afbc53ef7ec2a4aded51296e08fea9e2b5a736ee62d6' +
        '3dbea45e8ca9671282fafb69da92728b1a71de0a9e060b2905d6a5b67ecd3b36' +
        '92ddbd7f2d778b8c9803aee328091b58fab324e4fad675945585808b4831d7bc' +
        '3ff4def08e4b7a9de576d26586cec64b6116';
      const rfc282Tag = '1ae10b594f09e26a7e902ecbd0600691';

      assert.deepEqual(res.stdout.trim().split('\n'), [
        // RFC 8439 Sec 2.5.2 Poly1305
        'a8061dc1305136c6c22b8baf0c0127a9',
        // Poly1305 empty msg == otk[16..31]
        '0103808afb0db2fd4abff6af4149f51b',
        // Invalid key length -> 0
        '0',
        // RFC 8439 Sec 2.8.2 Sunscreen ciphertext || tag
        rfc282Ct + rfc282Tag,
        '1',
        // 300B PT + 16B AAD vs Node OpenSSL
        s300Ref,
        '1',
        // All tamper & invalid input rejections
        '1',
        // Zero leaks
        '0',
      ]);
    });

    await t.test('3. s6_kdf: RFC 5869 HKDF-SHA256, RFC 8018/6070 PBKDF2-HMAC-SHA256, RFC 6238 TOTP & 0 leaks', () => {
      const harness = `program
import s6_kdf

extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_len(h: Handle) -> u64
extern fn r6_get8(h: Handle, idx: u64) -> i64
extern fn r6_set8(h: Handle, idx: u64, v: i64) -> i64
extern fn r6_print_str(s: str) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64
${HEX_HELPERS_RUNELLE}

fn make_rep(byte_v: i64, n: u64) -> Handle {
  let h: Handle = r6_alloc(n)
  let mut i: u64 = 0u64
  while i < n {
    r6_set8(h, i, byte_v)
    i = i + 1u64
  }
  return h
}

fn make_range(start_b: u64, n: u64) -> Handle {
  let h: Handle = r6_alloc(n)
  let mut i: u64 = 0u64
  while i < n {
    r6_set8(h, i, i64((start_b + i) & 0xFFu64))
    i = i + 1u64
  }
  return h
}

fn main() -> i64 {
  // === 1. RFC 5869 HKDF-SHA256 Test Cases 1, 2, 3 ===
  // TC1
  let ikm1: Handle = make_rep(0x0bi64, 22u64)
  let salt1_hx: Handle = "000102030405060708090a0b0c"
  let info1_hx: Handle = "f0f1f2f3f4f5f6f7f8f9"
  let salt1: Handle = from_hex(salt1_hx)
  let info1: Handle = from_hex(info1_hx)
  let prk1: Handle = hkdf_extract(salt1, ikm1)
  let okm1: Handle = hkdf_expand(prk1, info1, 42u64)
  let okm1_os: Handle = hkdf_sha256(salt1, ikm1, info1, 42u64)
  print_hex_free(prk1)
  print_hex_free(okm1)
  print_hex_free(okm1_os)
  r6_free(ikm1)
  r6_free(salt1_hx)
  r6_free(info1_hx)
  r6_free(salt1)
  r6_free(info1)

  // TC2 (80-byte IKM, salt > 64B block size, 80-byte info, 82-byte OKM)
  let ikm2: Handle = make_range(0x00u64, 80u64)
  let salt2: Handle = make_range(0x60u64, 80u64)
  let info2: Handle = make_range(0xb0u64, 80u64)
  let prk2: Handle = hkdf_extract(salt2, ikm2)
  let okm2: Handle = hkdf_expand(prk2, info2, 82u64)
  print_hex_free(prk2)
  print_hex_free(okm2)
  r6_free(ikm2)
  r6_free(salt2)
  r6_free(info2)

  // TC3 (empty salt -> 32 zero bytes, empty info, 42-byte OKM)
  let ikm3: Handle = make_rep(0x0bi64, 22u64)
  let emp: Handle = ""
  let prk3: Handle = hkdf_extract(emp, ikm3)
  let okm3: Handle = hkdf_expand(prk3, emp, 42u64)
  let okm0: Handle = hkdf_expand(prk3, emp, 0u64)
  let okm_max: Handle = hkdf_expand(prk3, emp, 8160u64)
  let okm_over: Handle = hkdf_expand(prk3, emp, 8161u64)
  let okm_over_os: Handle = hkdf_sha256(emp, ikm3, emp, 8161u64)
  let hkdf_edge_ok: i64 = if r6_len(okm0) == 0u64 && r6_len(okm_max) == 8160u64 && u64(okm_over) == 0u64 && u64(okm_over_os) == 0u64 { 1i64 } else { 0i64 }
  print_hex_free(prk3)
  print_hex_free(okm3)
  r6_print_i64(hkdf_edge_ok)
  r6_free(okm0)
  r6_free(okm_max)
  r6_free(ikm3)

  // === 2. RFC 8018 / RFC 6070-adapted PBKDF2-HMAC-SHA256 ===
  let pw: Handle = "password"
  let slt: Handle = "salt"
  print_hex_free(pbkdf2_sha256(pw, slt, 1u64, 32u64))
  print_hex_free(pbkdf2_sha256(pw, slt, 2u64, 32u64))
  print_hex_free(pbkdf2_sha256(pw, slt, 4096u64, 32u64))

  let pw_long: Handle = "passwordPASSWORDpassword"
  let slt_long: Handle = "saltSALTsaltSALTsaltSALTsaltSALTsalt"
  print_hex_free(pbkdf2_sha256(pw_long, slt_long, 4096u64, 40u64))

  // Embedded NUL bytes: "pass\\0word" / "sa\\0lt"
  let pw_nul: Handle = "pass\\0word"
  let slt_nul: Handle = "sa\\0lt"
  print_hex_free(pbkdf2_sha256(pw_nul, slt_nul, 4096u64, 16u64))

  // Long password (> 64 bytes)
  let pw80: Handle = make_rep(0x70i64, 80u64)
  print_hex_free(pbkdf2_sha256(pw80, slt, 100u64, 32u64))

  // PBKDF2 edge cases: iterations == 0 -> null, dk_len == 0 -> empty Handle
  let pb_bad: Handle = pbkdf2_sha256(pw, slt, 0u64, 32u64)
  let pb_zero: Handle = pbkdf2_sha256(pw, slt, 1u64, 0u64)
  let pb_edge_ok: i64 = if u64(pb_bad) == 0u64 && r6_len(pb_zero) == 0u64 { 1i64 } else { 0i64 }
  r6_print_i64(pb_edge_ok)
  r6_free(pb_zero)
  r6_free(pw)
  r6_free(slt)
  r6_free(pw_long)
  r6_free(slt_long)
  r6_free(pw_nul)
  r6_free(slt_nul)
  r6_free(pw80)

  // === 3. RFC 6238 Appendix B TOTP-SHA256 (all 6 official test vectors) ===
  let totp_key: Handle = "12345678901234567890123456789012"
  r6_print_i64(totp_sha256(totp_key, 59u64, 30u64, 8u64))
  r6_print_i64(totp_sha256(totp_key, 1111111109u64, 30u64, 8u64))
  r6_print_i64(totp_sha256(totp_key, 1111111111u64, 30u64, 8u64))
  r6_print_i64(totp_sha256(totp_key, 1234567890u64, 30u64, 8u64))
  r6_print_i64(totp_sha256(totp_key, 2000000000u64, 30u64, 8u64))
  r6_print_i64(totp_sha256(totp_key, 20000000000u64, 30u64, 8u64))

  // 6-digit TOTP, HOTP direct parity, invalid parameter rejection
  let t6: i64 = totp_sha256(totp_key, 59u64, 30u64, 6u64)
  let h8: i64 = hotp_sha256(totp_key, 1u64, 8u64)
  let otp_edge_ok: i64 = if t6 == 119246i64 && h8 == 46119246i64 && totp_sha256(totp_key, 59u64, 0u64, 8u64) == -1i64 && totp_sha256(totp_key, 59u64, 30u64, 0u64) == -1i64 && totp_sha256(totp_key, 59u64, 30u64, 10u64) == -1i64 && hotp_sha256(totp_key, 0u64, 0u64) == -1i64 { 1i64 } else { 0i64 }
  r6_print_i64(otp_edge_ok)
  r6_free(totp_key)
  r6_free(emp)

  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res, exePath } = compileAndRun(rc6, rt6Obj, tmp, 'test_s6_kdf', harness, [built.kdf.obj], [built.kdf.rmi]);
      assert.equal(res.status, 0, `test_s6_kdf failed (${res.status}): ${res.stderr}`);
      assertCleanElfExe(exePath);

      const pw80Ref = crypto.pbkdf2Sync(Buffer.alloc(80, 0x70), 'salt', 100, 32, 'sha256').toString('hex');

      assert.deepEqual(res.stdout.trim().split('\n'), [
        // RFC 5869 TC1 PRK, OKM, one-shot OKM
        '077709362c2e32df0ddc3f0dc47bba6390b6c73bb50f9c3122ec844ad7c2b3e5',
        '3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865',
        '3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865',
        // RFC 5869 TC2 PRK, OKM
        '06a6b88c5853361a06104c9ceb35b45cef760014904671014a193f40c15fc244',
        'b11e398dc80327a1c8e7f78c596a49344f012eda2d4efad8a050cc4c19afa97c59045a99cac7827271cb41c65e590e09da3275600c2f09b8367793a9aca3db71cc30c58179ec3e87c14c01d5c1f3434f1d87',
        // RFC 5869 TC3 PRK, OKM, edge check
        '19ef24a32c717b167f33a91d6f648bdf96596776afdb6377ac434c1c293ccb04',
        '8da4e775a563c18f715f802a063c5a31b8a11f5c5ee1879ec3454e5f3c738d2d9d201395faa4b61a96c8',
        '1',
        // PBKDF2-HMAC-SHA256 vectors (c=1, c=2, c=4096, 40B multi-block, NUL bytes, 80B pw, edges)
        '120fb6cffcf8b32c43e7225256c4f837a86548c92ccc35480805987cb70be17b',
        'ae4d0c95af6b46d32d0adff928f06dd02a303f8ef3c251dfd6e2d85a95474c43',
        'c5e478d59288c841aa530db6845c4c8d962893a001ce4e11a4963873aa98134a',
        '348c89dbcbd32b2f32d814b8116e84cf2b17347ebc1800181c4e2a1fb8dd53e1c635518c7dac47e9',
        '89b69d0516f829893c696226650a8687',
        pw80Ref,
        '1',
        // RFC 6238 Appendix B TOTP-SHA256 (all 6 vectors + edges)
        '46119246',
        '68084774',
        '67062674',
        '91819424',
        '90698825',
        '77737706',
        '1',
        // Zero leaks
        '0',
      ]);
    });

    await t.test('4. s6_blake3: Official BLAKE3-256 single-chunk & multi-chunk Merkle vectors, XOF, keyed MAC, derive_key & 0 leaks', () => {
      const harness = `program
import s6_blake3

extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_len(h: Handle) -> u64
extern fn r6_get8(h: Handle, idx: u64) -> i64
extern fn r6_set8(h: Handle, idx: u64, v: i64) -> i64
extern fn r6_print_str(s: str) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64
${HEX_HELPERS_RUNELLE}

fn make_b3_pat(n: u64) -> Handle {
  let h: Handle = r6_alloc(n)
  let mut i: u64 = 0u64
  while i < n {
    r6_set8(h, i, i64(i % 251u64))
    i = i + 1u64
  }
  return h
}

fn print_b3_pat(n: u64) -> i64 {
  let p: Handle = make_b3_pat(n)
  print_hex_free(blake3(p))
  r6_free(p)
  return 0i64
}

fn main() -> i64 {
  // === 1. Official BLAKE3-256 vectors (empty, abc, single-chunk & multi-chunk Merkle boundaries) ===
  let emp: Handle = ""
  let abc: Handle = "abc"
  print_hex_free(blake3(emp))
  print_hex_free(blake3(abc))

  print_b3_pat(1u64)
  print_b3_pat(64u64)
  print_b3_pat(65u64)
  print_b3_pat(1024u64)
  print_b3_pat(1025u64)
  print_b3_pat(2048u64)
  print_b3_pat(2049u64)
  print_b3_pat(3072u64)
  print_b3_pat(10240u64)
  print_b3_pat(102400u64)

  // === 2. Official BLAKE3 XOF (131 bytes spanning 3 root output blocks) & 0-len XOF ===
  print_hex_free(blake3_xof(emp, 131u64))
  let xof0: Handle = blake3_xof(emp, 0u64)
  r6_print_u64(r6_len(xof0))
  r6_free(xof0)

  // === 3. Official BLAKE3 keyed hash mode (empty + 1025B multi-chunk + bad key len) ===
  let b3_key: Handle = "whats the Elvish word for friend"
  let p1025: Handle = make_b3_pat(1025u64)
  print_hex_free(blake3_keyed(b3_key, emp))
  print_hex_free(blake3_keyed(b3_key, p1025))
  let bad_k: Handle = r6_alloc(16u64)
  r6_print_u64(u64(blake3_keyed(bad_k, emp)))
  r6_free(bad_k)
  r6_free(b3_key)

  // === 4. Official BLAKE3 derive_key mode (empty + 1025B multi-chunk) ===
  let b3_ctx: Handle = "BLAKE3 2019-12-27 16:13:59 example context (not the test vector one)"
  print_hex_free(blake3_derive_key(b3_ctx, emp))
  print_hex_free(blake3_derive_key(b3_ctx, p1025))
  r6_free(b3_ctx)
  r6_free(p1025)
  r6_free(emp)
  r6_free(abc)

  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res, exePath } = compileAndRun(rc6, rt6Obj, tmp, 'test_s6_blake3', harness, [built.blake3.obj], [built.blake3.rmi]);
      assert.equal(res.status, 0, `test_s6_blake3 failed (${res.status}): ${res.stderr}`);
      assertCleanElfExe(exePath);

      assert.deepEqual(res.stdout.trim().split('\n'), [
        // Official BLAKE3-256 test_vectors.json hashes
        'af1349b9f5f9a1a6a0404dea36dcc9499bcb25c9adc112b7cc9a93cae41f3262', // empty
        '6437b3ac38465133ffb63b75273a8db548c558465d79db03fd359c6cd5bd9d85', // "abc"
        '2d3adedff11b61f14c886e35afa036736dcd87a74d27b5c1510225d0f592e213', // 1B
        '4eed7141ea4a5cd4b788606bd23f46e212af9cacebacdc7d1f4c6dc7f2511b98', // 64B
        'de1e5fa0be70df6d2be8fffd0e99ceaa8eb6e8c93a63f2d8d1c30ecb6b263dee', // 65B
        '42214739f095a406f3fc83deb889744ac00df831c10daa55189b5d121c855af7', // 1024B (1 chunk)
        'd00278ae47eb27b34faecf67b4fe263f82d5412916c1ffd97c8cb7fb814b8444', // 1025B (2 chunks)
        'e776b6028c7cd22a4d0ba182a8bf62205d2ef576467e838ed6f2529b85fba24a', // 2048B (2 full chunks)
        '5f4d72f40d7a5f82b15ca2b2e44b1de3c2ef86c426c95c1af0b6879522563030', // 2049B (3 chunks)
        'b98cb0ff3623be03326b373de6b9095218513e64f1ee2edd2525c7ad1e5cffd2', // 3072B (3 full chunks)
        'dccc225642830d32489c56d1e65478fb790324dc9ebbcc0de9aaa64944e6fe7e', // 10240B (10 chunks)
        'bc3e3d41a1146b069abffad3c0d44860cf664390afce4d9661f7902e7943e085', // 102400B (100 chunks)
        // Official 131-byte XOF on ""
        'af1349b9f5f9a1a6a0404dea36dcc9499bcb25c9adc112b7cc9a93cae41f3262e00f03e7b69af26b7faaf09fcd333050338ddfe085b8cc869ca98b206c08243a26f5487789e8f660afe6c99ef9e0c52b92e7393024a80459cf91f476f9ffdbda7001c22e159b402631f277ca96f2defdf1078282314e763699a31c5363165421cce14d',
        '0',
        // Official keyed_hash on "" and 1025B + invalid key len
        '92b2b75604ed3c761f9d6f62392c8a9227ad0ea3f09573e783f1498a4ed60d26',
        '357dc55de0c7e382c900fd6e320acc04146be01db6a8ce7210b7189bd664ea69',
        '0',
        // Official derive_key on "" and 1025B
        '19c734cf9830673d2e4dadba799a4471b68c602159144346e89621f358255b04',
        '98d5e5727efc1ceb59cad0447ae9cfa4836c65491748e7870d5ff324a8d21e25',
        // Zero leaks
        '0',
      ]);
    });

    await t.test('5. Combined 4-module link (s6_aead + s6_kdf + s6_blake3 + s6_crypto): zero symbol collisions, full protocol & 0 leaks', () => {
      const cryptoObj = path.join(tmp, 'crypto.o');
      const cryptoRmi = path.join(tmp, 'crypto.rmi');
      mustRunRc6(rc6, [path.join(STDLIB_S6_DIR, 'crypto.runelle'), '--lib', '--emit-rmi', cryptoRmi, '-o', cryptoObj]);

      const harness = `program
import s6_aead
import s6_kdf
import s6_blake3
import s6_crypto

extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_len(h: Handle) -> u64
extern fn r6_get8(h: Handle, idx: u64) -> i64
extern fn r6_set8(h: Handle, idx: u64, v: i64) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn main() -> i64 {
  // 1. Password -> PBKDF2 master secret -> HKDF subkeys (32B AEAD key + 12B nonce + 32B TOTP key)
  let pass: Handle = "runelle-2.0-passphrase"
  let salt: Handle = "runelle-vault-salt-v1"
  let master: Handle = pbkdf2_sha256(pass, salt, 256u64, 32u64)

  let info_k: Handle = "aead-enc-key"
  let info_n: Handle = "aead-nonce"
  let info_t: Handle = "totp-seed"
  let aead_key: Handle = hkdf_sha256(salt, master, info_k, 32u64)
  let aead_nonce: Handle = hkdf_sha256(salt, master, info_n, 12u64)
  let totp_seed: Handle = hkdf_sha256(salt, master, info_t, 32u64)

  // 2. Context-bound AAD via BLAKE3 derive_key
  let ctx: Handle = "runelle 2027 vault record aad"
  let rec_id: Handle = "record-0001"
  let aad: Handle = blake3_derive_key(ctx, rec_id)

  // 3. Seal sensitive payload with ChaCha20-Poly1305 AEAD, base64 encode for transport, BLAKE3 digest
  let msg: Handle = "Confidential Stage-6 Vault Record: deterministic, memory-safe, zero-dependency."
  let sealed: Handle = aead_seal(aead_key, aead_nonce, aad, msg)
  let wire_b64: Handle = base64_encode(sealed)
  let digest1: Handle = blake3(wire_b64)

  // 4. Receiver: verify BLAKE3 integrity, decode Base64, verify TOTP window, open AEAD
  let rx_sealed: Handle = base64_decode(wire_b64)
  let digest2: Handle = blake3(wire_b64)
  let b3_ok: i64 = ct_eq(digest1, digest2)

  let otp1: i64 = totp_sha256(totp_seed, 1798790400u64, 30u64, 6u64)
  let otp2: i64 = totp_sha256(totp_seed, 1798790429u64, 30u64, 6u64)
  let otp3: i64 = totp_sha256(totp_seed, 1798790430u64, 30u64, 6u64)
  let totp_ok: i64 = if otp1 >= 0i64 && otp1 < 1000000i64 && otp1 == otp2 && otp1 != otp3 { 1i64 } else { 0i64 }

  let rx_msg: Handle = aead_open(aead_key, aead_nonce, aad, rx_sealed)
  let open_ok: i64 = if u64(rx_msg) != 0u64 && aead_ct_eq(msg, rx_msg) == 1i64 && ct_eq(msg, rx_msg) == 1i64 { 1i64 } else { 0i64 }

  // 5. Flip 1 bit of wire ciphertext and verify AEAD rejection
  r6_set8(rx_sealed, 10u64, r6_get8(rx_sealed, 10u64) ^ 1i64)
  let bad_open: Handle = aead_open(aead_key, aead_nonce, aad, rx_sealed)
  let tamper_ok: i64 = if u64(bad_open) == 0u64 { 1i64 } else { 0i64 }

  r6_free(pass)
  r6_free(salt)
  r6_free(master)
  r6_free(info_k)
  r6_free(info_n)
  r6_free(info_t)
  r6_free(aead_key)
  r6_free(aead_nonce)
  r6_free(totp_seed)
  r6_free(ctx)
  r6_free(rec_id)
  r6_free(aad)
  r6_free(msg)
  r6_free(sealed)
  r6_free(wire_b64)
  r6_free(digest1)
  r6_free(digest2)
  r6_free(rx_sealed)
  if u64(rx_msg) != 0u64 { r6_free(rx_msg) }

  r6_print_i64(b3_ok)
  r6_print_i64(totp_ok)
  r6_print_i64(open_ok)
  r6_print_i64(tamper_ok)
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res, exePath } = compileAndRun(
        rc6,
        rt6Obj,
        tmp,
        'test_s6_modern_crypto_combined',
        harness,
        [built.aead.obj, built.kdf.obj, built.blake3.obj, cryptoObj],
        [built.aead.rmi, built.kdf.rmi, built.blake3.rmi, cryptoRmi]
      );
      assert.equal(res.status, 0, `test_s6_modern_crypto_combined failed (${res.status}): ${res.stderr}`);
      assertCleanElfExe(exePath);

      assert.deepEqual(res.stdout.trim().split('\n'), [
        '1', // BLAKE3 digest match
        '1', // TOTP 30s window invariant
        '1', // AEAD open + ct_eq verified
        '1', // 1-bit tamper rejected
        '0', // zero live handles
      ]);
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
