'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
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
    const obj = path.join(tmp, `rc6_${i}.o`);
    mustRunRc6(prev, [rc6SelfSrc, '-o', obj]);
    execFileSync('gcc', ['-no-pie', obj, rt6Obj, '-o', path.join(tmp, `rc6_${i}`)], { env: CLEAN_ENV, timeout: 30000 });
  }
  return { rc6: path.join(tmp, 'rc6_3'), rt6Obj };
}

function compileAndRun(rc6, rt6Obj, tmp, name, src, extraObjs, extraRmis) {
  const srcPath = path.join(tmp, `${name}.runelle`);
  const objPath = path.join(tmp, `${name}.o`);
  const exePath = path.join(tmp, name);
  fs.writeFileSync(srcPath, src, 'utf8');
  const flags = [];
  for (const rmi of extraRmis) {
    flags.push('--import-rmi', rmi);
  }
  mustRunRc6(rc6, [srcPath, ...flags, '-o', objPath]);
  execFileSync('gcc', ['-no-pie', objPath, ...extraObjs, rt6Obj, '-Wl,-z,noexecstack', '-o', exePath], {
    env: CLEAN_ENV,
    timeout: 30000,
  });
  const res = spawnSync(exePath, [], { env: CLEAN_ENV, encoding: 'utf8', maxBuffer: 16 << 20, timeout: 60000 });
  return { res, objPath, exePath };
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
  assert.match(ph, /GNU_STACK.* RW /, `${exePath} missing GNU_STACK RW`);
  const dyn = execFileSync('readelf', ['-d', exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  const needed = dyn.split('\n').filter((l) => l.includes('(NEEDED)'));
  assert.equal(needed.length, 1, `expected libc.so.6 only in ${exePath}, got: ${needed.join(', ')}`);
  assert.match(needed[0], /\[libc\.so\.6\]/);
  const nmOut = execFileSync('nm', [exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  const legacySymRe = new RegExp('\\br' + '4_');
  assert.doesNotMatch(nmOut, legacySymRe, `${exePath} must not reference legacy stage4 symbols`);
}

function x25519NodeRef(privHex, pubHex) {
  const privPrefix = Buffer.from('302e020100300506032b656e04220420', 'hex');
  const pubPrefix = Buffer.from('302a300506032b656e032100', 'hex');
  const priv = crypto.createPrivateKey({
    key: Buffer.concat([privPrefix, Buffer.from(privHex, 'hex')]),
    format: 'der',
    type: 'pkcs8',
  });
  const pub = crypto.createPublicKey({
    key: Buffer.concat([pubPrefix, Buffer.from(pubHex, 'hex')]),
    format: 'der',
    type: 'spki',
  });
  return crypto.diffieHellman({ privateKey: priv, publicKey: pub }).toString('hex');
}

test('Runelle Stage-6 RFC 7748 X25519 Curve25519 Diffie-Hellman', { skip: SKIP, timeout: 240000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s6-x25519-'));
  try {
    const { rc6, rt6Obj } = acquireCompiler(tmp);
    const modSrcPath = path.join(STDLIB6_DIR, 'x25519.runelle');
    const modObj = path.join(tmp, 'x25519.o');
    const modRmi = path.join(tmp, 'x25519.rmi');

    await t.test('1. Separate compilation (.o + .rmi), 4-target cross-OS, bit-identical ARM64 .text & source hygiene', () => {
      const src = fs.readFileSync(modSrcPath, 'utf8');
      const legacyRe = new RegExp('\\br' + '4_');
      const homeRe = new RegExp('/home/' + 'antigravity');
      const forbiddenRe = new RegExp('bloo' + 'd', 'i');
      assert.doesNotMatch(src, legacyRe);
      assert.doesNotMatch(src, homeRe);
      assert.doesNotMatch(src, forbiddenRe);

      const winObj = path.join(tmp, 'x25519.win64.obj');
      const a64Elf = path.join(tmp, 'x25519.arm64.o');
      const a64Macho = path.join(tmp, 'x25519.macho.o');
      mustRunRc6(rc6, [modSrcPath, '--lib', '--emit-rmi', modRmi, '-o', modObj]);
      mustRunRc6(rc6, [modSrcPath, '--lib', '--target', 'win64-coff', '-o', winObj]);
      mustRunRc6(rc6, [modSrcPath, '--lib', '--target', 'arm64-elf', '-o', a64Elf]);
      mustRunRc6(rc6, [modSrcPath, '--lib', '--target', 'arm64-macho', '-o', a64Macho]);

      const rmiTxt = fs.readFileSync(modRmi, 'utf8');
      assert.match(rmiTxt, /^RMI1$/m);
      assert.match(rmiTxt, /^MODULE s6_x25519$/m);
      assert.match(rmiTxt, /^FN x25519 2 Handle Handle -> Handle$/m);
      assert.match(rmiTxt, /^FN x25519_base 1 Handle -> Handle$/m);
      assert.match(rmiTxt, /^FN x25519_is_zero 1 Handle -> i64$/m);

      const coff = fs.readFileSync(winObj);
      assert.equal(coff.readUInt16LE(0), 0x8664);

      const eText = extractTextSection('arm64-elf', fs.readFileSync(a64Elf));
      const mText = extractTextSection('arm64-macho', fs.readFileSync(a64Macho));
      assert.ok(eText.length > 0);
      assert.ok(eText.equals(mText), `arm64-elf vs arm64-macho .text mismatch (${eText.length}B vs ${mText.length}B)`);

      const hashMatch = rmiTxt.match(/^HASH ([0-9a-f]+)$/m);
      t.diagnostic(`s6_x25519 HASH=${hashMatch ? hashMatch[1] : ''} arm64.text=${eText.length}B (ELF === Mach-O)`);
    });

    await t.test('2. Official RFC 7748 §5.2 vectors, §6.1 Alice/Bob ECDH, 1,000-iter vector, low-order & non-canonical edge cases', () => {
      const appSrc = `program
import s6_x25519

extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_get8(h: Handle, idx: u64) -> i64
extern fn r6_set8(h: Handle, idx: u64, v: i64) -> i64
extern fn r6_print_str(s: str) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn hex_nibble(c: i64) -> i64 {
  if c >= 48i64 && c <= 57i64 { return c - 48i64 }
  if c >= 97i64 && c <= 102i64 { return c - 87i64 }
  if c >= 65i64 && c <= 70i64 { return c - 55i64 }
  return 0i64
}

fn from_hex32(s: str) -> Handle {
  let out: Handle = r6_alloc(32u64)
  let mut i: u64 = 0u64
  while i < 32u64 {
    let hi: i64 = hex_nibble(r6_get8(s, i * 2u64))
    let lo: i64 = hex_nibble(r6_get8(s, i * 2u64 + 1u64))
    r6_set8(out, i, (hi * 16i64) + lo)
    i = i + 1u64
  }
  return out
}

fn to_hex32(h: Handle) -> String {
  let out: Handle = r6_alloc(64u64)
  let mut i: u64 = 0u64
  while i < 32u64 {
    let b: i64 = r6_get8(h, i)
    let hi: i64 = b / 16i64
    let lo: i64 = b % 16i64
    r6_set8(out, i * 2u64, if hi < 10i64 { 48i64 + hi } else { 87i64 + hi })
    r6_set8(out, i * 2u64 + 1u64, if lo < 10i64 { 48i64 + lo } else { 87i64 + lo })
    i = i + 1u64
  }
  return out
}

fn print_hex32(h: Handle) -> i64 {
  let s: String = to_hex32(h)
  r6_print_str(s)
  r6_free(s)
  return 0i64
}

fn main() -> i64 {
  // 1. RFC 7748 Section 5.2 Test Vector 1
  let s_k1: str = "a546e36bf0527c9d3b16154b82465edd62144c0ac1fc5a18506a2244ba449ac4"
  let s_u1: str = "e6db6867583030db3594c1a424b15f7c726624ec26b3353b10a903a6d0ab1c4c"
  let k1: Handle = from_hex32(s_k1)
  let u1: Handle = from_hex32(s_u1)
  let r1: Handle = x25519(k1, u1)
  print_hex32(r1)
  // Also verify MSB masking on u[31] (RFC 7748 §5): setting bit 7 of u1[31] MUST yield identical output!
  r6_set8(u1, 31u64, r6_get8(u1, 31u64) | 128i64)
  let r1_msb: Handle = x25519(k1, u1)
  geis x25519_ct_eq(r1, r1_msb) == 1i64
  r6_free(r1_msb) r6_free(r1) r6_free(k1) r6_free(u1) r6_free(s_k1) r6_free(s_u1)

  // 2. RFC 7748 Section 5.2 Test Vector 2
  let s_k2: str = "4b66e9d4d1b4673c5ad22691957d6af5c11b6421e0ea01d42ca4169e7918ba0d"
  let s_u2: str = "e5210f12786811d3f4b7959d0538ae2c31dbe7106fc03c3efc4cd549c715a493"
  let k2: Handle = from_hex32(s_k2)
  let u2: Handle = from_hex32(s_u2)
  let r2: Handle = x25519(k2, u2)
  print_hex32(r2)
  r6_free(r2) r6_free(k2) r6_free(u2) r6_free(s_k2) r6_free(s_u2)

  // 3. RFC 7748 Section 6.1 Alice & Bob ECDH Key Agreement
  let s_ap: str = "77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a"
  let s_bp: str = "5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb"
  let a_priv: Handle = from_hex32(s_ap)
  let b_priv: Handle = from_hex32(s_bp)
  let a_pub: Handle = x25519_base(a_priv)
  let b_pub: Handle = x25519_base(b_priv)
  let sh_ab: Handle = x25519(a_priv, b_pub)
  let sh_ba: Handle = x25519(b_priv, a_pub)
  geis x25519_ct_eq(sh_ab, sh_ba) == 1i64
  geis x25519_is_zero(sh_ab) == 0i64
  print_hex32(a_pub)
  print_hex32(b_pub)
  print_hex32(sh_ab)

  // 4. Low-order / small-subgroup points & non-canonical p MUST yield all-zero shared secret
  let pt_zero: Handle = r6_alloc(32u64)
  let out_z: Handle = x25519(a_priv, pt_zero)
  geis x25519_is_zero(out_z) == 1i64
  r6_free(out_z) r6_free(pt_zero)

  let s_ord8: str = "e0eb7a7c3b41b8ae1656e3faf19fc46ada098deb9c32b1fd866205165f49b800"
  let pt_ord8: Handle = from_hex32(s_ord8)
  let out_o8: Handle = x25519(a_priv, pt_ord8)
  geis x25519_is_zero(out_o8) == 1i64
  r6_free(out_o8) r6_free(pt_ord8) r6_free(s_ord8)

  let s_ord4: str = "5f9c95bca3508c24b1d0b1559c83ef5b04445cc4581c8e86d8224eddd09f1157"
  let pt_ord4: Handle = from_hex32(s_ord4)
  let out_o4: Handle = x25519(a_priv, pt_ord4)
  geis x25519_is_zero(out_o4) == 1i64
  r6_free(out_o4) r6_free(pt_ord4) r6_free(s_ord4)

  // Non-canonical u = 2^255 - 19 (== 0 mod p)
  let s_noncan: str = "edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f"
  let pt_nc: Handle = from_hex32(s_noncan)
  let out_nc: Handle = x25519(a_priv, pt_nc)
  geis x25519_is_zero(out_nc) == 1i64
  r6_free(out_nc) r6_free(pt_nc) r6_free(s_noncan)

  // Invalid lengths fail closed with Handle(0u64)
  let short_h: Handle = r6_alloc(16u64)
  geis u64(x25519(short_h, a_pub)) == 0u64
  geis u64(x25519_base(short_h)) == 0u64
  geis x25519_is_zero(short_h) == -1i64
  r6_free(short_h)

  r6_free(a_priv) r6_free(b_priv) r6_free(a_pub) r6_free(b_pub)
  r6_free(sh_ab) r6_free(sh_ba) r6_free(s_ap) r6_free(s_bp)

  // 5. RFC 7748 Section 5.2 1-iteration and 1,000-iteration vector (start k = u = 9)
  let mut ik: Handle = r6_alloc(32u64)
  let mut iu: Handle = r6_alloc(32u64)
  r6_set8(ik, 0u64, 9i64)
  r6_set8(iu, 0u64, 9i64)
  let mut it: i64 = 0i64
  while it < 1000i64 {
    let nxt: Handle = x25519(ik, iu)
    r6_free(iu)
    iu = ik
    ik = nxt
    if it == 0i64 {
      print_hex32(ik)
    }
    it = it + 1i64
  }
  print_hex32(ik)
  r6_free(ik)
  r6_free(iu)

  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const t0 = process.hrtime.bigint();
      const { res, exePath } = compileAndRun(rc6, rt6Obj, tmp, 'test_x25519', appSrc, [modObj], [modRmi]);
      const elapsedMs = Number(process.hrtime.bigint() - t0) / 1e6;
      assert.equal(res.status, 0, `test_x25519 failed (${res.status}): ${res.stderr}`);
      assertCleanElfExe(exePath);

      const lines = res.stdout.trimEnd().split('\n');
      assert.deepEqual(lines, [
        'c3da55379de9c6908e94ea4df28d084f32eccf03491c71f754b4075577a28552', // RFC 7748 §5.2 TV1
        '95cbde9476e8907d7aade45cb4b873f88b595a68799fa152e6f8f7647aac7957', // RFC 7748 §5.2 TV2
        '8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a', // RFC 7748 §6.1 Alice pub
        'de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f', // RFC 7748 §6.1 Bob pub
        '4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742', // RFC 7748 §6.1 Shared secret
        '422c8e7a6227d7bca1350b3e2bb7279f7897b87bb6854b783c60e80311ae3079', // RFC 7748 §5.2 iter 1
        '684cf59ba83309552800ef566f2f4d3c1c3887c49360e3875f2eb94d99532c51', // RFC 7748 §5.2 iter 1,000
        '0',                                                                 // zero vheap leaks
      ]);

      // Cross-verify against Node's OpenSSL X25519 oracle on §6.1
      const refShared = x25519NodeRef(
        '77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a',
        'de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f'
      );
      assert.equal(lines[4], refShared);
      t.diagnostic(`RFC 7748 TV1/TV2/ECDH/low-order + 1000-iter vector verified in ${elapsedMs.toFixed(1)} ms (0 leaks)`);
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
