'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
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

const MODULES = [
  {
    name: 'encoding',
    modName: 's6_encoding',
    fns: [
      'base32_encode', 'base32_decode',
      'base58_encode', 'base58_decode',
      'qs_encode_component', 'qs_decode_component',
      'qs_new', 'qs_free', 'qs_count', 'qs_append', 'qs_set', 'qs_has', 'qs_get', 'qs_parse', 'qs_serialize',
    ],
  },
  {
    name: 'yaml',
    modName: 's6_yaml',
    fns: ['yaml_parse', 'yaml_free', 'yaml_count', 'yaml_has', 'yaml_get_str', 'yaml_get_i64', 'yaml_get_bool', 'yaml_list_len', 'yaml_list_get'],
  },
  {
    name: 'ecc',
    modName: 's6_ecc',
    fns: ['ecc_check_byte', 'ecc_encode', 'ecc_decode', 'xxh64', 'crc16_ccitt', 'crc16_xmodem'],
  },
];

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
  const res = spawnSync(exePath, [], { env: CLEAN_ENV, encoding: 'utf8', maxBuffer: 16 << 20, timeout: 30000 });
  return { res, objPath, exePath };
}

test('Runelle Stage-6d Encodings, YAML-Subset & SECDED/XXH64/CRC16 Stdlib (encoding, yaml, ecc)', { skip: SKIP, timeout: 240000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s6-enc-yaml-ecc-'));
  try {
    const { rc6, rt6Obj } = acquireCompiler(tmp);
    const built = {};

    await t.test('1. 4-target compile, .rmi contracts, bit-identical AArch64 .text & hygiene', () => {
      const forbiddenRe = new RegExp('blo' + 'od', 'i');
      const homePathRe = new RegExp('/home/' + 'antigravity');
      const r4Re = new RegExp('\\b' + 'r4' + '_');

      for (const m of MODULES) {
        const srcPath = path.join(STDLIB6_DIR, `${m.name}.runelle`);
        assert.ok(fs.existsSync(srcPath), `missing ${srcPath}`);
        const text = fs.readFileSync(srcPath, 'utf8');
        assert.equal(forbiddenRe.test(text), false, `${m.name}.runelle contains forbidden word`);
        assert.equal(homePathRe.test(text), false, `${m.name}.runelle contains home path`);
        assert.equal(r4Re.test(text), false, `${m.name}.runelle contains legacy stage-4 runtime reference`);

        const objPath = path.join(tmp, `${m.name}.o`);
        const rmiPath = path.join(tmp, `${m.name}.rmi`);
        mustRunRc6(rc6, [srcPath, '--lib', '--emit-rmi', rmiPath, '-o', objPath]);

        const rmiText = fs.readFileSync(rmiPath, 'utf8');
        assert.match(rmiText, /^RMI1$/m);
        assert.match(rmiText, /^HASH [0-9a-f]{16}$/m);
        assert.match(rmiText, new RegExp(`^MODULE ${m.modName}$`, 'm'));
        for (const fn of m.fns) {
          assert.match(rmiText, new RegExp(`^FN ${fn} `, 'm'), `${m.name}.rmi missing FN ${fn}`);
        }

        const winObj = path.join(tmp, `${m.name}.win64.obj`);
        const armElf = path.join(tmp, `${m.name}.arm64.elf.o`);
        const armMacho = path.join(tmp, `${m.name}.arm64.macho.o`);
        mustRunRc6(rc6, [srcPath, '--lib', '--target', 'win64-coff', '-o', winObj]);
        mustRunRc6(rc6, [srcPath, '--lib', '--target', 'arm64-elf', '-o', armElf]);
        mustRunRc6(rc6, [srcPath, '--lib', '--target', 'arm64-macho', '-o', armMacho]);

        const eText = extractTextSection('arm64-elf', fs.readFileSync(armElf));
        const mText = extractTextSection('arm64-macho', fs.readFileSync(armMacho));
        assert.ok(eText.length > 0, `${m.name} empty arm64 .text`);
        assert.ok(eText.equals(mText), `${m.name} arm64-elf vs arm64-macho .text mismatch (${eText.length}B vs ${mText.length}B)`);

        built[m.name] = { objPath, rmiPath, armTextBytes: eText.length };
      }

      const eccRmi = fs.readFileSync(built.ecc.rmiPath, 'utf8');
      assert.match(eccRmi, /^STRUCT EccWord 2 data:u64 ecc:u64$/m);
      assert.match(eccRmi, /^STRUCT EccDecode 2 data:u64 status:i64$/m);
    });

    await t.test('2. s6_encoding: RFC 4648 Base32, Bitcoin Base58 & query-string form codec', () => {
      const src = `program
extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_len(h: Handle) -> u64
extern fn r6_get8(h: Handle, idx: u64) -> i64
extern fn r6_set8(h: Handle, idx: u64, v: i64) -> i64
extern fn r6_str_eq(a: str, b: str) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_print_str(s: str) -> i64
extern fn r6_vheap_live_handles() -> u64

fn check_b32(plain: str, exp_enc: str) -> i64 {
  let enc: String = base32_encode(plain)
  geis r6_str_eq(enc, exp_enc) == 1i64
  let dec: Handle = base32_decode(enc)
  geis u64(dec) != 0u64 && r6_str_eq(dec, plain) == 1i64
  r6_free(enc) r6_free(dec) r6_free(plain) r6_free(exp_enc)
  return 0i64
}

fn check_b58(plain: str, exp_enc: str) -> i64 {
  let enc: String = base58_encode(plain)
  geis r6_str_eq(enc, exp_enc) == 1i64
  let dec: Handle = base58_decode(enc)
  geis u64(dec) != 0u64 && r6_str_eq(dec, plain) == 1i64
  r6_free(enc) r6_free(dec) r6_free(plain) r6_free(exp_enc)
  return 0i64
}

fn main() -> i64 {
  // RFC 4648 Section 10 Base32 test vectors
  check_b32("", "")
  check_b32("f", "MY======")
  check_b32("fo", "MZXQ====")
  check_b32("foo", "MZXW6===")
  check_b32("foob", "MZXW6YQ=")
  check_b32("fooba", "MZXW6YTB")
  check_b32("foobar", "MZXW6YTBOI======")

  // Base32 lowercase + unpadded decode & malformed/non-canonical rejection
  let b32_lo: str = "mzxw6ytboi"
  let b32_dec: Handle = base32_decode(b32_lo)
  let exp_fb: str = "foobar"
  geis u64(b32_dec) != 0u64 && r6_str_eq(b32_dec, exp_fb) == 1i64
  r6_free(b32_lo) r6_free(b32_dec) r6_free(exp_fb)

  let b32_bad1: str = "MZXW6==="
  let b32_bad2: str = "MZ======" // non-zero trailing pad bit
  let b32_bad3: str = "MZXW6!==" // invalid char
  let b32_bad4: str = "ABC"      // invalid tail length 3
  let ok1: Handle = base32_decode(b32_bad1)
  geis u64(ok1) != 0u64
  r6_free(ok1)
  geis u64(base32_decode(b32_bad2)) == 0u64
  geis u64(base32_decode(b32_bad3)) == 0u64
  geis u64(base32_decode(b32_bad4)) == 0u64
  r6_free(b32_bad1) r6_free(b32_bad2) r6_free(b32_bad3) r6_free(b32_bad4)

  // Bitcoin Base58 reference vectors
  check_b58("", "")
  check_b58("Hello World!", "2NEpo7TZRRrLZSi2U")
  check_b58("The quick brown fox jumps over the lazy dog.", "USm3fpXnKG5EUBx2ndxBDMPVciP5hGey2Jh4NDv6gmeo1LkMeiKrLJUUBk6Z")

  // Leading-zero binary preservation: 0x00 0x00 0x28 0x7f 0xb4 0xcd -> "11233QC4"
  let zbin: Handle = r6_alloc(6u64)
  r6_set8(zbin, 0u64, 0i64)
  r6_set8(zbin, 1u64, 0i64)
  r6_set8(zbin, 2u64, 0x28i64)
  r6_set8(zbin, 3u64, 0x7Fi64)
  r6_set8(zbin, 4u64, 0xB4i64)
  r6_set8(zbin, 5u64, 0xCDi64)
  let zenc: String = base58_encode(zbin)
  r6_print_str(zenc)
  let zdec: Handle = base58_decode(zenc)
  geis u64(zdec) != 0u64 && r6_str_eq(zdec, zbin) == 1i64
  r6_free(zbin) r6_free(zenc) r6_free(zdec)

  // All-zero bytes -> "111"
  let z3: Handle = r6_alloc(3u64)
  let z3e: String = base58_encode(z3)
  r6_print_str(z3e)
  let z3d: Handle = base58_decode(z3e)
  geis u64(z3d) != 0u64 && r6_len(z3d) == 3u64 && r6_get8(z3d, 0u64) == 0i64 && r6_get8(z3d, 2u64) == 0i64
  r6_free(z3) r6_free(z3e) r6_free(z3d)

  // Invalid Base58 characters (0, O, I, l)
  let b58_bad: str = "0OIl"
  geis u64(base58_decode(b58_bad)) == 0u64
  r6_free(b58_bad)

  // Query-string parse, get/has/set/append & serialize round-trip
  let raw_qs: str = "?name=Runelle+2.0&path=%2Fusr%2Fbin&debug&&empty="
  let q: Handle = qs_parse(raw_qs)
  r6_free(raw_qs)
  r6_print_i64(qs_count(q))

  let k_name: str = "name"
  let k_path: str = "path"
  let k_dbg: str = "debug"
  let k_miss: str = "missing"
  let v_name: String = qs_get(q, k_name)
  let v_path: String = qs_get(q, k_path)
  let v_dbg: String = qs_get(q, k_dbg)
  r6_print_str(v_name)
  r6_print_str(v_path)
  r6_print_u64(r6_len(v_dbg))
  r6_print_i64(qs_has(q, k_miss))
  r6_print_u64(u64(qs_get(q, k_miss)))

  let k_new: str = "q"
  let v_new: str = "a&b=c 100%"
  qs_set(q, k_dbg, k_new)
  qs_append(q, k_new, v_new)
  let ser: String = qs_serialize(q)
  r6_print_str(ser)

  // Parse serialized back and confirm exact round-trip of special chars
  let q2: Handle = qs_parse(ser)
  let v_rt: String = qs_get(q2, k_new)
  geis u64(v_rt) != 0u64 && r6_str_eq(v_rt, v_new) == 1i64
  r6_free(v_rt)
  qs_free(q2)

  r6_free(ser) r6_free(k_new) r6_free(v_new)
  r6_free(v_name) r6_free(v_path) r6_free(v_dbg)
  r6_free(k_name) r6_free(k_path) r6_free(k_dbg) r6_free(k_miss)
  qs_free(q)

  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'test_encoding', src, [built.encoding.objPath], [built.encoding.rmiPath]);
      assert.equal(res.status, 0, `test_encoding failed (${res.status}): ${res.stderr}`);
      assert.deepEqual(res.stdout.trim().split('\n'), [
        '11233QC4',
        '111',
        '4',
        'Runelle 2.0',
        '/usr/bin',
        '0',
        '0',
        '0',
        'name=Runelle+2.0&path=%2Fusr%2Fbin&debug=q&empty=&q=a%26b%3Dc+100%25',
        '0',
      ]);
    });

    await t.test('3. s6_yaml: nested dotted keys, - sequences, list-of-maps, flow lists, quotes, comments & typed accessors', () => {
      const yamlDoc = [
        '---',
        '# Runelle 2.0 deployment config',
        'app:',
        '  name: "Runelle #2.0\\nEngine"  # inline comment',
        "  motto: 'it''s #fast'",
        '  port: 8080 # default port',
        '  hex_port: 0x1F90',
        '  neg_offset: -42',
        '  tls:',
        '    enabled: true',
        '    strict: off',
        '    retry: YES',
        'features:',
        '  - simd',
        '  - "zero-copy"',
        "  - 'threads'",
        'tags: [alpha, "beta,2", gamma]',
        'services:',
        '  - name: auth',
        '    port: 9001',
        '  - name: search',
        '    port: 9002',
        '...',
      ].join('\n');

      const escapedYaml = yamlDoc.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');

      const src = `program
extern fn r6_free(h: Handle) -> i64
extern fn r6_str_eq(a: str, b: str) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_print_str(s: str) -> i64
extern fn r6_vheap_live_handles() -> u64

fn get_str_consume(doc: Handle, k: str) -> String {
  let out: String = yaml_get_str(doc, k)
  r6_free(k)
  return out
}

fn get_i64_consume(doc: Handle, k: str, def: i64) -> i64 {
  let out: i64 = yaml_get_i64(doc, k, def)
  r6_free(k)
  return out
}

fn get_bool_consume(doc: Handle, k: str, def: i64) -> i64 {
  let out: i64 = yaml_get_bool(doc, k, def)
  r6_free(k)
  return out
}

fn main() -> i64 {
  let raw: str = "${escapedYaml}"
  let doc: Handle = yaml_parse(raw)
  r6_free(raw)

  let name: String = get_str_consume(doc, "app.name")
  let exp_name: str = "Runelle #2.0\\nEngine"
  geis u64(name) != 0u64 && r6_str_eq(name, exp_name) == 1i64
  r6_free(name) r6_free(exp_name)

  let motto: String = get_str_consume(doc, "app.motto")
  r6_print_str(motto)
  r6_free(motto)

  r6_print_i64(get_i64_consume(doc, "app.port", -1i64))
  r6_print_i64(get_i64_consume(doc, "app.hex_port", -1i64))
  r6_print_i64(get_i64_consume(doc, "app.neg_offset", 0i64))
  r6_print_i64(get_i64_consume(doc, "app.missing", 777i64))

  r6_print_i64(get_bool_consume(doc, "app.tls.enabled", -1i64))
  r6_print_i64(get_bool_consume(doc, "app.tls.strict", -1i64))
  r6_print_i64(get_bool_consume(doc, "app.tls.retry", -1i64))
  r6_print_i64(get_bool_consume(doc, "app.tls.missing", 9i64))

  let kf: str = "features"
  r6_print_i64(yaml_list_len(doc, kf))
  let f0: String = yaml_list_get(doc, kf, 0i64)
  let f1: String = yaml_list_get(doc, kf, 1i64)
  let f2: String = yaml_list_get(doc, kf, 2i64)
  r6_print_str(f0) r6_print_str(f1) r6_print_str(f2)
  r6_print_u64(u64(yaml_list_get(doc, kf, 3i64)))
  r6_free(kf) r6_free(f0) r6_free(f1) r6_free(f2)

  let kt: str = "tags"
  r6_print_i64(yaml_list_len(doc, kt))
  let t1: String = yaml_list_get(doc, kt, 1i64)
  r6_print_str(t1)
  r6_free(kt) r6_free(t1)

  let ks: str = "services"
  r6_print_i64(yaml_list_len(doc, ks))
  r6_free(ks)
  let s0n: String = get_str_consume(doc, "services.0.name")
  let s1n: String = get_str_consume(doc, "services.1.name")
  r6_print_str(s0n)
  r6_print_i64(get_i64_consume(doc, "services.0.port", 0i64))
  r6_print_str(s1n)
  r6_print_i64(get_i64_consume(doc, "services.1.port", 0i64))
  r6_free(s0n) r6_free(s1n)

  yaml_free(doc)
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'test_yaml', src, [built.yaml.objPath], [built.yaml.rmiPath]);
      assert.equal(res.status, 0, `test_yaml failed (${res.status}): ${res.stderr}`);
      assert.deepEqual(res.stdout.trim().split('\n'), [
        "it's #fast",
        '8080',
        '8080',
        '-42',
        '777',
        '1',
        '0',
        '1',
        '9',
        '3',
        'simd',
        'zero-copy',
        'threads',
        '0',
        '3',
        'beta,2',
        '2',
        'auth',
        '9001',
        'search',
        '9002',
        '0',
      ]);
    });

    await t.test('4. s6_ecc: exhaustive Hamming(72,64) SECDED (72/72 SEC + 2556/2556 DED), XXH64 & CRC16-CCITT', () => {
      const src = `program
extern fn r6_free(h: Handle) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn test_secded_word(orig: u64) -> i64 {
  let cw: EccWord = ecc_encode(orig)
  let ok: EccDecode = ecc_decode(cw.data, cw.ecc)
  geis ok.status == 0i64 && ok.data == orig

  // Exhaustive single-bit flip across ALL 72 bits (0..63 data, 64..71 check byte)
  let mut b: u64 = 0u64
  while b < 72u64 {
    let d1: u64 = if b < 64u64 { cw.data ^ shl(1u64, b) } else { cw.data }
    let e1: u64 = if b >= 64u64 { cw.ecc ^ shl(1u64, b - 64u64) } else { cw.ecc }
    let dec: EccDecode = ecc_decode(d1, e1)
    geis dec.status == 1i64 && dec.data == orig
    b = b + 1u64
  }

  // Exhaustive double-bit flip across ALL C(72, 2) = 2,556 bit pairs
  let mut i: u64 = 0u64
  let mut ded_cnt: i64 = 0i64
  while i < 72u64 {
    let mut j: u64 = i + 1u64
    while j < 72u64 {
      let mut d2: u64 = cw.data
      let mut e2: u64 = cw.ecc
      if i < 64u64 { d2 = d2 ^ shl(1u64, i) } else { e2 = e2 ^ shl(1u64, i - 64u64) }
      if j < 64u64 { d2 = d2 ^ shl(1u64, j) } else { e2 = e2 ^ shl(1u64, j - 64u64) }
      let dec2: EccDecode = ecc_decode(d2, e2)
      geis dec2.status == 2i64
      ded_cnt = ded_cnt + 1i64
      j = j + 1u64
    }
    i = i + 1u64
  }
  return ded_cnt
}

fn main() -> i64 {
  r6_print_i64(test_secded_word(0u64))
  r6_print_i64(test_secded_word(0xFFFFFFFFFFFFFFFFu64))
  r6_print_i64(test_secded_word(0x0123456789ABCDEFu64))
  r6_print_i64(test_secded_word(0xDEADBEEFCAFEBABEu64))

  // Official XXH64 vectors (empty, short, multi-stripe >32B, seeded)
  let s_empty: str = ""
  let s_abc: str = "abc"
  let s_123: str = "123456789"
  let s_fox: str = "The quick brown fox jumps over the lazy dog"

  r6_print_u64(xxh64(s_empty, 0u64))
  r6_print_u64(xxh64(s_empty, 0x9E3779B185EBCA87u64))
  r6_print_u64(xxh64(s_abc, 0u64))
  r6_print_u64(xxh64(s_123, 0u64))
  r6_print_u64(xxh64(s_fox, 0u64))
  r6_print_u64(xxh64(s_fox, 0xCAFEBABEu64))

  // Official CRC16-CCITT (0x29B1) & CRC16-XMODEM (0x31C3)
  r6_print_u64(crc16_ccitt(s_empty))
  r6_print_u64(crc16_ccitt(s_123))
  r6_print_u64(crc16_xmodem(s_123))

  r6_free(s_empty) r6_free(s_abc) r6_free(s_123) r6_free(s_fox)
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'test_ecc', src, [built.ecc.objPath], [built.ecc.rmiPath]);
      assert.equal(res.status, 0, `test_ecc failed (${res.status}): ${res.stderr}`);
      assert.deepEqual(res.stdout.trim().split('\n'), [
        '2556',
        '2556',
        '2556',
        '2556',
        '17241709254077376921',
        '7982296497641744295',
        '4952883123889572249',
        '10139926970967174787',
        '802816344064684476',
        '14168001484313257906',
        String(0xffff),
        String(0x29b1),
        String(0x31c3),
        '0',
      ]);
    });

    await t.test('5. Combined 3-module native link, end-to-end pipeline, libc.so.6-only NEEDED & GNU_STACK RW', () => {
      const src = `program
extern fn r6_free(h: Handle) -> i64
extern fn r6_str_eq(a: str, b: str) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_print_str(s: str) -> i64
extern fn r6_vheap_live_handles() -> u64

fn main() -> i64 {
  let ysrc: str = "service:\\n  token: runelle-2.0\\n  seed: 42\\n"
  let doc: Handle = yaml_parse(ysrc)
  r6_free(ysrc)

  let k_tok: str = "service.token"
  let k_seed: str = "service.seed"
  let tok: String = yaml_get_str(doc, k_tok)
  let seed: u64 = u64(yaml_get_i64(doc, k_seed, 0i64))
  r6_free(k_tok) r6_free(k_seed)

  let b32: String = base32_encode(tok)
  let b58: String = base58_encode(tok)
  let digest: u64 = xxh64(tok, seed)
  let crc: u64 = crc16_ccitt(b32)

  // Protect digest with Hamming(72,64) SECDED, inject 1-bit flip in bit 37, recover exact digest
  let cw: EccWord = ecc_encode(digest)
  let rec: EccDecode = ecc_decode(cw.data ^ shl(1u64, 37u64), cw.ecc)
  geis rec.status == 1i64 && rec.data == digest

  let q: Handle = qs_new()
  let k1: str = "b32"
  let k2: str = "b58"
  qs_set(q, k1, b32)
  qs_set(q, k2, b58)
  let wire: String = qs_serialize(q)
  let q2: Handle = qs_parse(wire)
  let b58_rt: String = qs_get(q2, k2)
  let tok_rt: Handle = base58_decode(b58_rt)
  geis u64(tok_rt) != 0u64 && r6_str_eq(tok_rt, tok) == 1i64

  r6_print_str(b32)
  r6_print_str(b58)
  r6_print_u64(rec.data)
  r6_print_u64(crc)

  r6_free(tok) r6_free(b32) r6_free(b58) r6_free(wire) r6_free(b58_rt) r6_free(tok_rt)
  r6_free(k1) r6_free(k2)
  qs_free(q) qs_free(q2)
  yaml_free(doc)
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const allObjs = MODULES.map((m) => built[m.name].objPath);
      const allRmis = MODULES.map((m) => built[m.name].rmiPath);
      const { res, exePath } = compileAndRun(rc6, rt6Obj, tmp, 'test_combined', src, allObjs, allRmis);
      assert.equal(res.status, 0, `test_combined failed (${res.status}): ${res.stderr}`);
      const lines = res.stdout.trim().split('\n');
      assert.equal(lines.length, 5);
      assert.equal(lines[4], '0');

      const dyn = execFileSync('readelf', ['-d', exePath], { env: CLEAN_ENV, encoding: 'utf8' });
      const needed = [...dyn.matchAll(/\(NEEDED\)\s+Shared library:\s+\[([^\]]+)\]/g)].map((m) => m[1]);
      assert.deepEqual(needed, ['libc.so.6'], `expected libc.so.6 only, got ${JSON.stringify(needed)}`);

      const phdrs = execFileSync('readelf', ['-lW', exePath], { env: CLEAN_ENV, encoding: 'utf8' });
      const stackLine = phdrs.split('\n').find((l) => l.includes('GNU_STACK'));
      assert.ok(stackLine && /\bRW\b/.test(stackLine) && !/\bRWE\b/.test(stackLine), `unexpected GNU_STACK: ${stackLine}`);
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
