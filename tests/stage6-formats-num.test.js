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
  { name: 'bigint', modName: 's6_bigint', fns: ['big_from_u64', 'big_from_hex', 'big_to_hex', 'big_free', 'big_cmp', 'big_add', 'big_sub', 'big_mul', 'big_mod', 'big_modpow'] },
  { name: 'decimal', modName: 's6_decimal', fns: ['dec_from_i64', 'dec_parse', 'dec_format', 'dec_add', 'dec_sub', 'dec_mul', 'dec_div', 'dec_round_cents'] },
  { name: 'time', modName: 's6_time', fns: ['is_leap_year', 'days_in_month', 'epoch_to_datetime', 'datetime_to_epoch', 'datetime_format_iso8601', 'datetime_parse_iso8601'] },
  { name: 'binpack', modName: 's6_binpack', fns: ['zigzag_encode', 'zigzag_decode', 'uleb128_encode', 'uleb128_decode', 'pack_writer_new', 'pack_writer_free', 'pack_writer_write_u64', 'pack_writer_write_i64', 'pack_writer_write_str', 'pack_writer_finish', 'pack_reader_new', 'pack_reader_free', 'pack_reader_read_u64', 'pack_reader_read_i64', 'pack_reader_read_str'] },
  { name: 'uuid', modName: 's6_uuid', fns: ['uuid_v7', 'uuid_v4', 'uuid_format', 'uuid_parse', 'uuid_version', 'uuid_cmp'] },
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

function modPowBigInt(base, exp, mod) {
  if (mod === 1n) return 0n;
  let res = 1n;
  let b = base % mod;
  let e = exp;
  while (e > 0n) {
    if ((e & 1n) === 1n) res = (res * b) % mod;
    e >>= 1n;
    b = (b * b) % mod;
  }
  return res;
}

test('Runelle Stage-6d Numeric & Format Stdlib (bigint, decimal, time, binpack, uuid)', { skip: SKIP, timeout: 240000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s6-formats-num-'));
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

      assert.match(fs.readFileSync(built.time.rmiPath, 'utf8'), /^STRUCT DateTime 6 year:i64 month:i64 day:i64 hour:i64 min:i64 sec:i64$/m);
      assert.match(fs.readFileSync(built.binpack.rmiPath, 'utf8'), /^STRUCT LebDecode 2 val:u64 next_off:u64$/m);
    });

    await t.test('2. s6_bigint: arbitrary-precision arithmetic, 256-bit big_modpow & safety traps', () => {
      // Exact reference vectors via JS BigInt
      const secpP = 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn;
      const base256 = 0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n;
      const exp256 = 0xdeadbeefcafebabe0123456789abcdef112233445566778899aabbccddeeff01n;
      const expFermat = secpP - 1n;
      const expectedModPow = modPowBigInt(base256, exp256, secpP).toString(16);
      const expectedProd = (base256 * exp256).toString(16);
      const expectedSum = (base256 + exp256).toString(16);
      const expectedDiff = (exp256 - base256).toString(16);
      const expectedMod = ((base256 * exp256) % secpP).toString(16);

      const src = `program
extern fn r6_free(h: Handle) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_print_str(s: str) -> i64
extern fn r6_vheap_live_handles() -> u64

fn print_big(h: Handle) -> i64 {
  let hx: String = big_to_hex(h)
  r6_print_str(hx)
  r6_free(hx)
  return 0i64
}

fn main() -> i64 {
  let z: Handle = big_from_u64(0u64)
  let u1: Handle = big_from_u64(0xFFFFFFFFFFFFFFFFu64)
  print_big(z)
  print_big(u1)

  let sh_p: str = "0x${secpP.toString(16)}"
  let sh_b: str = "0x${base256.toString(16)}"
  let sh_e: str = "${exp256.toString(16)}"
  let sh_f: str = "${expFermat.toString(16)}"
  let bp: Handle = big_from_hex(sh_p)
  let bb: Handle = big_from_hex(sh_b)
  let be: Handle = big_from_hex(sh_e)
  let bf: Handle = big_from_hex(sh_f)
  r6_free(sh_p) r6_free(sh_b) r6_free(sh_e) r6_free(sh_f)

  r6_print_i64(big_cmp(bb, be))
  r6_print_i64(big_cmp(be, bb))
  r6_print_i64(big_cmp(bp, bp))

  let bsum: Handle = big_add(bb, be)
  let bdiff: Handle = big_sub(be, bb)
  let bprod: Handle = big_mul(bb, be)
  let bmod: Handle = big_mod(bprod, bp)
  let bpow: Handle = big_modpow(bb, be, bp)
  let bfermat: Handle = big_modpow(bb, bf, bp)
  let bpow0: Handle = big_modpow(bb, z, bp)
  let b1: Handle = big_from_u64(1u64)
  let bmod1: Handle = big_modpow(bb, be, b1)

  print_big(bsum)
  print_big(bdiff)
  print_big(bprod)
  print_big(bmod)
  print_big(bpow)
  print_big(bfermat)
  print_big(bpow0)
  print_big(bmod1)

  big_free(z) big_free(u1) big_free(bp) big_free(bb) big_free(be) big_free(bf)
  big_free(bsum) big_free(bdiff) big_free(bprod) big_free(bmod)
  big_free(bpow) big_free(bfermat) big_free(bpow0) big_free(b1) big_free(bmod1)
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'test_bigint', src, [built.bigint.objPath], [built.bigint.rmiPath]);
      assert.equal(res.status, 0, `test_bigint failed (${res.status}): ${res.stderr}`);
      assert.deepEqual(res.stdout.trim().split('\n'), [
        '0',
        'ffffffffffffffff',
        '-1',
        '1',
        '0',
        expectedSum,
        expectedDiff,
        expectedProd,
        expectedMod,
        expectedModPow,
        '1',
        '1',
        '0',
        '0',
      ]);

      // Safety traps: unsigned big_sub underflow & big_mod by zero -> exit 2
      const trapSub = `program
fn main() -> i64 {
  let a: Handle = big_from_u64(5u64)
  let b: Handle = big_from_u64(9u64)
  let d: Handle = big_sub(a, b)
  big_free(d) big_free(a) big_free(b)
  return 0i64
}
`;
      assert.equal(
        compileAndRun(rc6, rt6Obj, tmp, 'trap_big_sub', trapSub, [built.bigint.objPath], [built.bigint.rmiPath]).res.status,
        2
      );
      const trapMod = `program
fn main() -> i64 {
  let a: Handle = big_from_u64(10u64)
  let z: Handle = big_from_u64(0u64)
  let r: Handle = big_mod(a, z)
  big_free(r) big_free(a) big_free(z)
  return 0i64
}
`;
      assert.equal(
        compileAndRun(rc6, rt6Obj, tmp, 'trap_big_mod0', trapMod, [built.bigint.objPath], [built.bigint.rmiPath]).res.status,
        2
      );
    });

    await t.test('3. s6_decimal: exact Dec64 financial ledger (0.10 + 0.20 == 0.30, 128-bit mul/div, cent rounding)', () => {
      // Exact JS BigInt check for -12345.678901 * 9876.543210
      const aMicro = -12345678901n;
      const bMicro = 9876543210n;
      const prodAbs = (-aMicro) * bMicro;
      const expectedMul = -((prodAbs + 500000n) / 1000000n);

      const src = `program
extern fn r6_free(h: Handle) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_print_str(s: str) -> i64
extern fn r6_vheap_live_handles() -> u64

fn print_dec(v: i64) -> i64 {
  let s: String = dec_format(v)
  r6_print_str(s)
  r6_free(s)
  return 0i64
}

fn parse_consume(s: str) -> i64 {
  let v: i64 = dec_parse(s)
  r6_free(s)
  return v
}

fn main() -> i64 {
  // Classic 0.10 + 0.20 == 0.30 exact equality
  let d10: i64 = parse_consume("0.10")
  let d20: i64 = parse_consume("0.20")
  let d30: i64 = parse_consume("0.30")
  let sum: i64 = dec_add(d10, d20)
  r6_print_i64(if sum == d30 { 1i64 } else { 0i64 })
  print_dec(sum)

  // Exact ledger accumulation: 1000 * $0.01 + $1234.56 - $234.56 = $1010.00
  let penny: i64 = parse_consume("0.01")
  let mut ledger: i64 = 0i64
  let mut i: i64 = 0i64
  while i < 1000i64 {
    ledger = dec_add(ledger, penny)
    i = i + 1i64
  }
  ledger = dec_add(ledger, parse_consume("1234.56"))
  ledger = dec_sub(ledger, parse_consume("234.56"))
  print_dec(ledger)

  // 128-bit intermediate multiplication (would overflow naive i64 * i64!)
  let big_p: i64 = dec_mul(dec_from_i64(100000i64), parse_consume("50.25"))
  print_dec(big_p)

  let neg_prod: i64 = dec_mul(parse_consume("-12345.678901"), parse_consume("9876.543210"))
  r6_print_i64(neg_prod)

  // 128-bit intermediate division + half-away-from-zero rounding
  print_dec(dec_div(dec_from_i64(1i64), dec_from_i64(3i64)))
  print_dec(dec_div(dec_from_i64(2i64), dec_from_i64(3i64)))
  print_dec(dec_div(parse_consume("10000000.00"), parse_consume("3.00")))

  // Cent rounding (invoice with 8.25% sales tax)
  let subtotal: i64 = dec_mul(parse_consume("19.99"), dec_from_i64(3i64))
  let tax: i64 = dec_round_cents(dec_mul(subtotal, parse_consume("0.0825")))
  let total: i64 = dec_add(subtotal, tax)
  print_dec(tax)
  print_dec(total)
  print_dec(dec_round_cents(parse_consume("1.235")))
  print_dec(dec_round_cents(parse_consume("-1.235")))
  print_dec(dec_round_cents(parse_consume("1.234999")))

  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'test_decimal', src, [built.decimal.objPath], [built.decimal.rmiPath]);
      assert.equal(res.status, 0, `test_decimal failed (${res.status}): ${res.stderr}`);
      assert.deepEqual(res.stdout.trim().split('\n'), [
        '1',
        '0.300000',
        '1010.000000',
        '5025000.000000',
        expectedMul.toString(),
        '0.333333',
        '0.666667',
        '3333333.333333',
        '4.950000',
        '64.920000',
        '1.240000',
        '-1.240000',
        '1.230000',
        '0',
      ]);
    });

    await t.test('4. s6_time: Gregorian leap years (1970/2000/2024/2100), 6-field sret DateTime & RFC 3339 round-trips', () => {
      const e2000 = Math.trunc(Date.UTC(2000, 1, 29, 12, 34, 56) / 1000);
      const e2024 = Math.trunc(Date.UTC(2024, 1, 29, 23, 59, 59) / 1000);
      const e2100 = Math.trunc(Date.UTC(2100, 1, 28, 23, 59, 59) / 1000);
      const e2038 = Math.trunc(Date.UTC(2038, 0, 19, 3, 14, 8) / 1000);
      const e2027 = Math.trunc(Date.UTC(2027, 0, 1, 0, 0, 0) / 1000);

      const src = `program
extern fn r6_free(h: Handle) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_print_str(s: str) -> i64
extern fn r6_vheap_live_handles() -> u64

fn roundtrip(ep: i64) -> i64 {
  let dt: DateTime = epoch_to_datetime(ep)
  let s: String = datetime_format_iso8601(dt)
  r6_print_str(s)
  let parsed: i64 = datetime_parse_iso8601(s)
  r6_free(s)
  let ep2: i64 = datetime_to_epoch(dt)
  geis parsed == ep && ep2 == ep
  return parsed
}

fn parse_consume(s: str) -> i64 {
  let v: i64 = datetime_parse_iso8601(s)
  r6_free(s)
  return v
}

fn main() -> i64 {
  r6_print_i64(is_leap_year(1970i64))
  r6_print_i64(is_leap_year(2000i64))
  r6_print_i64(is_leap_year(2024i64))
  r6_print_i64(is_leap_year(2100i64))
  r6_print_i64(is_leap_year(2400i64))

  roundtrip(0i64)
  roundtrip(-1i64)
  roundtrip(${e2000}i64)
  roundtrip(${e2024}i64)
  roundtrip(${e2024 + 1}i64)
  roundtrip(${e2100}i64)
  roundtrip(${e2100 + 1}i64)
  roundtrip(${e2038}i64)

  // Timezone offset & fractional seconds
  r6_print_i64(parse_consume("2027-01-01T08:00:00+08:00"))
  r6_print_i64(parse_consume("2024-02-29T23:59:59.999Z"))

  // Invalid calendar dates (2100 is NOT a leap year!)
  let err_val: i64 = -9223372036854775807i64
  r6_print_i64(if parse_consume("2100-02-29T00:00:00Z") == err_val { 1i64 } else { 0i64 })
  r6_print_i64(if parse_consume("2023-02-29T00:00:00Z") == err_val { 1i64 } else { 0i64 })
  r6_print_i64(if parse_consume("2024-13-01T00:00:00Z") == err_val { 1i64 } else { 0i64 })
  r6_print_i64(if parse_consume("bad-ts") == err_val { 1i64 } else { 0i64 })

  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'test_time', src, [built.time.objPath], [built.time.rmiPath]);
      assert.equal(res.status, 0, `test_time failed (${res.status}): ${res.stderr}`);
      assert.deepEqual(res.stdout.trim().split('\n'), [
        '0',
        '1',
        '1',
        '0',
        '1',
        '1970-01-01T00:00:00Z',
        '1969-12-31T23:59:59Z',
        '2000-02-29T12:34:56Z',
        '2024-02-29T23:59:59Z',
        '2024-03-01T00:00:00Z',
        '2100-02-28T23:59:59Z',
        '2100-03-01T00:00:00Z',
        '2038-01-19T03:14:08Z',
        String(e2027),
        String(e2024),
        '1',
        '1',
        '1',
        '1',
        '0',
      ]);
    });

    await t.test('5. s6_binpack: ULEB128, ZigZag & streaming PackWriter/PackReader round-trips + truncation guard', () => {
      const src = `program
extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_len(h: Handle) -> u64
extern fn r6_get8(h: Handle, idx: u64) -> i64
extern fn r6_set8(h: Handle, idx: u64, v: i64) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_print_str(s: str) -> i64
extern fn r6_vheap_live_handles() -> u64

fn main() -> i64 {
  // ZigZag edge cases incl. INT64_MAX and INT64_MIN
  let min64: i64 = i64(0x8000000000000000u64)
  let max64: i64 = 9223372036854775807i64
  r6_print_u64(zigzag_encode(0i64))
  r6_print_u64(zigzag_encode(-1i64))
  r6_print_u64(zigzag_encode(1i64))
  r6_print_u64(zigzag_encode(-2i64))
  r6_print_i64(zigzag_decode(zigzag_encode(min64)))
  r6_print_i64(zigzag_decode(zigzag_encode(max64)))

  // Classic DWARF ULEB128 vector: 624485 -> [0xE5, 0x8E, 0x26]
  let enc: Handle = uleb128_encode(624485u64)
  geis r6_len(enc) == 3u64
  geis r6_get8(enc, 0u64) == 0xE5i64 && r6_get8(enc, 1u64) == 0x8Ei64 && r6_get8(enc, 2u64) == 0x26i64
  let dec: LebDecode = uleb128_decode(enc, 0u64)
  r6_print_u64(dec.val)
  r6_print_u64(dec.next_off)
  r6_free(enc)

  // Max u64 -> 10 bytes
  let enc_max: Handle = uleb128_encode(0xFFFFFFFFFFFFFFFFu64)
  geis r6_len(enc_max) == 10u64
  let dec_max: LebDecode = uleb128_decode(enc_max, 0u64)
  r6_print_u64(dec_max.val)
  r6_free(enc_max)

  // PackWriter -> finish -> PackReader round-trip (triggers realloc growth > 64B)
  let w: Handle = pack_writer_new()
  pack_writer_write_u64(w, 0u64)
  pack_writer_write_u64(w, 0x123456789ABCDEF0u64)
  pack_writer_write_i64(w, -424242i64)
  pack_writer_write_i64(w, min64)
  let s1: str = "Runelle 2.0 Stage-6d BinPack wire frame payload exceeding initial 64-byte buffer capacity cleanly!"
  let s2: str = ""
  pack_writer_write_str(w, s1)
  pack_writer_write_str(w, s2)
  r6_free(s1) r6_free(s2)

  let wire: Handle = pack_writer_finish(w)
  pack_writer_free(w)

  let r: Handle = pack_reader_new(wire)
  r6_print_u64(pack_reader_read_u64(r))
  r6_print_u64(pack_reader_read_u64(r))
  r6_print_i64(pack_reader_read_i64(r))
  r6_print_i64(pack_reader_read_i64(r))
  let out1: String = pack_reader_read_str(r)
  let out2: String = pack_reader_read_str(r)
  r6_print_str(out1)
  r6_print_u64(r6_len(out2))
  r6_print_i64(pack_reader_ok(r))
  r6_print_i64(if pack_reader_pos(r) == r6_len(wire) { 1i64 } else { 0i64 })
  // Reading past EOF sets error flag cleanly
  let _eof: u64 = pack_reader_read_u64(r)
  r6_print_i64(pack_reader_ok(r))

  r6_free(out1) r6_free(out2)
  pack_reader_free(r)
  r6_free(wire)

  // Truncated ULEB128 guard (high bit set on final byte)
  let bad: Handle = r6_alloc(2u64)
  r6_set8(bad, 0u64, 0x80i64)
  r6_set8(bad, 1u64, 0x80i64)
  let bdec: LebDecode = uleb128_decode(bad, 0u64)
  r6_print_u64(bdec.next_off)
  r6_free(bad)

  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'test_binpack', src, [built.binpack.objPath], [built.binpack.rmiPath]);
      assert.equal(res.status, 0, `test_binpack failed (${res.status}): ${res.stderr}`);
      assert.deepEqual(res.stdout.trim().split('\n'), [
        '0',
        '1',
        '2',
        '3',
        '-9223372036854775808',
        '9223372036854775807',
        '624485',
        '3',
        '18446744073709551615',
        '0',
        '1311768467463790320',
        '-424242',
        '-9223372036854775808',
        'Runelle 2.0 Stage-6d BinPack wire frame payload exceeding initial 64-byte buffer capacity cleanly!',
        '0',
        '1',
        '1',
        '0',
        '0',
        '0',
      ]);
    });

    await t.test('6. s6_uuid: RFC 9562 Appendix A.6 UUIDv7 test vector, timestamp ordering, UUIDv4 & parse/format', () => {
      const src = `program
extern fn r6_free(h: Handle) -> i64
extern fn r6_get8(h: Handle, idx: u64) -> i64
extern fn r6_str_eq(a: str, b: str) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_print_str(s: str) -> i64
extern fn r6_vheap_live_handles() -> u64

fn main() -> i64 {
  // RFC 9562 Appendix A.6 official UUIDv7 test vector
  let u7_rfc: Handle = uuid_v7(0x017F22E279B0u64, 0xCC3u64, 0x18C4DC0C0C07398Fu64)
  let s_rfc: String = uuid_format(u7_rfc)
  r6_print_str(s_rfc)
  r6_print_i64(uuid_version(u7_rfc))
  r6_print_i64(r6_get8(u7_rfc, 8u64) & 0xC0i64)

  // Parse round-trip (lowercase & uppercase)
  let parsed1: Handle = uuid_parse(s_rfc)
  r6_print_i64(uuid_cmp(u7_rfc, parsed1))
  let s_upper: str = "017F22E2-79B0-7CC3-98C4-DC0C0C07398F"
  let parsed2: Handle = uuid_parse(s_upper)
  r6_print_i64(uuid_cmp(u7_rfc, parsed2))
  r6_free(s_upper)

  // Chronological timestamp ordering of UUIDv7
  let t1: Handle = uuid_v7(1700000000001u64, 0xFFFu64, 0xFFFFFFFFFFFFFFFFu64)
  let t2: Handle = uuid_v7(1700000000002u64, 0x000u64, 0x0000000000000000u64)
  let t3: Handle = uuid_v7(1700000000002u64, 0x001u64, 0x0000000000000000u64)
  r6_print_i64(uuid_cmp(t1, t2))
  r6_print_i64(uuid_cmp(t2, t3))
  r6_print_i64(uuid_cmp(t3, t1))

  // UUIDv4 version & variant bits
  let u4: Handle = uuid_v4(0x1122334455667788u64, 0x99AABBCCDDEEFF00u64)
  r6_print_i64(uuid_version(u4))
  r6_print_i64(r6_get8(u4, 8u64) & 0xC0i64)
  let s4: String = uuid_format(u4)
  let p4: Handle = uuid_parse(s4)
  r6_print_i64(uuid_cmp(u4, p4))

  // Invalid UUID parse rejection -> Handle(0u64)
  let b1: str = "017f22e2-79b0-7cc3-98c4-dc0c0c07398"
  let b2: str = "017f22e2X79b0-7cc3-98c4-dc0c0c07398f"
  let b3: str = "017f22e2-79b0-7cc3-98c4-dc0c0c07398g"
  r6_print_u64(u64(uuid_parse(b1)))
  r6_print_u64(u64(uuid_parse(b2)))
  r6_print_u64(u64(uuid_parse(b3)))
  r6_free(b1) r6_free(b2) r6_free(b3)

  r6_free(u7_rfc) r6_free(s_rfc) r6_free(parsed1) r6_free(parsed2)
  r6_free(t1) r6_free(t2) r6_free(t3) r6_free(u4) r6_free(s4) r6_free(p4)
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'test_uuid', src, [built.uuid.objPath], [built.uuid.rmiPath]);
      assert.equal(res.status, 0, `test_uuid failed (${res.status}): ${res.stderr}`);
      assert.deepEqual(res.stdout.trim().split('\n'), [
        '017f22e2-79b0-7cc3-98c4-dc0c0c07398f',
        '7',
        '128',
        '0',
        '0',
        '-1',
        '-1',
        '1',
        '4',
        '128',
        '0',
        '0',
        '0',
        '0',
        '0',
      ]);
    });

    await t.test('7. Combined 5-module native link, cross-module workflow, libc.so.6-only NEEDED & GNU_STACK RW', () => {
      const src = `program
extern fn r6_free(h: Handle) -> i64
extern fn r6_str_eq(a: str, b: str) -> i64
extern fn r6_print_str(s: str) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn main() -> i64 {
  // Pack an event record combining all 5 modules: UUIDv7 + ISO-8601 epoch + Dec64 amount + BigInt signature
  let ts_s: str = "2027-01-01T00:00:00Z"
  let ep: i64 = datetime_parse_iso8601(ts_s)
  r6_free(ts_s)

  let uid: Handle = uuid_v7(u64(ep) * 1000u64, 0x123u64, 0x456789ABCDEF0123u64)
  let uid_s: String = uuid_format(uid)

  let amt_a: str = "0.10"
  let amt_b: str = "0.20"
  let amt: i64 = dec_add(dec_parse(amt_a), dec_parse(amt_b))
  r6_free(amt_a) r6_free(amt_b)

  let b_base: Handle = big_from_u64(7u64)
  let b_exp: Handle = big_from_u64(64u64)
  let b_mod: Handle = big_from_u64(1000000007u64)
  let b_sig: Handle = big_modpow(b_base, b_exp, b_mod)
  let sig_hex: String = big_to_hex(b_sig)

  let w: Handle = pack_writer_new()
  pack_writer_write_str(w, uid_s)
  pack_writer_write_i64(w, ep)
  pack_writer_write_i64(w, amt)
  pack_writer_write_str(w, sig_hex)
  let frame: Handle = pack_writer_finish(w)
  pack_writer_free(w)

  let r: Handle = pack_reader_new(frame)
  let out_uid: String = pack_reader_read_str(r)
  let out_ep: i64 = pack_reader_read_i64(r)
  let out_amt: i64 = pack_reader_read_i64(r)
  let out_sig: String = pack_reader_read_str(r)
  geis pack_reader_ok(r) == 1i64
  geis r6_str_eq(out_uid, uid_s) == 1i64
  geis out_ep == ep && out_amt == 300000i64
  geis r6_str_eq(out_sig, sig_hex) == 1i64

  let out_dt: DateTime = epoch_to_datetime(out_ep)
  let out_iso: String = datetime_format_iso8601(out_dt)
  let out_dec: String = dec_format(out_amt)
  r6_print_str(out_uid)
  r6_print_str(out_iso)
  r6_print_str(out_dec)
  r6_print_str(out_sig)

  pack_reader_free(r)
  r6_free(frame)
  r6_free(uid) r6_free(uid_s) r6_free(out_uid) r6_free(out_iso) r6_free(out_dec) r6_free(out_sig)
  big_free(b_base) big_free(b_exp) big_free(b_mod) big_free(b_sig) r6_free(sig_hex)
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const allObjs = MODULES.map((m) => built[m.name].objPath);
      const allRmis = MODULES.map((m) => built[m.name].rmiPath);
      const { res, exePath } = compileAndRun(rc6, rt6Obj, tmp, 'test_combined', src, allObjs, allRmis);
      assert.equal(res.status, 0, `test_combined failed (${res.status}): ${res.stderr}`);

      const expectedSig = modPowBigInt(7n, 64n, 1000000007n).toString(16);
      const lines = res.stdout.trim().split('\n');
      assert.equal(lines.length, 5);
      assert.match(lines[0], /^[0-9a-f]{8}-[0-9a-f]{4}-7123-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      assert.equal(lines[1], '2027-01-01T00:00:00Z');
      assert.equal(lines[2], '0.300000');
      assert.equal(lines[3], expectedSig);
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
