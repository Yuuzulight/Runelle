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

const MODULES = ['ip', 'resp', 'wal'];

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

function assertBinaryHygiene(exePath) {
  const dyn = execFileSync('readelf', ['-d', exePath], { encoding: 'utf8', env: CLEAN_ENV });
  const needed = [...dyn.matchAll(/\(NEEDED\)\s+Shared library:\s+\[([^\]]+)\]/g)].map((m) => m[1]);
  assert.deepEqual(needed, ['libc.so.6'], `expected NEEDED [libc.so.6] only, got ${JSON.stringify(needed)}`);
  const ph = execFileSync('readelf', ['-lW', exePath], { encoding: 'utf8', env: CLEAN_ENV });
  const gs = ph.split('\n').find((l) => l.includes('GNU_STACK'));
  assert.ok(gs, 'expected GNU_STACK program header');
  assert.ok(!/\bRWE\b/.test(gs), `GNU_STACK must not be executable: ${gs}`);
}

function compileAndRun(rc6, rt6Obj, tmp, name, src, modObjs, modRmis, args = []) {
  const srcPath = path.join(tmp, `${name}.runelle`);
  const objPath = path.join(tmp, `${name}.o`);
  const exePath = path.join(tmp, name);
  fs.writeFileSync(srcPath, src);
  const importArgs = [];
  for (const rmi of modRmis) {
    importArgs.push('--import-rmi', rmi);
  }
  mustRunRc6(rc6, [srcPath, ...importArgs, '-o', objPath]);
  execFileSync('gcc', ['-no-pie', objPath, ...modObjs, rt6Obj, '-o', exePath], { env: CLEAN_ENV, timeout: 30000 });
  assertBinaryHygiene(exePath);
  const res = spawnSync(exePath, args, { env: CLEAN_ENV, encoding: 'utf8', timeout: 30000 });
  return { res, objPath, exePath };
}

test('Runelle Stage-6 Net/Wire/WAL Suite: IPv4/IPv6/CIDR, RESP2/RESP3 Streaming Codec & Durable Framed WAL', { skip: SKIP, timeout: 240000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s6-wire-'));
  try {
    const { rc6, rt6Obj } = acquireCompiler(tmp);
    const modObjs = {};
    const modRmis = {};

    await t.test('1. Hygiene + 4-target compile + .rmi validation + bit-identical ARM64 .text', () => {
      const forbiddenWord = String.fromCharCode(98, 108, 111, 111, 100);
      const forbiddenRe = new RegExp(forbiddenWord, 'i');
      const homePathRe = new RegExp('/home/' + 'antigravity');
      const stage4Re = new RegExp('\\b' + 'r' + '4_');

      for (const m of MODULES) {
        const srcPath = path.join(STDLIB6_DIR, `${m}.runelle`);
        assert.ok(fs.existsSync(srcPath), `missing ${srcPath}`);
        const text = fs.readFileSync(srcPath, 'utf8');
        assert.ok(!forbiddenRe.test(text), `forbidden word in ${m}.runelle`);
        assert.ok(!homePathRe.test(text), `hardcoded home path in ${m}.runelle`);
        assert.ok(!stage4Re.test(text), `legacy runtime reference in ${m}.runelle`);

        const obj = path.join(tmp, `${m}.o`);
        const rmi = path.join(tmp, `${m}.rmi`);
        mustRunRc6(rc6, [srcPath, '--lib', '--emit-rmi', rmi, '-o', obj]);
        const rmiText = fs.readFileSync(rmi, 'utf8');
        assert.match(rmiText, /^RMI1\nHASH [0-9a-f]{16}\nMODULE s6_/);
        assert.match(rmiText, /\nEND\n$/);

        const winObj = path.join(tmp, `${m}.win64.obj`);
        const armElf = path.join(tmp, `${m}.arm64-elf.o`);
        const armMacho = path.join(tmp, `${m}.arm64-macho.o`);
        mustRunRc6(rc6, [srcPath, '--lib', '--target', 'win64-coff', '-o', winObj]);
        mustRunRc6(rc6, [srcPath, '--lib', '--target', 'arm64-elf', '-o', armElf]);
        mustRunRc6(rc6, [srcPath, '--lib', '--target', 'arm64-macho', '-o', armMacho]);

        const elfText = extractArm64Text('arm64-elf', fs.readFileSync(armElf));
        const machoText = extractArm64Text('arm64-macho', fs.readFileSync(armMacho));
        assert.ok(elfText.length > 0, `${m} arm64 .text empty`);
        assert.ok(elfText.equals(machoText), `${m} arm64-elf vs arm64-macho .text mismatch`);

        modObjs[m] = obj;
        modRmis[m] = rmi;
      }
    });

    await t.test('2. s6_ip: byte-order helpers, IPv4/IPv6 parse & RFC 5952 format, classification & CIDR4/CIDR6', () => {
      const src = `program
extern fn r6_free(h: Handle) -> i64
extern fn r6_str_eq(a: str, b: str) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn assert_v4_rt(s: str, expected: u64) -> i64 {
  let p: Ipv4Parse = ipv4_parse(s)
  geis p.ok == 1i64
  geis p.addr == expected
  let fmt: String = ipv4_format(p.addr)
  geis r6_str_eq(fmt, s) == 1i64
  r6_free(fmt)
  return 0i64
}

fn assert_v6_canon(input: str, expected_canon: str) -> i64 {
  let ip: Ipv6Addr = ipv6_parse(input)
  geis ip.ok == 1i64
  let fmt: String = ipv6_format(ip)
  geis r6_str_eq(fmt, expected_canon) == 1i64
  // Re-parse canonical output and verify identical 128-bit value
  let ip2: Ipv6Addr = ipv6_parse(fmt)
  geis ip2.ok == 1i64 && ip2.hi == ip.hi && ip2.lo == ip.lo
  r6_free(fmt)
  return 0i64
}

fn main() -> i64 {
  // 1. Network byte order
  geis htons(0x1234u64) == 0x3412u64
  geis ntohs(htons(0xABCDu64)) == 0xABCDu64
  geis htonl(0x12345678u64) == 0x78563412u64
  geis ntohl(htonl(0xDEADBEEFu64)) == 0xDEADBEEFu64
  geis hton64(0x0102030405060708u64) == 0x0807060504030201u64
  geis ntoh64(hton64(0x0123456789ABCDEFu64)) == 0x0123456789ABCDEFu64

  // 2. IPv4 parse/format/classification
  let s_lo: str = "127.0.0.1"
  let s_priv10: str = "10.20.30.40"
  let s_priv172: str = "172.16.5.9"
  let s_priv192: str = "192.168.1.254"
  let s_ll: str = "169.254.169.254"
  let s_mc: str = "224.0.0.1"
  let s_glob: str = "8.8.8.8"
  let s_zero: str = "0.0.0.0"
  let s_bc: str = "255.255.255.255"

  assert_v4_rt(s_lo, ipv4_from_octets(127i64, 0i64, 0i64, 1i64))
  assert_v4_rt(s_priv10, 0x0A141E28u64)
  assert_v4_rt(s_priv172, ipv4_from_octets(172i64, 16i64, 5i64, 9i64))
  assert_v4_rt(s_priv192, ipv4_from_octets(192i64, 168i64, 1i64, 254i64))
  assert_v4_rt(s_ll, ipv4_from_octets(169i64, 254i64, 169i64, 254i64))
  assert_v4_rt(s_mc, ipv4_from_octets(224i64, 0i64, 0i64, 1i64))
  assert_v4_rt(s_glob, 0x08080808u64)
  assert_v4_rt(s_zero, 0u64)
  assert_v4_rt(s_bc, 0xFFFFFFFFu64)

  geis ipv4_is_loopback(ipv4_parse(s_lo).addr) == 1i64
  geis ipv4_is_private(ipv4_parse(s_priv10).addr) == 1i64
  geis ipv4_is_private(ipv4_parse(s_priv172).addr) == 1i64
  geis ipv4_is_private(ipv4_parse(s_priv192).addr) == 1i64
  geis ipv4_is_private(ipv4_parse(s_glob).addr) == 0i64
  geis ipv4_is_link_local(ipv4_parse(s_ll).addr) == 1i64
  geis ipv4_is_multicast(ipv4_parse(s_mc).addr) == 1i64
  geis ipv4_is_unspecified(ipv4_parse(s_zero).addr) == 1i64
  geis ipv4_is_broadcast(ipv4_parse(s_bc).addr) == 1i64
  geis ipv4_is_global(ipv4_parse(s_glob).addr) == 1i64
  geis ipv4_is_global(ipv4_parse(s_priv10).addr) == 0i64
  geis ipv4_is_global(ipv4_parse(s_ll).addr) == 0i64
  geis ipv4_is_global(ipv4_from_octets(100i64, 64i64, 0i64, 1i64)) == 0i64

  // Invalid IPv4 strings
  let bad1: str = "01.2.3.4"
  let bad2: str = "1.2.3.256"
  let bad3: str = "1.2.3"
  let bad4: str = "1.2.3.4.5"
  let bad5: str = ""
  geis ipv4_parse(bad1).ok == 0i64
  geis ipv4_parse(bad2).ok == 0i64
  geis ipv4_parse(bad3).ok == 0i64
  geis ipv4_parse(bad4).ok == 0i64
  geis ipv4_parse(bad5).ok == 0i64
  r6_free(bad1) r6_free(bad2) r6_free(bad3) r6_free(bad4) r6_free(bad5)

  // 3. CIDR4 subnet matching
  let c4_s1: str = "192.168.1.99/24"
  let c4_1: Cidr4 = ipv4_cidr_parse(c4_s1)
  geis c4_1.ok == 1i64 && c4_1.prefix_len == 24i64 && c4_1.network == ipv4_from_octets(192i64, 168i64, 1i64, 0i64)
  geis ipv4_cidr_contains(c4_1, ipv4_parse(s_priv192).addr) == 1i64
  geis ipv4_cidr_contains(c4_1, ipv4_from_octets(192i64, 168i64, 2i64, 1i64)) == 0i64

  let c4_all_s: str = "0.0.0.0/0"
  let c4_all: Cidr4 = ipv4_cidr_parse(c4_all_s)
  geis c4_all.ok == 1i64 && ipv4_cidr_contains(c4_all, ipv4_parse(s_glob).addr) == 1i64

  let c4_host_s: str = "8.8.8.8/32"
  let c4_host: Cidr4 = ipv4_cidr_parse(c4_host_s)
  geis ipv4_cidr_contains(c4_host, 0x08080808u64) == 1i64
  geis ipv4_cidr_contains(c4_host, 0x08080809u64) == 0i64

  let c4_bad: str = "10.0.0.0/33"
  geis ipv4_cidr_parse(c4_bad).ok == 0i64
  r6_free(c4_s1) r6_free(c4_all_s) r6_free(c4_host_s) r6_free(c4_bad)
  r6_free(s_lo) r6_free(s_priv10) r6_free(s_priv172) r6_free(s_priv192)
  r6_free(s_ll) r6_free(s_mc) r6_free(s_glob) r6_free(s_zero) r6_free(s_bc)

  // 4. IPv6 parse, RFC 5952 canonical formatting, classification & CIDR6
  let v6_lo: str = "::1"
  let v6_un: str = "::"
  let v6_full: str = "2001:0db8:0000:0000:0000:ff00:0042:8329"
  let v6_full_c: str = "2001:db8::ff00:42:8329"
  let v6_tie: str = "2001:db8:0:0:1:0:0:1"
  let v6_tie_c: str = "2001:db8::1:0:0:1"
  let v6_one0: str = "2001:db8:0:1:1:1:1:1"
  let v6_v4m: str = "::ffff:192.0.2.128"
  let v6_v4m_c: str = "::ffff:c000:280"
  let v6_ll: str = "fe80::1"
  let v6_ula: str = "fd12:3456:789a::1"
  let v6_mc: str = "ff02::1"

  assert_v6_canon(v6_lo, v6_lo)
  assert_v6_canon(v6_un, v6_un)
  assert_v6_canon(v6_full, v6_full_c)
  assert_v6_canon(v6_tie, v6_tie_c)
  assert_v6_canon(v6_one0, v6_one0)
  assert_v6_canon(v6_v4m, v6_v4m_c)
  assert_v6_canon(v6_ll, v6_ll)
  assert_v6_canon(v6_ula, v6_ula)
  assert_v6_canon(v6_mc, v6_mc)

  geis ipv6_is_loopback(ipv6_parse(v6_lo)) == 1i64
  geis ipv6_is_unspecified(ipv6_parse(v6_un)) == 1i64
  geis ipv6_is_link_local(ipv6_parse(v6_ll)) == 1i64
  geis ipv6_is_unique_local(ipv6_parse(v6_ula)) == 1i64
  geis ipv6_is_multicast(ipv6_parse(v6_mc)) == 1i64
  geis ipv6_is_ipv4_mapped(ipv6_parse(v6_v4m)) == 1i64
  geis ipv6_is_private(ipv6_parse(v6_lo)) == 1i64
  geis ipv6_is_private(ipv6_parse(v6_ula)) == 1i64
  geis ipv6_is_private(ipv6_parse(v6_ll)) == 1i64
  geis ipv6_is_private(ipv6_parse(v6_full)) == 0i64

  // Invalid IPv6 strings
  let b6_1: str = "2001::db8::1"
  let b6_2: str = ":1"
  let b6_3: str = "1:2:3:4:5:6:7"
  let b6_4: str = "gggg::1"
  let b6_5: str = "1:2:3:4:5:6:7:8::"
  geis ipv6_parse(b6_1).ok == 0i64
  geis ipv6_parse(b6_2).ok == 0i64
  geis ipv6_parse(b6_3).ok == 0i64
  geis ipv6_parse(b6_4).ok == 0i64
  geis ipv6_parse(b6_5).ok == 0i64
  r6_free(b6_1) r6_free(b6_2) r6_free(b6_3) r6_free(b6_4) r6_free(b6_5)

  // CIDR6 matching (<64, ==64, >64, /0, /128)
  let c6_32_s: str = "2001:db8::/32"
  let c6_32: Cidr6 = ipv6_cidr_parse(c6_32_s)
  geis c6_32.ok == 1i64 && ipv6_cidr_contains(c6_32, ipv6_parse(v6_full)) == 1i64
  geis ipv6_cidr_contains(c6_32, ipv6_parse(v6_ula)) == 0i64

  let c6_120_s: str = "2001:db8::100/120"
  let c6_120: Cidr6 = ipv6_cidr_parse(c6_120_s)
  let v6_in120: str = "2001:db8::1ff"
  let v6_out120: str = "2001:db8::200"
  geis ipv6_cidr_contains(c6_120, ipv6_parse(v6_in120)) == 1i64
  geis ipv6_cidr_contains(c6_120, ipv6_parse(v6_out120)) == 0i64

  let c6_128_s: str = "::1/128"
  let c6_128: Cidr6 = ipv6_cidr_parse(c6_128_s)
  geis ipv6_cidr_contains(c6_128, ipv6_parse(v6_lo)) == 1i64
  geis ipv6_cidr_contains(c6_128, ipv6_parse(v6_un)) == 0i64

  let c6_0_s: str = "::/0"
  let c6_0: Cidr6 = ipv6_cidr_parse(c6_0_s)
  geis ipv6_cidr_contains(c6_0, ipv6_parse(v6_mc)) == 1i64

  r6_free(c6_32_s) r6_free(c6_120_s) r6_free(v6_in120) r6_free(v6_out120) r6_free(c6_128_s) r6_free(c6_0_s)
  r6_free(v6_lo) r6_free(v6_un) r6_free(v6_full) r6_free(v6_full_c)
  r6_free(v6_tie) r6_free(v6_tie_c) r6_free(v6_one0) r6_free(v6_v4m) r6_free(v6_v4m_c)
  r6_free(v6_ll) r6_free(v6_ula) r6_free(v6_mc)

  r6_print_i64(100i64)
  let live: u64 = r6_vheap_live_handles()
  r6_print_u64(live)
  geis live == 0u64
  return 0i64
}
`;
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'test_ip', src, [modObjs.ip], [modRmis.ip]);
      assert.equal(res.status, 0, `test_ip failed (${res.status}): ${res.stderr}`);
      assert.deepEqual(res.stdout.trim().split('\n'), ['100', '0']);
    });

    await t.test('3. s6_resp: RESP2/RESP3 frame codec, binary-safe bulk, streaming pipeline & partial/error handling', () => {
      const src = `program
extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_len(h: Handle) -> u64
extern fn r6_set8(h: Handle, idx: u64, v: i64) -> i64
extern fn r6_get8(h: Handle, idx: u64) -> i64
extern fn r6_str_eq(a: str, b: str) -> i64
extern fn r6_str_concat(a: str, b: str) -> Handle
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn main() -> i64 {
  // 1. Simple string, error, integers (incl. INT64_MIN / INT64_MAX), null, RESP3 bool/double
  let s_ok: str = "OK"
  let w_ok: Handle = resp_encode_simple(s_ok)
  let e_ok: str = "+OK\\r\\n"
  geis r6_str_eq(w_ok, e_ok) == 1i64
  let p_ok: RespParse = resp_parse(w_ok)
  geis p_ok.status == 1i64 && p_ok.consumed == 5u64 && resp_kind(p_ok.frame) == 1i64
  geis r6_str_eq(resp_str(p_ok.frame), s_ok) == 1i64
  resp_free(p_ok.frame) r6_free(w_ok) r6_free(e_ok) r6_free(s_ok)

  let s_err: str = "ERR bad key"
  let w_err: Handle = resp_encode_error(s_err)
  let p_err: RespParse = resp_parse(w_err)
  geis p_err.status == 1i64 && resp_kind(p_err.frame) == 2i64 && r6_str_eq(resp_str(p_err.frame), s_err) == 1i64
  resp_free(p_err.frame) r6_free(w_err) r6_free(s_err)

  // INT64_MIN = -9223372036854775808 = -9223372036854775807 - 1
  let imin: i64 = -9223372036854775807i64 - 1i64
  let imax: i64 = 9223372036854775807i64
  let w_imin: Handle = resp_encode_int(imin)
  let p_imin: RespParse = resp_parse(w_imin)
  geis p_imin.status == 1i64 && resp_kind(p_imin.frame) == 3i64 && resp_int(p_imin.frame) == imin
  resp_free(p_imin.frame) r6_free(w_imin)

  let w_imax: Handle = resp_encode_int(imax)
  let p_imax: RespParse = resp_parse(w_imax)
  geis p_imax.status == 1i64 && resp_int(p_imax.frame) == imax
  resp_free(p_imax.frame) r6_free(w_imax)

  // Binary-safe bulk string containing CRLF and NUL byte
  let bin: Handle = r6_alloc(6u64)
  r6_set8(bin, 0u64, 65i64) // A
  r6_set8(bin, 1u64, 13i64) // CR
  r6_set8(bin, 2u64, 10i64) // LF
  r6_set8(bin, 3u64, 0i64)  // NUL
  r6_set8(bin, 4u64, 66i64) // B
  r6_set8(bin, 5u64, 255i64)
  let w_bin: Handle = resp_encode_bulk(bin)
  let p_bin: RespParse = resp_parse(w_bin)
  geis p_bin.status == 1i64 && resp_kind(p_bin.frame) == 4i64
  geis r6_len(resp_str(p_bin.frame)) == 6u64
  geis r6_get8(resp_str(p_bin.frame), 3u64) == 0i64
  geis r6_get8(resp_str(p_bin.frame), 5u64) == 255i64
  resp_free(p_bin.frame) r6_free(w_bin) r6_free(bin)

  // RESP2 null & RESP3 null/bool/double
  let w_n2: Handle = resp_encode_null()
  let p_n2: RespParse = resp_parse(w_n2)
  geis p_n2.status == 1i64 && resp_kind(p_n2.frame) == 5i64
  resp_free(p_n2.frame) r6_free(w_n2)

  let w_n3: Handle = resp_encode_null3()
  let p_n3: RespParse = resp_parse(w_n3)
  geis p_n3.status == 1i64 && resp_kind(p_n3.frame) == 5i64
  resp_free(p_n3.frame) r6_free(w_n3)

  let w_bt: Handle = resp_encode_bool(1i64)
  let w_bf: Handle = resp_encode_bool(0i64)
  let p_bt: RespParse = resp_parse(w_bt)
  let p_bf: RespParse = resp_parse(w_bf)
  geis p_bt.status == 1i64 && resp_kind(p_bt.frame) == 7i64 && resp_int(p_bt.frame) == 1i64
  geis p_bf.status == 1i64 && resp_kind(p_bf.frame) == 7i64 && resp_int(p_bf.frame) == 0i64
  resp_free(p_bt.frame) resp_free(p_bf.frame) r6_free(w_bt) r6_free(w_bf)

  let s_pi: str = "3.14159"
  let w_dbl: Handle = resp_encode_double_str(s_pi)
  let p_dbl: RespParse = resp_parse(w_dbl)
  geis p_dbl.status == 1i64 && resp_kind(p_dbl.frame) == 8i64 && r6_str_eq(resp_str(p_dbl.frame), s_pi) == 1i64
  resp_free(p_dbl.frame) r6_free(w_dbl) r6_free(s_pi)

  // 2. Nested Array + RESP3 Map round-trip via resp_encode_frame
  let mp: Handle = resp_frame_map(2i64)
  let k1: str = "cmd"
  let v1: str = "SET"
  let k2: str = "args"
  let sub_arr: Handle = resp_frame_array(2i64)
  let a0: str = "user:1"
  resp_array_push(sub_arr, resp_frame_bulk(a0))
  resp_array_push(sub_arr, resp_frame_int(99i64))
  resp_map_put(mp, resp_frame_simple(k1), resp_frame_bulk(v1))
  resp_map_put(mp, resp_frame_simple(k2), sub_arr)

  let w_mp: Handle = resp_encode_frame(mp)
  let p_mp: RespParse = resp_parse(w_mp)
  geis p_mp.status == 1i64 && p_mp.consumed == r6_len(w_mp)
  geis resp_kind(p_mp.frame) == 9i64 && resp_len(p_mp.frame) == 2i64
  geis r6_str_eq(resp_str(resp_map_key(p_mp.frame, 0i64)), k1) == 1i64
  geis r6_str_eq(resp_str(resp_map_val(p_mp.frame, 0i64)), v1) == 1i64
  let parsed_arr: Handle = resp_map_val(p_mp.frame, 1i64)
  geis resp_kind(parsed_arr) == 6i64 && resp_len(parsed_arr) == 2i64
  geis r6_str_eq(resp_str(resp_array_get(parsed_arr, 0i64)), a0) == 1i64
  geis resp_int(resp_array_get(parsed_arr, 1i64)) == 99i64
  resp_free(mp) resp_free(p_mp.frame) r6_free(w_mp)
  r6_free(k1) r6_free(v1) r6_free(k2) r6_free(a0)

  // 3. Streaming pipeline: 3 complete frames + 1 truncated nested array in one buffer
  let f1: str = "+PONG\\r\\n"
  let f2: str = ":12345\\r\\n"
  let f3: str = "$4\\r\\nwire\\r\\n"
  let f4_partial: str = "*2\\r\\n+half\\r\\n$5\\r\\nhi"
  let s12: Handle = r6_str_concat(f1, f2)
  let s123: Handle = r6_str_concat(s12, f3)
  let stream: Handle = r6_str_concat(s123, f4_partial)
  r6_free(f1) r6_free(f2) r6_free(f3) r6_free(f4_partial) r6_free(s12) r6_free(s123)

  let mut off: u64 = 0u64
  let r1: RespParse = resp_parse_at(stream, off)
  geis r1.status == 1i64 && resp_kind(r1.frame) == 1i64
  off = off + r1.consumed
  resp_free(r1.frame)

  let r2: RespParse = resp_parse_at(stream, off)
  geis r2.status == 1i64 && resp_int(r2.frame) == 12345i64
  off = off + r2.consumed
  resp_free(r2.frame)

  let r3: RespParse = resp_parse_at(stream, off)
  geis r3.status == 1i64 && resp_kind(r3.frame) == 4i64 && r6_len(resp_str(r3.frame)) == 4u64
  off = off + r3.consumed
  resp_free(r3.frame)

  // Truncated 4th frame returns INCOMPLETE (0) with 0 leaked handles
  let r4: RespParse = resp_parse_at(stream, off)
  geis r4.status == 0i64 && r4.consumed == 0u64 && u64(r4.frame) == 0u64
  r6_free(stream)

  // 4. Malformed frames return ERROR (-1) with 0 leaked handles
  let bad_a: str = "!bad\\r\\n"
  let bad_b: str = ":notanint\\r\\n"
  let bad_c: str = "#z\\r\\n"
  let bad_d: str = "$3\\r\\nabcXX"
  geis resp_parse(bad_a).status == -1i64
  geis resp_parse(bad_b).status == -1i64
  geis resp_parse(bad_c).status == -1i64
  geis resp_parse(bad_d).status == -1i64
  r6_free(bad_a) r6_free(bad_b) r6_free(bad_c) r6_free(bad_d)

  r6_print_i64(200i64)
  let live: u64 = r6_vheap_live_handles()
  r6_print_u64(live)
  geis live == 0u64
  return 0i64
}
`;
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'test_resp', src, [modObjs.resp], [modRmis.resp]);
      assert.equal(res.status, 0, `test_resp failed (${res.status}): ${res.stderr}`);
      assert.deepEqual(res.stdout.trim().split('\n'), ['200', '0']);
    });

    await t.test('4. s6_wal: IEEE CRC32 vector, monotonic LSN, file persistence & torn-tail/bit-flip crash recovery', () => {
      const walPath = path.join(tmp, 'ledger.wal');
      const src = `program
extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_len(h: Handle) -> u64
extern fn r6_get8(h: Handle, idx: u64) -> i64
extern fn r6_set8(h: Handle, idx: u64, v: i64) -> i64
extern fn r6_copy(dst: Handle, dst_off: u64, src: Handle, src_off: u64, n: u64) -> i64
extern fn r6_str_eq(a: str, b: str) -> i64
extern fn r6_argv(i: i64) -> Handle
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn main() -> i64 {
  // 1. Official IEEE 802.3 CRC32 vector: "123456789" == 0xCBF43926
  let vec: str = "123456789"
  let crc: u64 = wal_crc32_bytes(vec, 0u64, 9u64)
  geis crc == 0xCBF43926u64
  r6_free(vec)

  // 2. Append 10 records (incl. 0-byte empty & 5000-byte big record forcing r6_realloc)
  let w: Handle = wal_new()
  let mut i: i64 = 1i64
  while i <= 8i64 {
    let rec_buf: Handle = r6_alloc(16u64)
    let mut k: u64 = 0u64
    while k < 16u64 {
      r6_set8(rec_buf, k, (i * 17i64 + i64(k)) & 255i64)
      k = k + 1u64
    }
    let lsn: u64 = wal_append(w, rec_buf)
    geis lsn == u64(i)
    r6_free(rec_buf)
    i = i + 1i64
  }
  // Record 9: empty 0-byte payload
  let empty_p: Handle = r6_alloc(0u64)
  geis wal_append(w, empty_p) == 9u64
  r6_free(empty_p)
  // Record 10: 5000-byte payload
  let big_p: Handle = r6_alloc(5000u64)
  let mut bi: u64 = 0u64
  while bi < 5000u64 {
    r6_set8(big_p, bi, i64((bi * 31u64 + 7u64) & 255u64))
    bi = bi + 1u64
  }
  geis wal_append(w, big_p) == 10u64
  geis wal_count(w) == 10i64
  geis wal_last_lsn(w) == 10u64

  // 3. Flush to disk and cleanly reopen
  let path_h: Handle = r6_argv(1i64)
  geis wal_flush_file(w, path_h) == 0i64
  let r_clean: WalRecover = wal_open_file(path_h)
  geis r_clean.ok == 1i64 && r_clean.valid_records == 10i64 && r_clean.truncated_bytes == 0i64
  geis wal_last_lsn(r_clean.wal) == 10u64
  geis wal_record_lsn(r_clean.wal, 0i64) == 1u64
  geis wal_record_lsn(r_clean.wal, 9i64) == 10u64
  let got_big: Handle = wal_record_payload(r_clean.wal, 9i64)
  geis r6_str_eq(got_big, big_p) == 1i64
  r6_free(got_big)
  r6_free(big_p)
  wal_free(r_clean.wal)

  let snap: Handle = wal_serialize(w)
  let snap_len: u64 = r6_len(snap)
  wal_free(w)

  // 4. Crash Recovery A: torn payload (slice off last 5 bytes of record 10)
  let torn_pay: Handle = r6_alloc(snap_len - 5u64)
  r6_copy(torn_pay, 0u64, snap, 0u64, snap_len - 5u64)
  let rec_a: WalRecover = wal_recover_bytes(torn_pay)
  r6_free(torn_pay)
  geis rec_a.ok == 1i64 && rec_a.valid_records == 9i64
  // Frame 10 was 24 + 5000 = 5024 bytes; minus 5 torn off = 5019 truncated tail bytes!
  geis rec_a.truncated_bytes == 5019i64
  geis wal_last_lsn(rec_a.wal) == 9u64
  // Append new record 10 after recovery and re-flush cleanly!
  let after_rec: str = "post-crash-commit"
  geis wal_append(rec_a.wal, after_rec) == 10u64
  geis wal_flush_file(rec_a.wal, path_h) == 0i64
  wal_free(rec_a.wal)
  let rec_a2: WalRecover = wal_open_file(path_h)
  geis rec_a2.ok == 1i64 && rec_a2.valid_records == 10i64 && rec_a2.truncated_bytes == 0i64
  let p10: Handle = wal_record_payload(rec_a2.wal, 9i64)
  geis r6_str_eq(p10, after_rec) == 1i64
  r6_free(p10) r6_free(after_rec)
  wal_free(rec_a2.wal)

  // 5. Crash Recovery B: torn 11-byte garbage tail after valid WAL
  let torn_hdr: Handle = r6_alloc(snap_len + 11u64)
  r6_copy(torn_hdr, 0u64, snap, 0u64, snap_len)
  r6_set8(torn_hdr, snap_len, 82i64)
  let rec_b: WalRecover = wal_recover_bytes(torn_hdr)
  r6_free(torn_hdr)
  geis rec_b.ok == 1i64 && rec_b.valid_records == 10i64 && rec_b.truncated_bytes == 11i64
  wal_free(rec_b.wal)

  // 6. Crash Recovery C: 1-bit flip inside record 7 payload (offset = 16 + 6*40 + 24 = 280)
  let flip_pay: Handle = r6_alloc(snap_len)
  r6_copy(flip_pay, 0u64, snap, 0u64, snap_len)
  r6_set8(flip_pay, 280u64, r6_get8(flip_pay, 280u64) ^ 1i64)
  let rec_c: WalRecover = wal_recover_bytes(flip_pay)
  r6_free(flip_pay)
  geis rec_c.ok == 1i64 && rec_c.valid_records == 6i64 && rec_c.truncated_bytes > 0i64
  wal_free(rec_c.wal)

  // 7. Crash Recovery D: 1-bit flip inside record 5 LSN header (offset = 16 + 4*40 + 8 = 184)
  let flip_lsn: Handle = r6_alloc(snap_len)
  r6_copy(flip_lsn, 0u64, snap, 0u64, snap_len)
  r6_set8(flip_lsn, 184u64, r6_get8(flip_lsn, 184u64) ^ 4i64)
  let rec_d: WalRecover = wal_recover_bytes(flip_lsn)
  r6_free(flip_lsn)
  geis rec_d.ok == 1i64 && rec_d.valid_records == 4i64 && rec_d.truncated_bytes > 0i64
  wal_free(rec_d.wal)

  // 8. Corrupt file header rejected cleanly
  let bad_hdr: str = "BADMAGIC12345678"
  let rec_bad: WalRecover = wal_recover_bytes(bad_hdr)
  geis rec_bad.ok == 0i64 && u64(rec_bad.wal) == 0u64
  r6_free(bad_hdr)

  r6_free(snap)
  r6_free(path_h)

  r6_print_i64(300i64)
  let live: u64 = r6_vheap_live_handles()
  r6_print_u64(live)
  geis live == 0u64
  return 0i64
}
`;
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'test_wal', src, [modObjs.wal], [modRmis.wal], [walPath]);
      assert.equal(res.status, 0, `test_wal failed (${res.status}): ${res.stderr}`);
      assert.deepEqual(res.stdout.trim().split('\n'), ['300', '0']);
    });

    await t.test('5. Combined 3-module link (s6_ip + s6_resp + s6_wal): CIDR gate -> RESP frame -> WAL crash recovery', () => {
      const walPath = path.join(tmp, 'combined.wal');
      const src = `program
extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_len(h: Handle) -> u64
extern fn r6_copy(dst: Handle, dst_off: u64, src: Handle, src_off: u64, n: u64) -> i64
extern fn r6_str_eq(a: str, b: str) -> i64
extern fn r6_argv(i: i64) -> Handle
extern fn r6_file_write(path: str, data: Handle) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn main() -> i64 {
  let path_h: Handle = r6_argv(1i64)
  let net_s: str = "10.42.0.0/16"
  let cli_s: str = "10.42.7.19"
  let cidr: Cidr4 = ipv4_cidr_parse(net_s)
  let cli: Ipv4Parse = ipv4_parse(cli_s)
  geis cidr.ok == 1i64 && cli.ok == 1i64 && ipv4_cidr_contains(cidr, cli.addr) == 1i64
  let cli_fmt: String = ipv4_format(cli.addr)

  // Encode RESP3 command array ["ALLOW", "10.42.7.19", 443]
  let cmd: Handle = resp_frame_array(3i64)
  let tag_allow: str = "ALLOW"
  resp_array_push(cmd, resp_frame_simple(tag_allow))
  resp_array_push(cmd, resp_frame_bulk(cli_fmt))
  resp_array_push(cmd, resp_frame_int(i64(htons(ntohs(443u64)))))
  let wire: Handle = resp_encode_frame(cmd)
  resp_free(cmd)

  // Persist to WAL, simulate torn tail on disk, recover, re-parse RESP frame
  let w: Handle = wal_new()
  geis wal_append(w, wire) == 1u64
  let snap: Handle = wal_serialize(w)
  let slen: u64 = r6_len(snap)
  let torn: Handle = r6_alloc(slen + 9u64)
  r6_copy(torn, 0u64, snap, 0u64, slen)
  geis r6_file_write(path_h, torn) == 0i64
  r6_free(torn) r6_free(snap) wal_free(w)

  let rec: WalRecover = wal_open_file(path_h)
  geis rec.ok == 1i64 && rec.valid_records == 1i64 && rec.truncated_bytes == 9i64
  let pay: Handle = wal_record_payload(rec.wal, 0i64)
  let pr: RespParse = resp_parse(pay)
  geis pr.status == 1i64 && resp_kind(pr.frame) == 6i64 && resp_len(pr.frame) == 3i64
  geis r6_str_eq(resp_str(resp_array_get(pr.frame, 0i64)), tag_allow) == 1i64
  geis r6_str_eq(resp_str(resp_array_get(pr.frame, 1i64)), cli_s) == 1i64
  geis resp_int(resp_array_get(pr.frame, 2i64)) == 443i64

  resp_free(pr.frame) r6_free(pay) wal_free(rec.wal)
  r6_free(wire) r6_free(tag_allow) r6_free(cli_fmt) r6_free(cli_s) r6_free(net_s) r6_free(path_h)

  r6_print_i64(443i64)
  let live: u64 = r6_vheap_live_handles()
  r6_print_u64(live)
  geis live == 0u64
  return 0i64
}
`;
      const { res } = compileAndRun(
        rc6,
        rt6Obj,
        tmp,
        'test_combined_wire',
        src,
        [modObjs.ip, modObjs.resp, modObjs.wal],
        [modRmis.ip, modRmis.resp, modRmis.wal],
        [walPath]
      );
      assert.equal(res.status, 0, `test_combined_wire failed (${res.status}): ${res.stderr}`);
      assert.deepEqual(res.stdout.trim().split('\n'), ['443', '0']);
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
