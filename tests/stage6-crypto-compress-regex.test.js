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

function jsCrc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let b = 0; b < 8; b++) {
      crc = (crc & 1) ? ((crc >>> 1) ^ 0xedb88320) : (crc >>> 1);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function jsAdler32(buf) {
  let s1 = 1;
  let s2 = 0;
  for (let i = 0; i < buf.length; i++) {
    s1 = (s1 + buf[i]) % 65521;
    s2 = (s2 + s1) % 65521;
  }
  return (((s2 << 16) | s1) >>> 0);
}

function makePatternBuf(len) {
  const out = Buffer.alloc(len);
  for (let i = 0; i < len; i++) {
    out[i] = (i * 37 + 13) & 0xff;
  }
  return out;
}

test('Stage-6 Stdlib: s6_crypto (SHA-256/HMAC/ChaCha20/Hex/Base64/ct_eq), s6_compress (CRC32/Adler32/LZ), s6_regex (Thompson NFA + ReDoS immunity)', { skip: SKIP, timeout: 240000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s6-ccr-'));
  try {
    const { rc6, rt6Obj } = ensureToolchain(tmp);

    const mods = [
      { key: 'crypto', modName: 's6_crypto', src: path.join(STDLIB_S6_DIR, 'crypto.runelle') },
      { key: 'compress', modName: 's6_compress', src: path.join(STDLIB_S6_DIR, 'compress.runelle') },
      { key: 'regex', modName: 's6_regex', src: path.join(STDLIB_S6_DIR, 'regex.runelle') },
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

        // Cross-target verification across Win64 COFF, ARM64 ELF, and ARM64 Mach-O
        const winObj = path.join(tmp, `${m.key}.win64.obj`);
        const arm64Elf = path.join(tmp, `${m.key}.arm64.o`);
        const arm64Macho = path.join(tmp, `${m.key}.macho.o`);
        mustRunRc6(rc6, [m.src, '--lib', '--target', 'win64-coff', '-o', winObj]);
        mustRunRc6(rc6, [m.src, '--lib', '--target', 'arm64-elf', '-o', arm64Elf]);
        mustRunRc6(rc6, [m.src, '--lib', '--target', 'arm64-macho', '-o', arm64Macho]);

        const winBuf = fs.readFileSync(winObj);
        const elfBuf = fs.readFileSync(arm64Elf);
        const machoBuf = fs.readFileSync(arm64Macho);
        assert.equal(winBuf.readUInt16LE(0), 0x8664, `${m.key} win64-coff machine must be AMD64 (0x8664)`);
        assert.equal(elfBuf.subarray(0, 4).toString('latin1'), '\x7fELF', `${m.key} arm64-elf magic`);
        assert.equal(elfBuf.readUInt16LE(18), 183, `${m.key} arm64-elf e_machine must be EM_AARCH64 (183)`);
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

      // Verify exact exported ABI signatures in emitted .rmi files
      assert.match(built.crypto.rmiText, /^FN sha256 1 Handle -> Handle$/m);
      assert.match(built.crypto.rmiText, /^FN hmac_sha256 2 Handle Handle -> Handle$/m);
      assert.match(built.crypto.rmiText, /^FN chacha20_xor 4 Handle Handle u64 Handle -> Handle$/m);
      assert.match(built.crypto.rmiText, /^FN ct_eq 2 Handle Handle -> i64$/m);
      assert.match(built.crypto.rmiText, /^FN hex_encode 1 Handle -> Handle$/m);
      assert.match(built.crypto.rmiText, /^FN hex_decode 1 Handle -> Handle$/m);
      assert.match(built.crypto.rmiText, /^FN base64_encode 1 Handle -> Handle$/m);
      assert.match(built.crypto.rmiText, /^FN base64_decode 1 Handle -> Handle$/m);

      assert.match(built.compress.rmiText, /^FN crc32 1 Handle -> u64$/m);
      assert.match(built.compress.rmiText, /^FN adler32 1 Handle -> u64$/m);
      assert.match(built.compress.rmiText, /^FN lz_compress 1 Handle -> Handle$/m);
      assert.match(built.compress.rmiText, /^FN lz_decompress 1 Handle -> Handle$/m);

      assert.match(built.regex.rmiText, /^FN regex_compile 1 Handle -> Handle$/m);
      assert.match(built.regex.rmiText, /^FN regex_free 1 Handle -> i64$/m);
      assert.match(built.regex.rmiText, /^FN regex_is_match 2 Handle Handle -> i64$/m);
      assert.match(built.regex.rmiText, /^FN regex_find_start 2 Handle Handle -> i64$/m);
      assert.match(built.regex.rmiText, /^FN regex_find_end 3 Handle Handle i64 -> i64$/m);
    });

    await t.test('2. s6_crypto: NIST SHA-256, RFC 4231 HMAC-SHA256, RFC 8439 ChaCha20, Hex/Base64, ct_eq & 0 leaks', () => {
      const harness = `program
import s6_crypto

extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_len(h: Handle) -> u64
extern fn r6_get8(h: Handle, idx: u64) -> i64
extern fn r6_set8(h: Handle, idx: u64, v: i64) -> i64
extern fn r6_print_str(s: str) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn make_rep(byte_v: i64, n: u64) -> Handle {
  let h: Handle = r6_alloc(n)
  let mut i: u64 = 0u64
  while i < n {
    r6_set8(h, i, byte_v)
    i = i + 1u64
  }
  return h
}

fn make_seq(n: u64) -> Handle {
  let h: Handle = r6_alloc(n)
  let mut i: u64 = 0u64
  while i < n {
    r6_set8(h, i, i64(i & 0xFFu64))
    i = i + 1u64
  }
  return h
}

fn print_sha256_hex(msg: Handle) -> i64 {
  let d: Handle = sha256(msg)
  let hx: Handle = hex_encode(d)
  r6_print_str(hx)
  r6_free(hx)
  r6_free(d)
  return 0i64
}

fn print_hmac_hex(key: Handle, msg: Handle) -> i64 {
  let mac: Handle = hmac_sha256(key, msg)
  let hx: Handle = hex_encode(mac)
  r6_print_str(hx)
  r6_free(hx)
  r6_free(mac)
  return 0i64
}

fn main() -> i64 {
  // === 1. NIST FIPS 180-4 SHA-256 test vectors ===
  let s_empty: Handle = ""
  let s_abc: Handle = "abc"
  let s_56: Handle = "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"
  let s_112: Handle = "abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu"
  let s_55a: Handle = make_rep(97i64, 55u64)
  let s_63a: Handle = make_rep(97i64, 63u64)
  let s_64a: Handle = make_rep(97i64, 64u64)
  let s_65a: Handle = make_rep(97i64, 65u64)
  let s_1ma: Handle = make_rep(97i64, 1000000u64)

  print_sha256_hex(s_empty)
  print_sha256_hex(s_abc)
  print_sha256_hex(s_56)
  print_sha256_hex(s_112)
  print_sha256_hex(s_55a)
  print_sha256_hex(s_63a)
  print_sha256_hex(s_64a)
  print_sha256_hex(s_65a)
  print_sha256_hex(s_1ma)

  r6_free(s_empty)
  r6_free(s_abc)
  r6_free(s_56)
  r6_free(s_112)
  r6_free(s_55a)
  r6_free(s_63a)
  r6_free(s_64a)
  r6_free(s_65a)
  r6_free(s_1ma)

  // === 2. RFC 4231 HMAC-SHA256 test vectors (TC 1, 2, 3, 4, 6, 7 + empty) ===
  let k1: Handle = make_rep(0x0bi64, 20u64)
  let m1: Handle = "Hi There"
  print_hmac_hex(k1, m1)
  r6_free(k1)
  r6_free(m1)

  let k2: Handle = "Jefe"
  let m2: Handle = "what do ya want for nothing?"
  print_hmac_hex(k2, m2)
  r6_free(k2)
  r6_free(m2)

  let k3: Handle = make_rep(0xaai64, 20u64)
  let m3: Handle = make_rep(0xddi64, 50u64)
  print_hmac_hex(k3, m3)
  r6_free(k3)
  r6_free(m3)

  let k4_hx: Handle = "0102030405060708090a0b0c0d0e0f10111213141516171819"
  let k4: Handle = hex_decode(k4_hx)
  let m4: Handle = make_rep(0xcdi64, 50u64)
  print_hmac_hex(k4, m4)
  r6_free(k4_hx)
  r6_free(k4)
  r6_free(m4)

  let k6: Handle = make_rep(0xaai64, 131u64)
  let m6: Handle = "Test Using Larger Than Block-Size Key - Hash Key First"
  print_hmac_hex(k6, m6)
  let m7: Handle = "This is a test using a larger than block-size key and a larger than block-size data. The key needs to be hashed before being used by the HMAC algorithm."
  print_hmac_hex(k6, m7)
  r6_free(k6)
  r6_free(m6)
  r6_free(m7)

  let ke: Handle = ""
  let me: Handle = ""
  print_hmac_hex(ke, me)
  r6_free(ke)
  r6_free(me)

  // === 3. RFC 8439 ChaCha20 test vectors ===
  let cc_key: Handle = make_seq(32u64)

  // Section 2.3.2 block keystream
  let n232_hx: Handle = "000000090000004a00000000"
  let n232: Handle = hex_decode(n232_hx)
  let z64: Handle = make_rep(0i64, 64u64)
  let ks232: Handle = chacha20_xor(cc_key, n232, 1u64, z64)
  let ks232_hx: Handle = hex_encode(ks232)
  r6_print_str(ks232_hx)
  r6_free(n232_hx)
  r6_free(n232)
  r6_free(z64)
  r6_free(ks232)
  r6_free(ks232_hx)

  // Section 2.4.2 Sunscreen encryption & decryption round-trip
  let n242_hx: Handle = "000000000000004a00000000"
  let n242: Handle = hex_decode(n242_hx)
  let pt242: Handle = "Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it."
  let ct242: Handle = chacha20_xor(cc_key, n242, 1u64, pt242)
  let ct242_hx: Handle = hex_encode(ct242)
  r6_print_str(ct242_hx)
  let dec242: Handle = chacha20_xor(cc_key, n242, 1u64, ct242)
  r6_print_i64(ct_eq(pt242, dec242))
  r6_free(pt242)
  r6_free(ct242)
  r6_free(ct242_hx)
  r6_free(dec242)

  // Multi-block 256-byte ChaCha20 with counter = 7
  let seq256: Handle = make_seq(256u64)
  let ct256: Handle = chacha20_xor(cc_key, n242, 7u64, seq256)
  let ct256_sha: Handle = sha256(ct256)
  let ct256_sha_hx: Handle = hex_encode(ct256_sha)
  r6_print_str(ct256_sha_hx)
  let dec256: Handle = chacha20_xor(cc_key, n242, 7u64, ct256)
  r6_print_i64(ct_eq(seq256, dec256))
  r6_free(ct256)
  r6_free(ct256_sha)
  r6_free(ct256_sha_hx)
  r6_free(dec256)

  // Empty data + invalid key/nonce length rejection
  let empty_cc: Handle = ""
  let cc_empty_out: Handle = chacha20_xor(cc_key, n242, 0u64, empty_cc)
  let bad_key: Handle = make_rep(1i64, 16u64)
  let bad_nonce: Handle = make_rep(2i64, 8u64)
  let bad_cc1: Handle = chacha20_xor(bad_key, n242, 0u64, seq256)
  let bad_cc2: Handle = chacha20_xor(cc_key, bad_nonce, 0u64, seq256)
  let cc_edge_ok: i64 = if r6_len(cc_empty_out) == 0u64 && u64(bad_cc1) == 0u64 && u64(bad_cc2) == 0u64 { 1i64 } else { 0i64 }
  r6_print_i64(cc_edge_ok)
  r6_free(empty_cc)
  r6_free(cc_empty_out)
  r6_free(bad_key)
  r6_free(bad_nonce)
  r6_free(n242_hx)
  r6_free(n242)
  r6_free(cc_key)

  // === 4. Hex encode / decode ===
  let hx_all: Handle = hex_encode(seq256)
  let dec_all: Handle = hex_decode(hx_all)
  let mixed_hx: Handle = "DeAdBeEf09aF"
  let mixed_dec: Handle = hex_decode(mixed_hx)
  let mixed_re: Handle = hex_encode(mixed_dec)
  let mixed_exp: Handle = "deadbeef09af"
  let odd_hx: Handle = "abc"
  let bad_hx1: Handle = "zz"
  let bad_hx2: Handle = "0g12"
  let hex_ok: i64 = if r6_len(hx_all) == 512u64 && ct_eq(seq256, dec_all) == 1i64 && ct_eq(mixed_re, mixed_exp) == 1i64 && u64(hex_decode(odd_hx)) == 0u64 && u64(hex_decode(bad_hx1)) == 0u64 && u64(hex_decode(bad_hx2)) == 0u64 { 1i64 } else { 0i64 }
  r6_print_i64(hex_ok)
  r6_free(hx_all)
  r6_free(dec_all)
  r6_free(mixed_hx)
  r6_free(mixed_dec)
  r6_free(mixed_re)
  r6_free(mixed_exp)
  r6_free(odd_hx)
  r6_free(bad_hx1)
  r6_free(bad_hx2)

  // === 5. RFC 4648 Base64 vectors, binary round-trip & strict rejection ===
  let b64_0: Handle = ""
  let b64_1: Handle = "f"
  let b64_2: Handle = "fo"
  let b64_3: Handle = "foo"
  let b64_4: Handle = "foob"
  let b64_5: Handle = "fooba"
  let b64_6: Handle = "foobar"

  let e0: Handle = base64_encode(b64_0)
  let e1: Handle = base64_encode(b64_1)
  let e2: Handle = base64_encode(b64_2)
  let e3: Handle = base64_encode(b64_3)
  let e4: Handle = base64_encode(b64_4)
  let e5: Handle = base64_encode(b64_5)
  let e6: Handle = base64_encode(b64_6)

  r6_print_u64(r6_len(e0))
  r6_print_str(e1)
  r6_print_str(e2)
  r6_print_str(e3)
  r6_print_str(e4)
  r6_print_str(e5)
  r6_print_str(e6)

  let d0: Handle = base64_decode(e0)
  let d1: Handle = base64_decode(e1)
  let d2: Handle = base64_decode(e2)
  let d3: Handle = base64_decode(e3)
  let d4: Handle = base64_decode(e4)
  let d5: Handle = base64_decode(e5)
  let d6: Handle = base64_decode(e6)
  let b64_all_e: Handle = base64_encode(seq256)
  let b64_all_d: Handle = base64_decode(b64_all_e)

  let b64_rt_ok: i64 = if ct_eq(b64_0, d0) == 1i64 && ct_eq(b64_1, d1) == 1i64 && ct_eq(b64_2, d2) == 1i64 && ct_eq(b64_3, d3) == 1i64 && ct_eq(b64_4, d4) == 1i64 && ct_eq(b64_5, d5) == 1i64 && ct_eq(b64_6, d6) == 1i64 && ct_eq(seq256, b64_all_d) == 1i64 { 1i64 } else { 0i64 }
  r6_print_i64(b64_rt_ok)

  r6_free(b64_0)
  r6_free(b64_1)
  r6_free(b64_2)
  r6_free(b64_3)
  r6_free(b64_4)
  r6_free(b64_5)
  r6_free(b64_6)
  r6_free(e0)
  r6_free(e1)
  r6_free(e2)
  r6_free(e3)
  r6_free(e4)
  r6_free(e5)
  r6_free(e6)
  r6_free(d0)
  r6_free(d1)
  r6_free(d2)
  r6_free(d3)
  r6_free(d4)
  r6_free(d5)
  r6_free(d6)
  r6_free(b64_all_e)
  r6_free(b64_all_d)
  r6_free(seq256)

  let bad_b1: Handle = "abc"
  let bad_b2: Handle = "ab$d"
  let bad_b3: Handle = "===="
  let bad_b4: Handle = "A==="
  let bad_b5: Handle = "AB=C"
  let bad_b6: Handle = "Zg==AAAA"
  let bad_b7: Handle = "AB=="
  let bad_b8: Handle = "AAB="
  let b64_rej_ok: i64 = if u64(base64_decode(bad_b1)) == 0u64 && u64(base64_decode(bad_b2)) == 0u64 && u64(base64_decode(bad_b3)) == 0u64 && u64(base64_decode(bad_b4)) == 0u64 && u64(base64_decode(bad_b5)) == 0u64 && u64(base64_decode(bad_b6)) == 0u64 && u64(base64_decode(bad_b7)) == 0u64 && u64(base64_decode(bad_b8)) == 0u64 { 1i64 } else { 0i64 }
  r6_print_i64(b64_rej_ok)
  r6_free(bad_b1)
  r6_free(bad_b2)
  r6_free(bad_b3)
  r6_free(bad_b4)
  r6_free(bad_b5)
  r6_free(bad_b6)
  r6_free(bad_b7)
  r6_free(bad_b8)

  // === 6. ct_eq edge cases ===
  let c_e1: Handle = ""
  let c_e2: Handle = ""
  let c_a: Handle = "secret-token-0123456789"
  let c_b: Handle = "secret-token-0123456789"
  let c_f: Handle = "Xecret-token-0123456789"
  let c_m: Handle = "secret-tXken-0123456789"
  let c_l: Handle = "secret-token-012345678X"
  let c_s: Handle = "secret-token-012345678"
  let ct_ok: i64 = if ct_eq(c_e1, c_e2) == 1i64 && ct_eq(c_a, c_b) == 1i64 && ct_eq(c_a, c_f) == 0i64 && ct_eq(c_a, c_m) == 0i64 && ct_eq(c_a, c_l) == 0i64 && ct_eq(c_a, c_s) == 0i64 { 1i64 } else { 0i64 }
  r6_print_i64(ct_ok)
  r6_free(c_e1)
  r6_free(c_e2)
  r6_free(c_a)
  r6_free(c_b)
  r6_free(c_f)
  r6_free(c_m)
  r6_free(c_l)
  r6_free(c_s)

  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res, exePath } = compileAndRun(rc6, rt6Obj, tmp, 'test_s6_crypto', harness, [built.crypto.obj], [built.crypto.rmi]);
      assert.equal(res.status, 0, `test_s6_crypto failed (${res.status}): ${res.stderr}`);
      assertCleanElfExe(exePath);

      const key32 = Buffer.from(Array.from({ length: 32 }, (_, i) => i));
      const seq256 = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
      const iv7 = Buffer.concat([Buffer.from([7, 0, 0, 0]), Buffer.from('000000000000004a00000000', 'hex')]);
      const ct256Ref = crypto.createCipheriv('chacha20', key32, iv7).update(seq256);
      const ct256ShaRef = crypto.createHash('sha256').update(ct256Ref).digest('hex');
      const hmacEmptyRef = crypto.createHmac('sha256', '').update('').digest('hex');

      assert.deepEqual(res.stdout.trim().split('\n'), [
        // NIST SHA-256 vectors
        'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
        'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
        '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
        'cf5b16a778af8380036ce59e7b0492370b249b11e8f07a51afac45037afee9d1',
        '9f4390f8d30c2dd92ec9f095b65e2b9ae9b0a925a5258e241c9f1e910f734318',
        '7d3e74a05d7db15bce4ad9ec0658ea98e3f06eeecf16b4c6fff2da457ddc2f34',
        'ffe054fe7ae0cb6dc65c3af9b61d5209f439851db43d0ba5997337df154668eb',
        '635361c48bb9eab14198e76ea8ab7f1a41685d6ad62aa9146d301d4f17eb0ae0',
        'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0',
        // RFC 4231 HMAC-SHA256 TC 1, 2, 3, 4, 6, 7 + empty
        'b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7',
        '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843',
        '773ea91e36800e46854db8ebd09181a72959098b3ef8c122d9635514ced565fe',
        '82558a389a443c0ea4cc819899f2083a85f0faa3e578f8077a2e3ff46729665b',
        '60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54',
        '9b09ffa71b942fcb27635fbcd5b0e944bfdc63644f0713938a7f51535c3a35e2',
        hmacEmptyRef,
        // RFC 8439 ChaCha20 Sec 2.3.2 & 2.4.2 + multi-block counter=7 + edges
        '10f1e7e4d13b5915500fdd1fa32071c4c7d1f4c733c068030422aa9ac3d46c4ed2826446079faa0914c2d705d98b02a2b5129cd1de164eb9cbd083e8a2503c4e',
        '6e2e359a2568f98041ba0728dd0d6981e97e7aec1d4360c20a27afccfd9fae0bf91b65c5524733ab8f593dabcd62b3571639d624e65152ab8f530c359f0861d807ca0dbf500d6a6156a38e088a22b65e52bc514d16ccf806818ce91ab77937365af90bbf74a35be6b40b8eedf2785e42874d',
        '1',
        ct256ShaRef,
        '1',
        '1',
        // Hex
        '1',
        // RFC 4648 Base64 vectors + roundtrip + strict invalid rejection
        '0',
        'Zg==',
        'Zm8=',
        'Zm9v',
        'Zm9vYg==',
        'Zm9vYmE=',
        'Zm9vYmFy',
        '1',
        '1',
        // ct_eq
        '1',
        // zero live handles
        '0',
      ]);
    });

    await t.test('3. s6_compress: CRC32, Adler32, LZ compress/decompress + corruption rejection & 0 leaks', () => {
      const harness = `program
import s6_compress

extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_len(h: Handle) -> u64
extern fn r6_get8(h: Handle, idx: u64) -> i64
extern fn r6_set8(h: Handle, idx: u64, v: i64) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn buf_eq(a: Handle, b: Handle) -> i64 {
  let na: u64 = r6_len(a)
  if na != r6_len(b) { return 0i64 }
  let mut i: u64 = 0u64
  while i < na {
    if r6_get8(a, i) != r6_get8(b, i) { return 0i64 }
    i = i + 1u64
  }
  return 1i64
}

fn clone_buf(src: Handle) -> Handle {
  let n: u64 = r6_len(src)
  let out: Handle = r6_alloc(n)
  let mut i: u64 = 0u64
  while i < n {
    r6_set8(out, i, r6_get8(src, i))
    i = i + 1u64
  }
  return out
}

fn clone_trunc(src: Handle, new_len: u64) -> Handle {
  let out: Handle = r6_alloc(new_len)
  let mut i: u64 = 0u64
  while i < new_len {
    r6_set8(out, i, r6_get8(src, i))
    i = i + 1u64
  }
  return out
}

fn clone_append(src: Handle, extra: i64) -> Handle {
  let n: u64 = r6_len(src)
  let out: Handle = r6_alloc(n + 1u64)
  let mut i: u64 = 0u64
  while i < n {
    r6_set8(out, i, r6_get8(src, i))
    i = i + 1u64
  }
  r6_set8(out, n, extra)
  return out
}

fn make_pat(n: u64) -> Handle {
  let h: Handle = r6_alloc(n)
  let mut i: u64 = 0u64
  while i < n {
    r6_set8(h, i, i64((i * 37u64 + 13u64) & 0xFFu64))
    i = i + 1u64
  }
  return h
}

fn make_prng(n: u64, seed: u64) -> Handle {
  let h: Handle = r6_alloc(n)
  let mut s: u64 = seed
  let mut i: u64 = 0u64
  while i < n {
    s = s * 6364136223846793005u64 + 1442695040888963407u64
    r6_set8(h, i, i64((s >> 33u64) & 0xFFu64))
    i = i + 1u64
  }
  return h
}

fn lz_roundtrip(src: Handle) -> i64 {
  let comp: Handle = lz_compress(src)
  let dec: Handle = lz_decompress(comp)
  let mut ok: i64 = 0i64
  if u64(dec) != 0u64 {
    ok = buf_eq(src, dec)
    r6_free(dec)
  }
  r6_free(comp)
  return ok
}

fn main() -> i64 {
  // === 1. IEEE CRC-32 across <64 (bit-by-bit) & >=64 (table) paths ===
  let e: Handle = ""
  let s129: Handle = "123456789"
  let p63: Handle = make_pat(63u64)
  let p64: Handle = make_pat(64u64)
  let p65: Handle = make_pat(65u64)
  let p4096: Handle = make_pat(4096u64)

  r6_print_u64(crc32(e))
  r6_print_u64(crc32(s129))
  r6_print_u64(crc32(p63))
  r6_print_u64(crc32(p64))
  r6_print_u64(crc32(p65))
  r6_print_u64(crc32(p4096))

  // === 2. RFC 1950 Adler-32 including >5552 chunk boundary ===
  let wiki: Handle = "Wikipedia"
  let p20000: Handle = make_pat(20000u64)
  r6_print_u64(adler32(e))
  r6_print_u64(adler32(wiki))
  r6_print_u64(adler32(p20000))

  r6_free(s129)
  r6_free(p63)
  r6_free(p64)
  r6_free(p65)
  r6_free(p4096)
  r6_free(wiki)
  r6_free(p20000)

  // === 3. LZ compress/decompress: empty & tiny sizes ===
  let comp_e: Handle = lz_compress(e)
  let dec_e: Handle = lz_decompress(comp_e)
  let empty_ok: i64 = if r6_len(comp_e) == 16u64 && u64(dec_e) != 0u64 && r6_len(dec_e) == 0u64 { 1i64 } else { 0i64 }
  r6_print_i64(empty_ok)
  r6_free(dec_e)

  let mut tiny_ok: i64 = 1i64
  let t1: Handle = make_pat(1u64)
  let t2: Handle = make_pat(2u64)
  let t3: Handle = make_pat(3u64)
  let t4: Handle = make_pat(4u64)
  let t15: Handle = make_pat(15u64)
  let t16: Handle = make_pat(16u64)
  if lz_roundtrip(t1) != 1i64 || lz_roundtrip(t2) != 1i64 || lz_roundtrip(t3) != 1i64 || lz_roundtrip(t4) != 1i64 || lz_roundtrip(t15) != 1i64 || lz_roundtrip(t16) != 1i64 {
    tiny_ok = 0i64
  }
  r6_print_i64(tiny_ok)
  r6_free(t1)
  r6_free(t2)
  r6_free(t3)
  r6_free(t4)
  r6_free(t15)
  r6_free(t16)

  // === 4. High-ratio RLE (65,536 x 'A') ===
  let rle: Handle = r6_alloc(65536u64)
  let mut ri: u64 = 0u64
  while ri < 65536u64 {
    r6_set8(rle, ri, 65i64)
    ri = ri + 1u64
  }
  let rle_c: Handle = lz_compress(rle)
  let rle_d: Handle = lz_decompress(rle_c)
  let rle_ok: i64 = if r6_len(rle_c) < 512u64 && u64(rle_d) != 0u64 && buf_eq(rle, rle_d) == 1i64 { 1i64 } else { 0i64 }
  r6_print_i64(rle_ok)
  r6_free(rle)
  r6_free(rle_c)
  r6_free(rle_d)

  // === 5. Structured repeated JSON-like payload (16 KiB) ===
  let tmpl: Handle = "{\\"id\\":1042,\\"service\\":\\"runelle-s6\\",\\"status\\":\\"ok\\",\\"latency_us\\":128}\\n"
  let tlen: u64 = r6_len(tmpl)
  let nrec: u64 = 240u64
  let jbuf: Handle = r6_alloc(tlen * nrec)
  let mut jr: u64 = 0u64
  while jr < nrec {
    let mut k: u64 = 0u64
    while k < tlen {
      r6_set8(jbuf, jr * tlen + k, r6_get8(tmpl, k))
      k = k + 1u64
    }
    jr = jr + 1u64
  }
  let jcomp: Handle = lz_compress(jbuf)
  let jdec: Handle = lz_decompress(jcomp)
  let json_ok: i64 = if r6_len(jcomp) < r6_len(jbuf) / 8u64 && u64(jdec) != 0u64 && buf_eq(jbuf, jdec) == 1i64 { 1i64 } else { 0i64 }
  r6_print_i64(json_ok)
  r6_free(tmpl)
  r6_free(jbuf)
  r6_free(jdec)

  // === 6. Incompressible PRNG (4096B) + long literal run (>300B + match + >300B) + all 256 bytes ===
  let prng: Handle = make_prng(4096u64, 0x9E3779B97F4A7C15u64)
  let prng_ok: i64 = lz_roundtrip(prng)
  r6_free(prng)

  let mix: Handle = make_prng(1100u64, 0x123456789ABCDEF0u64)
  let mut mi: u64 = 600u64
  while mi < 700u64 {
    r6_set8(mix, mi, 90i64)
    mi = mi + 1u64
  }
  let mix_ok: i64 = lz_roundtrip(mix)
  r6_free(mix)

  let all256: Handle = r6_alloc(1024u64)
  let mut ai: u64 = 0u64
  while ai < 1024u64 {
    r6_set8(all256, ai, i64(ai & 0xFFu64))
    ai = ai + 1u64
  }
  let all256_ok: i64 = lz_roundtrip(all256)
  r6_free(all256)

  r6_print_i64(if prng_ok == 1i64 && mix_ok == 1i64 && all256_ok == 1i64 { 1i64 } else { 0i64 })

  // === 7. Comprehensive corruption rejection (10 distinct malformed/tampered frames) ===
  let mut rej: i64 = 1i64

  // (1) Truncated header (< 16 bytes)
  if u64(lz_decompress(e)) != 0u64 { rej = 0i64 }
  let hdr12: Handle = clone_trunc(jcomp, 12u64)
  if u64(lz_decompress(hdr12)) != 0u64 { rej = 0i64 }
  r6_free(hdr12)

  // (2) Bad magic ("RLZ2")
  let bad_mag: Handle = clone_buf(jcomp)
  r6_set8(bad_mag, 3u64, 50i64)
  if u64(lz_decompress(bad_mag)) != 0u64 { rej = 0i64 }
  r6_free(bad_mag)

  // (3) Empty frame with non-zero CRC
  let bad_ecrc: Handle = clone_buf(comp_e)
  r6_set8(bad_ecrc, 12u64, 1i64)
  if u64(lz_decompress(bad_ecrc)) != 0u64 { rej = 0i64 }
  r6_free(bad_ecrc)

  // (4) Empty frame with trailing byte
  let bad_etrail: Handle = clone_append(comp_e, 0i64)
  if u64(lz_decompress(bad_etrail)) != 0u64 { rej = 0i64 }
  r6_free(bad_etrail)
  r6_free(comp_e)

  // (5) Decompression bomb header (huge orig_len)
  let bomb: Handle = clone_buf(jcomp)
  r6_set8(bomb, 7u64, 0x05i64)
  if u64(lz_decompress(bomb)) != 0u64 { rej = 0i64 }
  r6_free(bomb)

  // (6) Header CRC32 bit-flip
  let bad_crc: Handle = clone_buf(jcomp)
  r6_set8(bad_crc, 15u64, r6_get8(bad_crc, 15u64) ^ 0x01i64)
  if u64(lz_decompress(bad_crc)) != 0u64 { rej = 0i64 }
  r6_free(bad_crc)

  // (7) Payload byte bit-flip
  let bad_pay: Handle = clone_buf(jcomp)
  r6_set8(bad_pay, 20u64, r6_get8(bad_pay, 20u64) ^ 0x80i64)
  if u64(lz_decompress(bad_pay)) != 0u64 { rej = 0i64 }
  r6_free(bad_pay)

  // (8) Truncated payload (-1 and -5 bytes)
  let jclen: u64 = r6_len(jcomp)
  let tr1: Handle = clone_trunc(jcomp, jclen - 1u64)
  let tr5: Handle = clone_trunc(jcomp, jclen - 5u64)
  if u64(lz_decompress(tr1)) != 0u64 || u64(lz_decompress(tr5)) != 0u64 { rej = 0i64 }
  r6_free(tr1)
  r6_free(tr5)

  // (9) Extra trailing garbage byte
  let extra_g: Handle = clone_append(jcomp, 0x42i64)
  if u64(lz_decompress(extra_g)) != 0u64 { rej = 0i64 }
  r6_free(extra_g)
  r6_free(jcomp)

  // (10) Forged zero offset & out-of-range offset frames
  let forged_off0: Handle = r6_alloc(20u64)
  r6_set8(forged_off0, 0u64, 82i64)
  r6_set8(forged_off0, 1u64, 76i64)
  r6_set8(forged_off0, 2u64, 90i64)
  r6_set8(forged_off0, 3u64, 49i64)
  r6_set8(forged_off0, 4u64, 5i64)
  r6_set8(forged_off0, 16u64, 0x10i64)
  r6_set8(forged_off0, 17u64, 65i64)
  r6_set8(forged_off0, 18u64, 0i64)
  r6_set8(forged_off0, 19u64, 0i64)
  if u64(lz_decompress(forged_off0)) != 0u64 { rej = 0i64 }
  // Change offset from 0 to 99 (> opos=1)
  r6_set8(forged_off0, 18u64, 99i64)
  if u64(lz_decompress(forged_off0)) != 0u64 { rej = 0i64 }
  r6_free(forged_off0)
  r6_free(e)

  r6_print_i64(rej)
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res, exePath } = compileAndRun(rc6, rt6Obj, tmp, 'test_s6_compress', harness, [built.compress.obj], [built.compress.rmi]);
      assert.equal(res.status, 0, `test_s6_compress failed (${res.status}): ${res.stderr}`);
      assertCleanElfExe(exePath);

      assert.deepEqual(res.stdout.trim().split('\n'), [
        // CRC32
        '0',
        String(0xcbf43926),
        String(jsCrc32(makePatternBuf(63))),
        String(jsCrc32(makePatternBuf(64))),
        String(jsCrc32(makePatternBuf(65))),
        String(jsCrc32(makePatternBuf(4096))),
        // Adler32
        '1',
        String(0x11e60398),
        String(jsAdler32(makePatternBuf(20000))),
        // LZ roundtrips + corruption rejection
        '1', // empty
        '1', // tiny 1..16
        '1', // 64 KiB RLE
        '1', // 16 KiB JSON
        '1', // PRNG + long literal + all 256 bytes
        '1', // all 10 corruption vectors rejected
        '0', // zero live handles
      ]);
    });

    await t.test('4. s6_regex: Thompson NFA matching, anchors/classes/escapes, invalid patterns, ReDoS immunity & 0 leaks', () => {
      const harness = `program
import s6_regex

extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_set8(h: Handle, idx: u64, v: i64) -> i64
extern fn r6_clock_ns() -> u64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn check_match(pat: Handle, txt: Handle, exp_m: i64, exp_st: i64, exp_en: i64) -> i64 {
  let re: Handle = regex_compile(pat)
  if u64(re) == 0u64 { return 0i64 }
  let m: i64 = regex_is_match(re, txt)
  let st: i64 = regex_find_start(re, txt)
  let mut en: i64 = -1i64
  if st >= 0i64 {
    en = regex_find_end(re, txt, st)
  }
  regex_free(re)
  if m == exp_m && st == exp_st && en == exp_en {
    return 1i64
  }
  return 0i64
}

fn check_invalid(pat: Handle) -> i64 {
  let re: Handle = regex_compile(pat)
  if u64(re) != 0u64 {
    regex_free(re)
    return 0i64
  }
  return 1i64
}

fn make_rep_suffix(ch: i64, n: u64, suf: i64) -> Handle {
  let h: Handle = r6_alloc(n + 1u64)
  let mut i: u64 = 0u64
  while i < n {
    r6_set8(h, i, ch)
    i = i + 1u64
  }
  r6_set8(h, n, suf)
  return h
}

fn make_rep_only(ch: i64, n: u64) -> Handle {
  let h: Handle = r6_alloc(n)
  let mut i: u64 = 0u64
  while i < n {
    r6_set8(h, i, ch)
    i = i + 1u64
  }
  return h
}

fn make_aq_an(k: u64) -> Handle {
  // "a?" * k + "a" * k
  let h: Handle = r6_alloc(k * 3u64)
  let mut i: u64 = 0u64
  while i < k {
    r6_set8(h, i * 2u64, 97i64)
    r6_set8(h, i * 2u64 + 1u64, 63i64)
    i = i + 1u64
  }
  let mut j: u64 = 0u64
  while j < k {
    r6_set8(h, k * 2u64 + j, 97i64)
    j = j + 1u64
  }
  return h
}

fn make_deep_parens(depth: u64) -> Handle {
  let h: Handle = r6_alloc(depth * 2u64 + 1u64)
  let mut i: u64 = 0u64
  while i < depth {
    r6_set8(h, i, 40i64)
    r6_set8(h, depth * 2u64 - i, 41i64)
    i = i + 1u64
  }
  r6_set8(h, depth, 97i64)
  return h
}

fn main() -> i64 {
  // === 1. Basic literals, '.', quantifiers, groups, alternations, epsilon cycles ===
  let mut basic_ok: i64 = 1i64
  let p_empty: Handle = ""
  let t_empty: Handle = ""
  let t_abc: Handle = "abc"
  if check_match(p_empty, t_empty, 1i64, 0i64, 0i64) != 1i64 { basic_ok = 0i64 }
  if check_match(p_empty, t_abc, 1i64, 0i64, 0i64) != 1i64 { basic_ok = 0i64 }
  r6_free(p_empty)
  r6_free(t_empty)
  r6_free(t_abc)

  let p_dot: Handle = "a.c"
  let t_dot1: Handle = "xxaZc"
  let t_dot_nl: Handle = "a\\nc"
  if check_match(p_dot, t_dot1, 1i64, 2i64, 5i64) != 1i64 { basic_ok = 0i64 }
  if check_match(p_dot, t_dot_nl, 0i64, -1i64, -1i64) != 1i64 { basic_ok = 0i64 }
  r6_free(p_dot)
  r6_free(t_dot1)
  r6_free(t_dot_nl)

  let p_grp: Handle = "((a|b)c?)+"
  let t_grp: Handle = "zzabcbczz"
  if check_match(p_grp, t_grp, 1i64, 2i64, 7i64) != 1i64 { basic_ok = 0i64 }
  r6_free(p_grp)
  r6_free(t_grp)

  // Leftmost-first vs later-faster thread: "a..d|b" on "abcd" MUST find start=0, end=4
  let p_left: Handle = "a..d|b"
  let t_left: Handle = "abcd"
  if check_match(p_left, t_left, 1i64, 0i64, 4i64) != 1i64 { basic_ok = 0i64 }
  r6_free(p_left)
  r6_free(t_left)

  // Greedy longest end from leftmost start
  let p_greed: Handle = "foo|foobar"
  let t_greed: Handle = "xxfoobar!"
  if check_match(p_greed, t_greed, 1i64, 2i64, 8i64) != 1i64 { basic_ok = 0i64 }
  r6_free(p_greed)
  r6_free(t_greed)

  // Epsilon-cycle patterns
  let p_eps1: Handle = "(a*)*b"
  let t_eps1: Handle = "aaab"
  let p_eps2: Handle = "()*a"
  let t_eps2: Handle = "zza"
  if check_match(p_eps1, t_eps1, 1i64, 0i64, 4i64) != 1i64 { basic_ok = 0i64 }
  if check_match(p_eps2, t_eps2, 1i64, 2i64, 3i64) != 1i64 { basic_ok = 0i64 }
  r6_free(p_eps1)
  r6_free(t_eps1)
  r6_free(p_eps2)
  r6_free(t_eps2)

  r6_print_i64(basic_ok)

  // === 2. Anchors (^, $, ^$, $) ===
  let mut anchor_ok: i64 = 1i64
  let p_bol: Handle = "^hello"
  let t_h1: Handle = "hello world"
  let t_h2: Handle = "say hello"
  if check_match(p_bol, t_h1, 1i64, 0i64, 5i64) != 1i64 { anchor_ok = 0i64 }
  if check_match(p_bol, t_h2, 0i64, -1i64, -1i64) != 1i64 { anchor_ok = 0i64 }
  r6_free(p_bol)
  r6_free(t_h1)
  r6_free(t_h2)

  let p_eol: Handle = "end$"
  let t_e1: Handle = "the end"
  let t_e2: Handle = "end now"
  if check_match(p_eol, t_e1, 1i64, 4i64, 7i64) != 1i64 { anchor_ok = 0i64 }
  if check_match(p_eol, t_e2, 0i64, -1i64, -1i64) != 1i64 { anchor_ok = 0i64 }
  r6_free(p_eol)
  r6_free(t_e1)
  r6_free(t_e2)

  let p_be: Handle = "^$"
  let t_be1: Handle = ""
  let t_be2: Handle = "x"
  if check_match(p_be, t_be1, 1i64, 0i64, 0i64) != 1i64 { anchor_ok = 0i64 }
  if check_match(p_be, t_be2, 0i64, -1i64, -1i64) != 1i64 { anchor_ok = 0i64 }
  r6_free(p_be)
  r6_free(t_be1)
  r6_free(t_be2)

  let p_only_eol: Handle = "$"
  let t_only_eol: Handle = "abc"
  if check_match(p_only_eol, t_only_eol, 1i64, 3i64, 3i64) != 1i64 { anchor_ok = 0i64 }
  r6_free(p_only_eol)
  r6_free(t_only_eol)

  r6_print_i64(anchor_ok)

  // === 3. Character classes, negated classes, shorthands & realistic patterns ===
  let mut cls_ok: i64 = 1i64
  let p_num: Handle = "[0-9]+"
  let t_num: Handle = "order #42019 confirmed"
  if check_match(p_num, t_num, 1i64, 7i64, 12i64) != 1i64 { cls_ok = 0i64 }
  r6_free(p_num)
  r6_free(t_num)

  let p_neg: Handle = "[^0-9]+"
  let t_neg: Handle = "123abc456"
  if check_match(p_neg, t_neg, 1i64, 3i64, 6i64) != 1i64 { cls_ok = 0i64 }
  r6_free(p_neg)
  r6_free(t_neg)

  let p_rbr: Handle = "[]a]+"
  let t_rbr: Handle = "xx]a]yy"
  if check_match(p_rbr, t_rbr, 1i64, 2i64, 5i64) != 1i64 { cls_ok = 0i64 }
  r6_free(p_rbr)
  r6_free(t_rbr)

  let p_dash: Handle = "[a-]+"
  let t_dash: Handle = "12a-a34"
  if check_match(p_dash, t_dash, 1i64, 2i64, 5i64) != 1i64 { cls_ok = 0i64 }
  r6_free(p_dash)
  r6_free(t_dash)

  let p_sh: Handle = "\\\\w+\\\\s+\\\\d+\\\\D\\\\W\\\\S"
  let t_sh: Handle = "  item_9\\t 42x!Z"
  if check_match(p_sh, t_sh, 1i64, 2i64, 15i64) != 1i64 { cls_ok = 0i64 }
  r6_free(p_sh)
  r6_free(t_sh)

  let p_esc: Handle = "a\\\\nb\\\\tc\\\\rd"
  let t_esc: Handle = "xa\\nb\\tc\\rdy"
  if check_match(p_esc, t_esc, 1i64, 1i64, 8i64) != 1i64 { cls_ok = 0i64 }
  r6_free(p_esc)
  r6_free(t_esc)

  let p_email: Handle = "^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\\\.[a-zA-Z]+$"
  let t_em1: Handle = "dev.ops+1@runelle-lang.org"
  let t_em2: Handle = "not-an-email@nodot"
  if check_match(p_email, t_em1, 1i64, 0i64, 26i64) != 1i64 { cls_ok = 0i64 }
  if check_match(p_email, t_em2, 0i64, -1i64, -1i64) != 1i64 { cls_ok = 0i64 }
  r6_free(p_email)
  r6_free(t_em1)
  r6_free(t_em2)

  let p_date: Handle = "\\\\d\\\\d\\\\d\\\\d-\\\\d\\\\d-\\\\d\\\\d"
  let t_date: Handle = "ts=2027-01-01T08:30Z"
  if check_match(p_date, t_date, 1i64, 3i64, 13i64) != 1i64 { cls_ok = 0i64 }
  // Also check out-of-range start to regex_find_end
  let re_date: Handle = regex_compile(p_date)
  if regex_find_end(re_date, t_date, -1i64) != -1i64 || regex_find_end(re_date, t_date, 999i64) != -1i64 {
    cls_ok = 0i64
  }
  regex_free(re_date)
  r6_free(p_date)
  r6_free(t_date)

  r6_print_i64(cls_ok)

  // === 4. Invalid regex rejection & null Handle safety ===
  let mut inv_ok: i64 = 1i64
  let i1: Handle = "(abc"
  let i2: Handle = "abc)"
  let i3: Handle = "[abc"
  let i4: Handle = "[]"
  let i5: Handle = "[^]"
  let i6: Handle = "[z-a]"
  let i7: Handle = "[a-\\\\d]"
  let i8: Handle = "*abc"
  let i9: Handle = "+abc"
  let i10: Handle = "?abc"
  let i11: Handle = "abc\\\\\\\\"
  // trailing single backslash
  let i12: Handle = r6_alloc(4u64)
  r6_set8(i12, 0u64, 97i64)
  r6_set8(i12, 1u64, 98i64)
  r6_set8(i12, 2u64, 99i64)
  r6_set8(i12, 3u64, 92i64)
  let i_deep: Handle = make_deep_parens(140u64)

  if check_invalid(i1) != 1i64 || check_invalid(i2) != 1i64 || check_invalid(i3) != 1i64 || check_invalid(i4) != 1i64 || check_invalid(i5) != 1i64 || check_invalid(i6) != 1i64 || check_invalid(i7) != 1i64 || check_invalid(i8) != 1i64 || check_invalid(i9) != 1i64 || check_invalid(i10) != 1i64 || check_invalid(i12) != 1i64 || check_invalid(i_deep) != 1i64 {
    inv_ok = 0i64
  }
  // Note: i11 (regex "abc\\") IS valid and matches literal "abc\"
  let t_bs: Handle = "abc\\\\"
  if check_match(i11, t_bs, 1i64, 0i64, 4i64) != 1i64 { inv_ok = 0i64 }
  // Null regex handle checks
  if regex_is_match(Handle(0u64), t_bs) != 0i64 || regex_find_start(Handle(0u64), t_bs) != -1i64 || regex_find_end(Handle(0u64), t_bs, 0i64) != -1i64 || regex_free(Handle(0u64)) != 0i64 {
    inv_ok = 0i64
  }
  r6_free(i1)
  r6_free(i2)
  r6_free(i3)
  r6_free(i4)
  r6_free(i5)
  r6_free(i6)
  r6_free(i7)
  r6_free(i8)
  r6_free(i9)
  r6_free(i10)
  r6_free(i11)
  r6_free(i12)
  r6_free(i_deep)
  r6_free(t_bs)

  r6_print_i64(inv_ok)

  // === 5. ReDoS immunity proof: O(n*m) linear time on catastrophic-backtracking patterns ===
  let t0: u64 = r6_clock_ns()
  let mut redos_ok: i64 = 1i64

  // Classic (a+)+b against 2000 'a's + 'c' (non-match) and 2000 'a's + 'b' (match)
  let p_rd1: Handle = "(a+)+b"
  let re_rd1: Handle = regex_compile(p_rd1)
  let evil_c: Handle = make_rep_suffix(97i64, 2000u64, 99i64)
  let good_b: Handle = make_rep_suffix(97i64, 2000u64, 98i64)
  if regex_is_match(re_rd1, evil_c) != 0i64 { redos_ok = 0i64 }
  if regex_find_start(re_rd1, evil_c) != -1i64 { redos_ok = 0i64 }
  if regex_is_match(re_rd1, good_b) != 1i64 { redos_ok = 0i64 }
  if regex_find_start(re_rd1, good_b) != 0i64 { redos_ok = 0i64 }
  if regex_find_end(re_rd1, good_b, 0i64) != 2001i64 { redos_ok = 0i64 }
  regex_free(re_rd1)
  r6_free(p_rd1)

  // Triple nested ^((a+)+)+b$ against 2000 'a's + 'c'
  let p_rd2: Handle = "^((a+)+)+b$"
  let re_rd2: Handle = regex_compile(p_rd2)
  if regex_is_match(re_rd2, evil_c) != 0i64 || regex_is_match(re_rd2, good_b) != 1i64 {
    redos_ok = 0i64
  }
  regex_free(re_rd2)
  r6_free(p_rd2)

  // Overlapping alternation (a|aa)+b against 2000 'a's + 'c'
  let p_rd3: Handle = "(a|aa)+b"
  let re_rd3: Handle = regex_compile(p_rd3)
  if regex_is_match(re_rd3, evil_c) != 0i64 || regex_is_match(re_rd3, good_b) != 1i64 {
    redos_ok = 0i64
  }
  regex_free(re_rd3)
  r6_free(p_rd3)
  r6_free(evil_c)
  r6_free(good_b)

  // Classic a?^30 a^30 benchmark (2^30 backtracking steps in PCRE/JS)
  let p_aq30: Handle = make_aq_an(30u64)
  let re_aq30: Handle = regex_compile(p_aq30)
  let a30: Handle = make_rep_only(97i64, 30u64)
  let a29: Handle = make_rep_only(97i64, 29u64)
  if regex_is_match(re_aq30, a30) != 1i64 || regex_find_start(re_aq30, a30) != 0i64 || regex_find_end(re_aq30, a30, 0i64) != 30i64 || regex_is_match(re_aq30, a29) != 0i64 {
    redos_ok = 0i64
  }
  regex_free(re_aq30)
  r6_free(p_aq30)
  r6_free(a30)
  r6_free(a29)

  let elapsed_ms: u64 = (r6_clock_ns() - t0) / 1000000u64
  r6_print_i64(redos_ok)
  r6_print_u64(elapsed_ms)

  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res, exePath } = compileAndRun(rc6, rt6Obj, tmp, 'test_s6_regex', harness, [built.regex.obj], [built.regex.rmi]);
      assert.equal(res.status, 0, `test_s6_regex failed (${res.status}): ${res.stderr}`);
      assertCleanElfExe(exePath);

      const lines = res.stdout.trim().split('\n');
      assert.equal(lines.length, 7, `unexpected output:\n${res.stdout}`);
      assert.equal(lines[0], '1', 'basic NFA matching failed');
      assert.equal(lines[1], '1', 'anchor matching failed');
      assert.equal(lines[2], '1', 'character classes/shorthands/patterns failed');
      assert.equal(lines[3], '1', 'invalid pattern rejection / null handle safety failed');
      assert.equal(lines[4], '1', 'ReDoS patterns matching failed');
      const elapsedMs = Number(lines[5]);
      assert.ok(Number.isFinite(elapsedMs) && elapsedMs < 500, `ReDoS suite took too long: ${elapsedMs}ms (expected < 500ms)`);
      assert.equal(lines[6], '0', `expected 0 live handles, got ${lines[6]}`);
    });

    await t.test('5. Combined 3-module link (s6_crypto + s6_compress + s6_regex): zero symbol collisions, authenticated pipeline, NEEDED=[libc.so.6] & 0 leaks', () => {
      const harness = `program
import s6_crypto
import s6_compress
import s6_regex

extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_len(h: Handle) -> u64
extern fn r6_get8(h: Handle, idx: u64) -> i64
extern fn r6_set8(h: Handle, idx: u64, v: i64) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn main() -> i64 {
  // 1. Validate structured log payload via Thompson NFA regex
  let pat: Handle = "^\\\\[[0-9]+\\\\] (INFO|WARN) [a-z_]+=[0-9]+$"
  let re: Handle = regex_compile(pat)
  let line: Handle = "[20270101] INFO jobs_completed=9001"
  let re_ok: i64 = regex_is_match(re, line)
  regex_free(re)
  r6_free(pat)

  // 2. Build larger repeated log batch (64 copies)
  let llen: u64 = r6_len(line)
  let batch: Handle = r6_alloc(llen * 64u64)
  let mut r: u64 = 0u64
  while r < 64u64 {
    let mut c: u64 = 0u64
    while c < llen {
      r6_set8(batch, r * llen + c, r6_get8(line, c))
      c = c + 1u64
    }
    r = r + 1u64
  }
  r6_free(line)

  let orig_crc: u64 = crc32(batch)
  let orig_adl: u64 = adler32(batch)
  let orig_sha: Handle = sha256(batch)

  // 3. Compress -> ChaCha20 encrypt -> Encrypt-then-MAC (HMAC-SHA256) -> Base64/Hex transport
  let comp: Handle = lz_compress(batch)
  let ratio_ok: i64 = if r6_len(comp) < r6_len(batch) / 8u64 { 1i64 } else { 0i64 }

  let key_hx: Handle = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff"
  let nonce_hx: Handle = "0102030405060708090a0b0c"
  let mac_key: Handle = "runelle-stage6-auth-key"
  let enc_key: Handle = hex_decode(key_hx)
  let nonce: Handle = hex_decode(nonce_hx)

  let ct: Handle = chacha20_xor(enc_key, nonce, 1u64, comp)
  let tag: Handle = hmac_sha256(mac_key, ct)
  let ct_b64: Handle = base64_encode(ct)
  let tag_hx: Handle = hex_encode(tag)

  r6_free(comp)
  r6_free(ct)

  // 4. Receiver: decode transport, verify MAC with ct_eq, reject tampered ct, decrypt, decompress
  let rx_ct: Handle = base64_decode(ct_b64)
  let rx_tag: Handle = hex_decode(tag_hx)
  let calc_tag: Handle = hmac_sha256(mac_key, rx_ct)
  let mac_ok: i64 = ct_eq(rx_tag, calc_tag)

  // Tamper 1 bit of ciphertext and verify MAC mismatch
  r6_set8(rx_ct, 0u64, r6_get8(rx_ct, 0u64) ^ 1i64)
  let bad_tag: Handle = hmac_sha256(mac_key, rx_ct)
  let tamper_det: i64 = if ct_eq(rx_tag, bad_tag) == 0i64 { 1i64 } else { 0i64 }
  // Restore bit
  r6_set8(rx_ct, 0u64, r6_get8(rx_ct, 0u64) ^ 1i64)

  let rx_comp: Handle = chacha20_xor(enc_key, nonce, 1u64, rx_ct)
  let rx_batch: Handle = lz_decompress(rx_comp)
  let rx_sha: Handle = sha256(rx_batch)
  let end_ok: i64 = if ct_eq(batch, rx_batch) == 1i64 && ct_eq(orig_sha, rx_sha) == 1i64 && crc32(rx_batch) == orig_crc && adler32(rx_batch) == orig_adl { 1i64 } else { 0i64 }

  r6_free(batch)
  r6_free(orig_sha)
  r6_free(key_hx)
  r6_free(nonce_hx)
  r6_free(mac_key)
  r6_free(enc_key)
  r6_free(nonce)
  r6_free(tag)
  r6_free(ct_b64)
  r6_free(tag_hx)
  r6_free(rx_ct)
  r6_free(rx_tag)
  r6_free(calc_tag)
  r6_free(bad_tag)
  r6_free(rx_comp)
  r6_free(rx_batch)
  r6_free(rx_sha)

  r6_print_i64(re_ok)
  r6_print_i64(ratio_ok)
  r6_print_i64(mac_ok)
  r6_print_i64(tamper_det)
  r6_print_i64(end_ok)
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res, exePath } = compileAndRun(
        rc6,
        rt6Obj,
        tmp,
        'test_s6_ccr_combined',
        harness,
        [built.crypto.obj, built.compress.obj, built.regex.obj],
        [built.crypto.rmi, built.compress.rmi, built.regex.rmi]
      );
      assert.equal(res.status, 0, `test_s6_ccr_combined failed (${res.status}): ${res.stderr}`);
      assertCleanElfExe(exePath);

      assert.deepEqual(res.stdout.trim().split('\n'), [
        '1', // regex_is_match
        '1', // LZ compression ratio
        '1', // HMAC-SHA256 + ct_eq verified
        '1', // 1-bit ciphertext tamper detected
        '1', // full decrypt + decompress + SHA-256/CRC32/Adler32 match
        '0', // zero live handles
      ]);
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
