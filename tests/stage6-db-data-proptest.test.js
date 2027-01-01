'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const STAGE4_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage4');
const STAGE6_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage6');
const STDLIB6_DIR = path.join(REPO_ROOT, 'stdlib', 'stage6');

const RT4_SRC = path.join(STAGE4_DIR, 'runtime-stage4.c');
const RC4_OPT_SRC = path.join(STAGE4_DIR, 'runellec4-opt.runelle');
const RT6_VHEAP_SRC = path.join(STAGE6_DIR, 'runtime-stage6-vheap.c');
const RC6_SSA_SRC = path.join(STAGE6_DIR, 'runellec6-ssa.runelle');
const RC6_SELFHOST_SRC = path.join(STAGE6_DIR, 'runellec6-selfhost.runelle');

const BTREE_SRC = path.join(STDLIB6_DIR, 'btree.runelle');
const TOML_SRC = path.join(STDLIB6_DIR, 'toml.runelle');
const URL_SRC = path.join(STDLIB6_DIR, 'url.runelle');
const PROPTEST_SRC = path.join(STDLIB6_DIR, 'proptest.runelle');

const SHARED_RC6 = '/tmp/rc6_shared/rc6_3';
const SHARED_RT6 = '/tmp/rc6_shared/runtime-stage6-vheap.o';

const SKIP = process.platform !== 'linux' || process.arch !== 'x64';
const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };

function mustRunRc6(compiler, args) {
  const res = spawnSync(compiler, args, { env: CLEAN_ENV, timeout: 60000 });
  assert.equal(
    res.status,
    0,
    `${path.basename(compiler)} ${args.join(' ')} failed (${res.status}): ${res.stderr ? res.stderr.toString() : ''}`
  );
  return res;
}

function ensureToolchain(tmp) {
  if (fs.existsSync(SHARED_RC6) && fs.existsSync(SHARED_RT6)) {
    return { rc6: SHARED_RC6, rt6Obj: SHARED_RT6 };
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
  throw new Error(`Unsupported target ${target}`);
}

function assertCleanElfExe(exePath) {
  const ph = execFileSync('readelf', ['-lW', exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  assert.match(ph, /GNU_STACK.* RW /, `${exePath} missing GNU_STACK RW`);
  const dyn = execFileSync('readelf', ['-d', exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  const needed = dyn.split('\n').filter((l) => l.includes('(NEEDED)'));
  assert.equal(needed.length, 1, `expected libc.so.6 only in ${exePath}, got: ${needed.join(', ')}`);
  assert.match(needed[0], /\[libc\.so\.6\]/);
  const nm = execFileSync('nm', [exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  assert.doesNotMatch(nm, /\br4_/, `${exePath} must not reference Stage-4 r4_* symbols`);
}

function compileAndRun(rc6, rt6Obj, tmp, name, src, extraObjs = [], rmiFiles = []) {
  const sp = path.join(tmp, `${name}.runelle`);
  const op = path.join(tmp, `${name}.o`);
  const ep = path.join(tmp, name);
  fs.writeFileSync(sp, src);
  const rmiArgs = [];
  for (const r of rmiFiles) {
    rmiArgs.push('--import-rmi', r);
  }
  mustRunRc6(rc6, [sp, ...rmiArgs, '-o', op]);
  execFileSync('gcc', ['-no-pie', op, ...extraObjs, rt6Obj, '-Wl,-z,noexecstack', '-o', ep], {
    env: CLEAN_ENV,
    timeout: 30000,
  });
  assertCleanElfExe(ep);
  const res = spawnSync(ep, [], { env: CLEAN_ENV, encoding: 'utf8', timeout: 20000 });
  return { res, objPath: op, exePath: ep };
}

test('Stage-6 Stdlib: B+Tree + WAL, TOML manifest parser, RFC 3986 URL + SSRF checker, and Proptest/DST', { skip: SKIP, timeout: 240000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s6-db-data-'));
  try {
    const { rc6, rt6Obj } = ensureToolchain(tmp);

    const mods = [
      { key: 'btree', modName: 's6_btree', src: BTREE_SRC },
      { key: 'toml', modName: 's6_toml', src: TOML_SRC },
      { key: 'url', modName: 's6_url', src: URL_SRC },
      { key: 'proptest', modName: 's6_proptest', src: PROPTEST_SRC },
    ];
    const built = {};

    await t.test('1. Separate compilation (--lib --emit-rmi), 4-target emit, bit-identical ARM64 .text & zero r4_* deps', () => {
      for (const m of mods) {
        const obj = path.join(tmp, `${m.key}.o`);
        const rmi = path.join(tmp, `${m.key}.rmi`);
        mustRunRc6(rc6, [m.src, '--lib', '--emit-rmi', rmi, '-o', obj]);
        const x64Buf = fs.readFileSync(obj);
        assert.equal(x64Buf.readUInt16LE(18), 62, `${m.key}.o must be x86-64 ELF (e_machine=62)`);
        const rmiText = fs.readFileSync(rmi, 'utf8');
        assert.match(rmiText, new RegExp(`^MODULE ${m.modName}$`, 'm'), `missing MODULE ${m.modName} in ${rmi}`);
        const nmOut = execFileSync('nm', [obj], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
        assert.doesNotMatch(nmOut, /\br4_/, `${m.key}.o must not reference Stage-4 r4_* symbols`);
        built[m.key] = { obj, rmi, rmiText, size: x64Buf.length };
      }
      assert.match(built.btree.rmiText, /^FN btree_encode_wal 1 Handle -> Handle$/m);
      assert.match(built.btree.rmiText, /^FN btree_decode_wal 1 Handle -> Handle$/m);
      assert.match(built.toml.rmiText, /^FN toml_parse 1 Handle -> Handle$/m);
      assert.match(built.url.rmiText, /^FN url_is_safe_public 1 Handle -> i64$/m);
      assert.match(built.proptest.rmiText, /^FN proptest_shrink_i64 2 u64 i64 -> i64$/m);
      assert.match(built.proptest.rmiText, /^FN dst_should_fault 2 Handle i64 -> i64$/m);

      // Verify clean 4-target cross-OS emission + bit-identical ARM64 .text between arm64-elf and arm64-macho
      for (const m of mods) {
        const winObj = path.join(tmp, `${m.key}.win64-coff.o`);
        const a64Elf = path.join(tmp, `${m.key}.arm64-elf.o`);
        const a64Macho = path.join(tmp, `${m.key}.arm64-macho.o`);
        mustRunRc6(rc6, [m.src, '--lib', '--target', 'win64-coff', '-o', winObj]);
        mustRunRc6(rc6, [m.src, '--lib', '--target', 'arm64-elf', '-o', a64Elf]);
        mustRunRc6(rc6, [m.src, '--lib', '--target', 'arm64-macho', '-o', a64Macho]);

        const winBuf = fs.readFileSync(winObj);
        const elfBuf = fs.readFileSync(a64Elf);
        const machoBuf = fs.readFileSync(a64Macho);
        assert.equal(winBuf.readUInt16LE(0), 0x8664, `${m.key} win64-coff must be AMD64 COFF`);
        assert.equal(elfBuf.readUInt16LE(18), 183, `${m.key} arm64-elf must be AArch64 ELF (e_machine=183)`);
        assert.equal(machoBuf.readUInt32LE(0), 0xfeedfacf, `${m.key} arm64-macho must be 64-bit Mach-O`);

        const elfText = extractArm64Text('arm64-elf', elfBuf);
        const machoText = extractArm64Text('arm64-macho', machoBuf);
        assert.ok(
          elfText.length > 0 && elfText.equals(machoText),
          `${m.key}: arm64-elf (${elfText.length}B) vs arm64-macho (${machoText.length}B) .text mismatch`
        );
      }
    });

    await t.test('2. s6_btree: 500-key insert/update/delete/range, crash-safe WAL + corruption rejection, blob store & 0 leaks', () => {
      const harness = `program
extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_len(h: Handle) -> u64
extern fn r6_get8(h: Handle, idx: u64) -> i64
extern fn r6_set8(h: Handle, idx: u64, v: i64) -> i64
extern fn r6_str_eq(a: str, b: str) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn clone_trunc(src: Handle, new_len: u64) -> Handle {
  let out: Handle = r6_alloc(new_len)
  let mut i: u64 = 0u64
  while i < new_len {
    r6_set8(out, i, r6_get8(src, i))
    i = i + 1u64
  }
  return out
}

fn main() -> i64 {
  let db: Handle = btree_new()

  // Insert 500 keys in scrambled order covering [-250 .. 249]
  // gcd(197, 500) == 1 so every key in [-250 .. 249] is visited exactly once
  let mut i: i64 = 0i64
  let mut ins_ok: i64 = 1i64
  while i < 500i64 {
    let idx: i64 = (i * 197i64 + 13i64) % 500i64
    let k: i64 = idx - 250i64
    let v: i64 = k * 3i64 + 7i64
    if btree_put(db, k, v) != 1i64 { ins_ok = 0i64 }
    i = i + 1i64
  }
  r6_print_i64(ins_ok)
  r6_print_i64(btree_len(db))
  r6_print_i64(btree_min_key(db))
  r6_print_i64(btree_max_key(db))

  // Verify all 500 keys present + missing keys absent
  let mut get_ok: i64 = 1i64
  let mut k: i64 = -250i64
  while k <= 249i64 {
    if btree_has(db, k) != 1i64 || btree_get(db, k) != k * 3i64 + 7i64 {
      get_ok = 0i64
    }
    k = k + 1i64
  }
  if btree_has(db, -251i64) != 0i64 || btree_has(db, 250i64) != 0i64 { get_ok = 0i64 }
  r6_print_i64(get_ok)

  // Update 100 existing keys [0..99] -> k * 10 + 1
  let mut upd_ok: i64 = 1i64
  k = 0i64
  while k < 100i64 {
    if btree_put(db, k, k * 10i64 + 1i64) != 0i64 { upd_ok = 0i64 }
    k = k + 1i64
  }
  r6_print_i64(upd_ok)
  r6_print_i64(btree_len(db))

  // Range queries before deletions
  r6_print_i64(btree_range_count(db, -100i64, 99i64))
  r6_print_i64(btree_range_sum(db, 0i64, 99i64))
  r6_print_i64(btree_range_sum(db, -50i64, -1i64))
  r6_print_i64(btree_range_count(db, 50i64, 10i64))

  // Delete 200 distinct keys: [-250..-201], [200..249], and even keys in [-100..98]
  let mut del_ok: i64 = 1i64
  k = -250i64
  while k <= -201i64 {
    if btree_del(db, k) != 1i64 { del_ok = 0i64 }
    k = k + 1i64
  }
  k = 200i64
  while k <= 249i64 {
    if btree_del(db, k) != 1i64 { del_ok = 0i64 }
    k = k + 1i64
  }
  k = -100i64
  while k <= 98i64 {
    if btree_del(db, k) != 1i64 { del_ok = 0i64 }
    k = k + 2i64
  }
  // Deleting already-deleted key returns 0
  if btree_del(db, -250i64) != 0i64 || btree_del(db, 0i64) != 0i64 { del_ok = 0i64 }
  r6_print_i64(del_ok)
  r6_print_i64(btree_len(db))
  r6_print_i64(btree_min_key(db))
  r6_print_i64(btree_max_key(db))
  r6_print_i64(btree_range_count(db, -200i64, 199i64))

  // WAL snapshot encode & crash-safe decode
  let wal: Handle = btree_encode_wal(db)
  let db2: Handle = btree_decode_wal(wal)
  let mut wal_ok: i64 = 1i64
  if u64(db2) == 0u64 { wal_ok = 0i64 }
  if btree_len(db2) != 300i64 { wal_ok = 0i64 }
  if btree_min_key(db2) != -200i64 || btree_max_key(db2) != 199i64 { wal_ok = 0i64 }
  let sum1: i64 = btree_range_sum(db, -200i64, 199i64)
  let sum2: i64 = btree_range_sum(db2, -200i64, 199i64)
  if sum1 != sum2 { wal_ok = 0i64 }
  k = -200i64
  while k <= 199i64 {
    if btree_has(db, k) != btree_has(db2, k) { wal_ok = 0i64 }
    if btree_has(db, k) != 0i64 && btree_get(db, k) != btree_get(db2, k) { wal_ok = 0i64 }
    k = k + 1i64
  }
  r6_print_i64(wal_ok)

  // Corruption & truncation rejection tests
  let wlen: u64 = r6_len(wal)
  let mut corrupt_rejected: i64 = 1i64
  // 1) Truncated by 1 byte
  let t1: Handle = clone_trunc(wal, wlen - 1u64)
  if u64(btree_decode_wal(t1)) != 0u64 { corrupt_rejected = 0i64 }
  r6_free(t1)
  // 2) Truncated by 16 bytes
  let t2: Handle = clone_trunc(wal, wlen - 16u64)
  if u64(btree_decode_wal(t2)) != 0u64 { corrupt_rejected = 0i64 }
  r6_free(t2)
  // 3) 1-bit flip in payload
  let bad_p: Handle = clone_trunc(wal, wlen)
  r6_set8(bad_p, 40u64, r6_get8(bad_p, 40u64) ^ 1i64)
  if u64(btree_decode_wal(bad_p)) != 0u64 { corrupt_rejected = 0i64 }
  r6_free(bad_p)
  // 4) 1-bit flip in checksum
  let bad_c: Handle = clone_trunc(wal, wlen)
  r6_set8(bad_c, wlen - 1u64, r6_get8(bad_c, wlen - 1u64) ^ 0x80i64)
  if u64(btree_decode_wal(bad_c)) != 0u64 { corrupt_rejected = 0i64 }
  r6_free(bad_c)
  // 5) Bad magic
  let bad_m: Handle = clone_trunc(wal, wlen)
  r6_set8(bad_m, 0u64, 0i64)
  if u64(btree_decode_wal(bad_m)) != 0u64 { corrupt_rejected = 0i64 }
  r6_free(bad_m)
  r6_print_i64(corrupt_rejected)

  // Delete all remaining keys in db2 down to 0, then re-insert
  k = -200i64
  while k <= 199i64 {
    btree_del(db2, k)
    k = k + 1i64
  }
  let empty_len: i64 = btree_len(db2)
  btree_put(db2, 777i64, 888i64)
  let reinsert_ok: i64 = if empty_len == 0i64 && btree_len(db2) == 1i64 && btree_get(db2, 777i64) == 888i64 { 1i64 } else { 0i64 }
  r6_print_i64(reinsert_ok)

  r6_free(wal)
  btree_free(db)
  btree_free(db2)

  // Blob store (i64 -> Handle) round-trip + overwrite + delete
  let bdb: Handle = btree_blob_new()
  let s1: str = "alpha"
  let s2: str = "beta-payload"
  let s1_new: str = "ALPHA-UPDATED"
  btree_blob_put(bdb, 10i64, s1)
  btree_blob_put(bdb, 20i64, s2)
  btree_blob_put(bdb, 10i64, s1_new)
  let g1: Handle = btree_blob_get(bdb, 10i64)
  let g2: Handle = btree_blob_get(bdb, 20i64)
  let blob_ok: i64 = if btree_blob_len(bdb) == 2i64 && r6_str_eq(g1, s1_new) == 1i64 && r6_str_eq(g2, s2) == 1i64 && btree_blob_del(bdb, 20i64) == 1i64 && btree_blob_has(bdb, 20i64) == 0i64 { 1i64 } else { 0i64 }
  r6_print_i64(blob_ok)
  r6_free(s1)
  r6_free(s2)
  r6_free(s1_new)
  r6_free(g1)
  r6_free(g2)
  btree_blob_free(bdb)

  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'test_btree', harness, [built.btree.obj], [built.btree.rmi]);
      assert.equal(res.status, 0, `test_btree failed (${res.status}): ${res.stderr}`);
      assert.deepEqual(res.stdout.trim().split('\n'), [
        '1',     // ins_ok
        '500',   // len
        '-250',  // min
        '249',   // max
        '1',     // get_ok
        '1',     // upd_ok
        '500',   // len after updates
        '200',   // range_count(-100, 99)
        '49600', // range_sum(0, 99)
        '-3475', // range_sum(-50, -1)
        '0',     // inverted range count
        '1',     // del_ok
        '300',   // len after 200 deletes
        '-200',  // new min
        '199',   // new max
        '300',   // range_count(-200, 199)
        '1',     // wal_ok
        '1',     // corrupt_rejected
        '1',     // reinsert_ok
        '1',     // blob_ok
        '0',     // r6_vheap_live_handles() == 0
      ]);
    });

    await t.test('3. s6_toml: realistic runelle.toml manifest, escapes, arrays, types, errors & 0 leaks', () => {
      const harness = `program
extern fn r6_free(h: Handle) -> i64
extern fn r6_str_eq(a: str, b: str) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn check_str(doc: Handle, key: str, exp: str) -> i64 {
  let v: Handle = toml_get_str(doc, key)
  if u64(v) == 0u64 { return 0i64 }
  let ok: i64 = r6_str_eq(v, exp)
  r6_free(v)
  return ok
}

fn check_arr_item(doc: Handle, key: str, idx: i64, exp: str) -> i64 {
  let v: Handle = toml_get_array_str(doc, key, idx)
  if u64(v) == 0u64 { return 0i64 }
  let ok: i64 = r6_str_eq(v, exp)
  r6_free(v)
  return ok
}

fn main() -> i64 {
  let src: str = "# Runelle 2.0 Manifest\\nmanifest_version = 2\\n\\n[package]\\nname = \\"runelle-agent-db\\"\\nversion = \\"2.0.0-rc1\\" # trailing comment\\ndescription = \\"Line1\\\\nTab\\\\t\\\\\\"Quoted\\\\\\"\\\\\\\\Slash\\"\\nedition = 2027\\nnegative_offset = -42\\npublished = true\\ndeprecated = false\\nkeywords = [\\"stage6\\", \\"btree\\", \\"embedded\\", \\"dst\\"]\\nempty_list = []\\n\\n[build]\\nopt_level = 3\\nsimd = true\\ntargets = [\\"x64-elf\\", \\"arm64-elf\\", \\"win64-coff\\", \\"arm64-macho\\"]\\n\\n[tool.runelle]\\nmax_handles = 1_000_000\\nstrict_ssrf = true\\n"
  let doc: Handle = toml_parse(src)
  r6_free(src)

  r6_print_i64(if u64(doc) != 0u64 { 1i64 } else { 0i64 })
  r6_print_i64(toml_count(doc))

  let k_mv: str = "manifest_version"
  let k_name: str = "package.name"
  let k_ver: str = "package.version"
  let k_desc: str = "package.description"
  let k_ed: str = "package.edition"
  let k_neg: str = "package.negative_offset"
  let k_pub: str = "package.published"
  let k_dep: str = "package.deprecated"
  let k_kw: str = "package.keywords"
  let k_emp: str = "package.empty_list"
  let k_opt: str = "build.opt_level"
  let k_simd: str = "build.simd"
  let k_tgt: str = "build.targets"
  let k_mh: str = "tool.runelle.max_handles"
  let k_ssrf: str = "tool.runelle.strict_ssrf"
  let k_miss: str = "package.missing"

  let e_name: str = "runelle-agent-db"
  let e_ver: str = "2.0.0-rc1"
  let e_desc: str = "Line1\\nTab\\t\\"Quoted\\"\\\\Slash"
  let e_kw_join: str = "stage6,btree,embedded,dst"
  let e_kw0: str = "stage6"
  let e_kw3: str = "dst"
  let e_tgt3: str = "arm64-macho"

  r6_print_i64(toml_has(doc, k_name))
  r6_print_i64(toml_has(doc, k_miss))
  r6_print_i64(check_str(doc, k_name, e_name))
  r6_print_i64(check_str(doc, k_ver, e_ver))
  r6_print_i64(check_str(doc, k_desc, e_desc))
  r6_print_i64(check_str(doc, k_kw, e_kw_join))
  r6_print_i64(toml_get_array_len(doc, k_kw))
  r6_print_i64(check_arr_item(doc, k_kw, 0i64, e_kw0))
  r6_print_i64(check_arr_item(doc, k_kw, 3i64, e_kw3))
  r6_print_i64(toml_get_array_len(doc, k_emp))
  r6_print_i64(check_arr_item(doc, k_tgt, 3i64, e_tgt3))

  r6_print_i64(toml_get_i64(doc, k_mv, -1i64))
  r6_print_i64(toml_get_i64(doc, k_ed, -1i64))
  r6_print_i64(toml_get_i64(doc, k_neg, 0i64))
  r6_print_i64(toml_get_i64(doc, k_opt, -1i64))
  r6_print_i64(toml_get_i64(doc, k_mh, -1i64))
  r6_print_i64(toml_get_i64(doc, k_miss, -999i64))
  r6_print_i64(toml_get_i64(doc, k_name, -777i64))

  r6_print_i64(toml_get_bool(doc, k_pub, -1i64))
  r6_print_i64(toml_get_bool(doc, k_dep, -1i64))
  r6_print_i64(toml_get_bool(doc, k_simd, -1i64))
  r6_print_i64(toml_get_bool(doc, k_ssrf, -1i64))
  r6_print_i64(toml_get_bool(doc, k_miss, 1i64))

  // Malformed TOML must fail cleanly with Handle(0) and zero leaks
  let bad1: str = "[unclosed\\nx = 1\\n"
  let bad2: str = "x = \\"unterminated\\n"
  let bad3: str = "flag = tru\\n"
  let bad_ok: i64 = if u64(toml_parse(bad1)) == 0u64 && u64(toml_parse(bad2)) == 0u64 && u64(toml_parse(bad3)) == 0u64 { 1i64 } else { 0i64 }
  r6_print_i64(bad_ok)

  r6_free(bad1) r6_free(bad2) r6_free(bad3)
  r6_free(k_mv) r6_free(k_name) r6_free(k_ver) r6_free(k_desc) r6_free(k_ed) r6_free(k_neg)
  r6_free(k_pub) r6_free(k_dep) r6_free(k_kw) r6_free(k_emp) r6_free(k_opt) r6_free(k_simd)
  r6_free(k_tgt) r6_free(k_mh) r6_free(k_ssrf) r6_free(k_miss)
  r6_free(e_name) r6_free(e_ver) r6_free(e_desc) r6_free(e_kw_join) r6_free(e_kw0) r6_free(e_kw3) r6_free(e_tgt3)
  toml_free(doc)

  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'test_toml', harness, [built.toml.obj], [built.toml.rmi]);
      assert.equal(res.status, 0, `test_toml failed (${res.status}): ${res.stderr}`);
      assert.deepEqual(res.stdout.trim().split('\n'), [
        '1',        // doc != 0
        '15',       // toml_count (1 top-level + 9 package + 3 build + 2 tool.runelle = 15)
        '1',        // has package.name
        '0',        // has package.missing
        '1',        // package.name
        '1',        // package.version
        '1',        // package.description escapes
        '1',        // package.keywords joined
        '4',        // package.keywords len
        '1',        // keywords[0]
        '1',        // keywords[3]
        '0',        // empty_list len
        '1',        // build.targets[3]
        '2',        // manifest_version
        '2027',     // edition
        '-42',      // negative_offset
        '3',        // opt_level
        '1000000',  // max_handles
        '-999',     // missing i64 default
        '-777',     // type-mismatch i64 default
        '1',        // published
        '0',        // deprecated
        '1',        // simd
        '1',        // strict_ssrf
        '1',        // missing bool default
        '1',        // malformed rejected
        '0',        // r6_vheap_live_handles() == 0
      ]);
    });

    await t.test('4. s6_url: RFC 3986 parse, percent codec, comprehensive SSRF policy & 0 leaks', () => {
      const harness = `program
extern fn r6_free(h: Handle) -> i64
extern fn r6_str_eq(a: str, b: str) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn check_ssrf(raw: str) -> i64 {
  let u: Handle = url_parse(raw)
  if u64(u) == 0u64 { return 0i64 }
  let safe: i64 = url_is_safe_public(u)
  url_free(u)
  return safe
}

fn main() -> i64 {
  // 1. Full RFC 3986 parse with mixed-case scheme/host, userinfo, port, path, query, fragment
  let s_full: str = "HTTPS://user:pw@API.Example.COM:8443/v1/items?x=1&y=2#top"
  let u_full: Handle = url_parse(s_full)
  let e_sch: str = "https"
  let e_host: str = "api.example.com"
  let e_path: str = "/v1/items"
  let e_qry: str = "x=1&y=2"
  let e_frag: str = "top"
  let parse_ok: i64 = if u64(u_full) != 0u64 && r6_str_eq(url_scheme(u_full), e_sch) == 1i64 && r6_str_eq(url_host(u_full), e_host) == 1i64 && url_port(u_full) == 8443i64 && r6_str_eq(url_path(u_full), e_path) == 1i64 && r6_str_eq(url_query(u_full), e_qry) == 1i64 && r6_str_eq(url_fragment(u_full), e_frag) == 1i64 { 1i64 } else { 0i64 }
  r6_print_i64(parse_ok)
  r6_print_i64(url_is_safe_public(u_full))
  url_free(u_full)
  r6_free(s_full) r6_free(e_sch) r6_free(e_host) r6_free(e_path) r6_free(e_qry) r6_free(e_frag)

  // 2. IPv6 literal parsing
  let s_v6: str = "http://[::1]:8080/health"
  let u_v6: Handle = url_parse(s_v6)
  let e_v6h: str = "[::1]"
  let e_v6p: str = "/health"
  let v6_ok: i64 = if u64(u_v6) != 0u64 && r6_str_eq(url_host(u_v6), e_v6h) == 1i64 && url_port(u_v6) == 8080i64 && r6_str_eq(url_path(u_v6), e_v6p) == 1i64 && url_is_safe_public(u_v6) == 0i64 { 1i64 } else { 0i64 }
  r6_print_i64(v6_ok)
  url_free(u_v6)
  r6_free(s_v6) r6_free(e_v6h) r6_free(e_v6p)

  // 3. Percent encode & decode round-trip
  let raw_p: str = "hello world/a?b=c&d=100%~_-."
  let exp_enc: str = "hello%20world%2Fa%3Fb%3Dc%26d%3D100%25~_-."
  let enc: Handle = url_pct_encode(raw_p)
  let dec: Handle = url_pct_decode(enc)
  let low_enc: str = "a%2fb%3dc%20%7e"
  let low_exp: str = "a/b=c ~"
  let low_dec: Handle = url_pct_decode(low_enc)
  let pct_ok: i64 = if r6_str_eq(enc, exp_enc) == 1i64 && r6_str_eq(dec, raw_p) == 1i64 && r6_str_eq(low_dec, low_exp) == 1i64 { 1i64 } else { 0i64 }
  r6_print_i64(pct_ok)
  r6_free(raw_p) r6_free(exp_enc) r6_free(enc) r6_free(dec) r6_free(low_enc) r6_free(low_exp) r6_free(low_dec)

  // 4. SSRF allowed public URLs (all must return 1)
  let p1: str = "https://api.example.com:8443/v1?x=1"
  let p2: str = "http://runelle.dev/docs"
  let p3: str = "https://1.1.1.1/dns-query"
  let p4: str = "http://172.32.0.1/public"
  let p5: str = "https://[2606:4700:4700::1111]/"
  let allow_ok: i64 = if check_ssrf(p1) == 1i64 && check_ssrf(p2) == 1i64 && check_ssrf(p3) == 1i64 && check_ssrf(p4) == 1i64 && check_ssrf(p5) == 1i64 { 1i64 } else { 0i64 }
  r6_print_i64(allow_ok)
  r6_free(p1) r6_free(p2) r6_free(p3) r6_free(p4) r6_free(p5)

  // 5. SSRF blocked internal/private/loopback/metadata/non-http URLs (all must return 0)
  let b1: str = "http://127.0.0.1/"
  let b2: str = "http://169.254.169.254/latest/meta-data/"
  let b3: str = "http://10.0.0.1/admin"
  let b4: str = "http://192.168.1.1/"
  let b5: str = "http://172.16.0.5/"
  let b6: str = "http://172.31.255.254/"
  let b7: str = "http://0.0.0.0/"
  let b8: str = "http://localhost:3000/"
  let b9: str = "http://sub.localhost/secret"
  let b10: str = "http://[::1]:8080/"
  let b11: str = "http://[fe80::1]/"
  let b12: str = "http://[fc00::1]/"
  let b13: str = "http://[::ffff:127.0.0.1]/"
  let b14: str = "file:///etc/passwd"
  let b15: str = "javascript:alert(1)"
  let b16: str = "data:text/html,<h1>x</h1>"
  let b17: str = "http://2130706433/"
  let b18: str = "http://0177.0.0.1/"

  let mut blk_sum: i64 = 0i64
  blk_sum = blk_sum + check_ssrf(b1) + check_ssrf(b2) + check_ssrf(b3) + check_ssrf(b4)
  blk_sum = blk_sum + check_ssrf(b5) + check_ssrf(b6) + check_ssrf(b7) + check_ssrf(b8)
  blk_sum = blk_sum + check_ssrf(b9) + check_ssrf(b10) + check_ssrf(b11) + check_ssrf(b12)
  blk_sum = blk_sum + check_ssrf(b13) + check_ssrf(b14) + check_ssrf(b15) + check_ssrf(b16)
  blk_sum = blk_sum + check_ssrf(b17) + check_ssrf(b18)
  r6_print_i64(blk_sum)

  r6_free(b1) r6_free(b2) r6_free(b3) r6_free(b4) r6_free(b5) r6_free(b6)
  r6_free(b7) r6_free(b8) r6_free(b9) r6_free(b10) r6_free(b11) r6_free(b12)
  r6_free(b13) r6_free(b14) r6_free(b15) r6_free(b16) r6_free(b17) r6_free(b18)

  // 6. Malformed URLs return Handle(0) cleanly
  let m1: str = "not-a-url"
  let m2: str = "http://[::1/broken"
  let m3: str = "http://example.com:99999/"
  let bad_ok: i64 = if u64(url_parse(m1)) == 0u64 && u64(url_parse(m2)) == 0u64 && u64(url_parse(m3)) == 0u64 { 1i64 } else { 0i64 }
  r6_print_i64(bad_ok)
  r6_free(m1) r6_free(m2) r6_free(m3)

  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'test_url', harness, [built.url.obj], [built.url.rmi]);
      assert.equal(res.status, 0, `test_url failed (${res.status}): ${res.stderr}`);
      assert.deepEqual(res.stdout.trim().split('\n'), [
        '1', // parse_ok
        '1', // u_full safe
        '1', // v6_ok
        '1', // pct_ok
        '1', // allow_ok
        '0', // blk_sum == 0 (all 18 SSRF vectors blocked!)
        '1', // bad_ok
        '0', // r6_vheap_live_handles() == 0
      ]);
    });

    await t.test('5. s6_proptest + s6_btree DST integration: SplitMix64, fn-ptr shrinker, PropResult, deterministic replay & 0 leaks', () => {
      const harness = `program
extern fn r6_free(h: Handle) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn prop_lt_42(x: i64) -> i64 {
  if x < 42i64 { return 1i64 }
  return 0i64
}

fn prop_gt_neg37(x: i64) -> i64 {
  if x > -37i64 { return 1i64 }
  return 0i64
}

fn prop_always_fail(x: i64) -> i64 {
  return 0i64
}

fn prop_always_pass(x: i64) -> i64 {
  if x - x == 0i64 { return 1i64 }
  return 0i64
}

fn run_dst_sim(seed: u64) -> u64 {
  let dst: Handle = dst_new(seed)
  let mut db: Handle = btree_new()
  let mut wal: Handle = btree_encode_wal(db)
  let mut h: u64 = 14695981039346656037u64
  let mut step: i64 = 0i64
  while step < 200i64 {
    let dt: i64 = dst_range_i64(dst, 5i64, 50i64)
    let now: i64 = dst_advance_ms(dst, dt)
    let fault: i64 = dst_should_fault(dst, 150000i64)
    let key: i64 = dst_range_i64(dst, 0i64, 31i64)
    if fault != 0i64 {
      // Simulate crash + WAL recovery
      btree_free(db)
      db = btree_decode_wal(wal)
    } else {
      btree_put(db, key, now)
      r6_free(wal)
      wal = btree_encode_wal(db)
    }
    let mix: u64 = u64(now) ^ shl(u64(fault), 32u64) ^ u64(btree_len(db))
    h = (h ^ mix) * 1099511628211u64
    step = step + 1i64
  }
  let fcnt: i64 = dst_fault_count(dst)
  let final_now: i64 = dst_now_ms(dst)
  r6_free(wal)
  btree_free(db)
  dst_free(dst)
  return h ^ u64(fcnt) ^ shl(u64(final_now), 16u64)
}

fn main() -> i64 {
  // 1. Exact SplitMix64 reference vector for seed 0: 0xe220a8397b1dcdaf (16294208416658607535)
  let r0: Handle = rng_new(0u64)
  r6_print_u64(rng_next_u64(r0))

  // Verify rng_range_i64 stays strictly within [-50, 50] and spans both signs
  let mut in_bounds: i64 = 1i64
  let mut saw_neg: i64 = 0i64
  let mut saw_pos: i64 = 0i64
  let mut i: i64 = 0i64
  while i < 500i64 {
    let v: i64 = rng_range_i64(r0, -50i64, 50i64)
    if v < -50i64 || v > 50i64 { in_bounds = 0i64 }
    if v < 0i64 { saw_neg = 1i64 }
    if v > 0i64 { saw_pos = 1i64 }
    i = i + 1i64
  }
  rng_free(r0)
  r6_print_i64(if in_bounds == 1i64 && saw_neg == 1i64 && saw_pos == 1i64 { 1i64 } else { 0i64 })

  // 2. Binary-search integer shrinking using Stage-6c fn(i64) -> i64 function pointers across .rmi
  r6_print_i64(proptest_shrink_i64(prop_lt_42, 987654i64))
  r6_print_i64(proptest_shrink_i64(prop_gt_neg37, -500000i64))
  r6_print_i64(proptest_shrink_i64(prop_always_fail, 12345i64))

  // 3. Full property runner returning sret PropResult
  let pr_pass: PropResult = proptest_check_i64(prop_always_pass, 42u64, 200i64, -1000i64, 1000i64)
  r6_print_i64(pr_pass.passed)
  r6_print_i64(pr_pass.trials_run)

  let pr_fail: PropResult = proptest_check_i64(prop_lt_42, 99u64, 500i64, 0i64, 10000i64)
  r6_print_i64(pr_fail.passed)
  r6_print_i64(pr_fail.shrunk_val)

  // 4. DST virtual clock & fault-rate extremes
  let d0: Handle = dst_new(12345u64)
  let t0: i64 = dst_now_ms(d0)
  let t1: i64 = dst_advance_ms(d0, 250i64)
  let f_never: i64 = dst_should_fault(d0, 0i64)
  let f_always: i64 = dst_should_fault(d0, 1000000i64)
  let dst_basic_ok: i64 = if t0 == 0i64 && t1 == 250i64 && dst_now_ms(d0) == 250i64 && f_never == 0i64 && f_always == 1i64 && dst_fault_count(d0) == 1i64 { 1i64 } else { 0i64 }
  dst_free(d0)
  r6_print_i64(dst_basic_ok)

  // 5. Deterministic DST replay (identical seed => bit-identical trace; different seed => distinct trace)
  let sim_a: u64 = run_dst_sim(0xDEADBEEF12345678u64)
  let sim_b: u64 = run_dst_sim(0xDEADBEEF12345678u64)
  let sim_c: u64 = run_dst_sim(0xCAFEBABE87654321u64)
  r6_print_i64(if sim_a == sim_b && sim_a != sim_c { 1i64 } else { 0i64 })

  // All 4 modules linked cleanly in one binary test happens below too; verify 0 leaks here!
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      // Link ALL 4 modules together here to also prove zero symbol collisions across all 4 .o files!
      const { res } = compileAndRun(
        rc6,
        rt6Obj,
        tmp,
        'test_proptest_all4',
        harness,
        [built.btree.obj, built.toml.obj, built.url.obj, built.proptest.obj],
        [built.btree.rmi, built.toml.rmi, built.url.rmi, built.proptest.rmi]
      );
      assert.equal(res.status, 0, `test_proptest_all4 failed (${res.status}): ${res.stderr}`);
      assert.deepEqual(res.stdout.trim().split('\n'), [
        '16294208416658607535', // SplitMix64(0) == 0xe220a8397b1dcdaf
        '1',                    // rng_range_i64 bounds & sign coverage
        '42',                   // shrunk positive threshold
        '-37',                  // shrunk negative threshold
        '0',                    // shrunk always-fail -> 0
        '1',                    // pr_pass.passed
        '200',                  // pr_pass.trials_run
        '0',                    // pr_fail.passed
        '42',                   // pr_fail.shrunk_val
        '1',                    // dst_basic_ok
        '1',                    // deterministic replay exact match & seed sensitivity
        '0',                    // r6_vheap_live_handles() == 0
      ]);
    });

    await t.test('6. Source hygiene across all 5 owned files (0 forbidden names, 0 home paths, 0 r4_* in stdlib)', () => {
      const forbiddenLang = new RegExp(['b', 'l', 'o', 'o', 'd'].join(''), 'i');
      const forbiddenHome = '/' + ['home', 'antigravity'].join('/');
      const ownedFiles = [BTREE_SRC, TOML_SRC, URL_SRC, PROPTEST_SRC, __filename];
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
