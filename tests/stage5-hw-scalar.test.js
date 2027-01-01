'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const STAGE4_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage4');
const RC5_SRC = path.join(STAGE4_DIR, 'runellec5-opt.runelle');
const RC4_OPT_SRC = path.join(STAGE4_DIR, 'runellec4-opt.runelle');
const RC5_WIN64_SRC = path.join(STAGE4_DIR, 'runellec5-win64-opt.runelle');
const RC5_ARM64_SRC = path.join(STAGE4_DIR, 'runellec5-arm64-opt.runelle');
const RT4_SRC = path.join(STAGE4_DIR, 'runtime-stage4.c');
const RT5_FAST_SRC = path.join(STAGE4_DIR, 'runtime-stage4-fast.c');
const RT4_SYS64_SRC = path.join(STAGE4_DIR, 'runtime-stage4-sys64.c');
const RT4_SCALAR_SRC = path.join(STAGE4_DIR, 'runtime-stage4-scalar.c');
const { bootstrapStage4Compilers } = require(path.join(REPO_ROOT, 'tools', 'ci', 'stage4-cross-verify.js'));

const SEED_RC4OPT = path.join(os.homedir(), '.local', 'runelle', 'bin', 'rc4opt_3');
const SKIP = process.platform !== 'linux' || process.arch !== 'x64';
const sha = buf => createHash('sha256').update(buf).digest('hex');

const IO_HELPERS = `
fn rd32() -> Int {
  let b0 = read()
  let b1 = read()
  let b2 = read()
  let b3 = read()
  return (b0 & 255) | ((b1 & 255) << 8) | ((b2 & 255) << 16) | ((b3 & 255) << 24)
}
fn wr32(v: Int) -> Int {
  write(v & 255)
  write(shr(v, 8) & 255)
  write(shr(v, 16) & 255)
  write(shr(v, 24) & 255)
  return 0
}
`;

const ALL18_DECLS = `
extern fn r4_f32_add_bits(a: Int, b: Int) -> Int
extern fn r4_f32_sub_bits(a: Int, b: Int) -> Int
extern fn r4_f32_mul_bits(a: Int, b: Int) -> Int
extern fn r4_f32_div_bits(a: Int, b: Int) -> Int
extern fn r4_f32_sqrt_bits(a: Int) -> Int
extern fn r4_f32_from_i32_bits(v: Int) -> Int
extern fn r4_f32_to_i32_bits(bits: Int) -> Int
extern fn r4_f32_cmp_bits(a: Int, b: Int) -> Int
extern fn r4_f32_neg_bits(bits: Int) -> Int
extern fn r4_f32_abs_bits(bits: Int) -> Int
extern fn r4_f32_floor_bits(bits: Int) -> Int
extern fn r4_f32_ceil_bits(bits: Int) -> Int
extern fn r4_f32_round_bits(bits: Int) -> Int
extern fn r4_u32_add_wrap(a: Int, b: Int) -> Int
extern fn r4_u32_sub_wrap(a: Int, b: Int) -> Int
extern fn r4_u32_mul_wrap(a: Int, b: Int) -> Int
extern fn r4_u32_rotl(v: Int, n: Int) -> Int
extern fn r4_u32_rotr(v: Int, n: Int) -> Int
`;

const ALL18_SRC = `program
${IO_HELPERS}
${ALL18_DECLS}
fn w_add(a: Int, b: Int) -> Int { return r4_f32_add_bits(a, b) }
fn w_sub(a: Int, b: Int) -> Int { return r4_f32_sub_bits(a, b) }
fn w_mul(a: Int, b: Int) -> Int { return r4_f32_mul_bits(a, b) }
fn w_div(a: Int, b: Int) -> Int { return r4_f32_div_bits(a, b) }
fn w_sqrt(a: Int) -> Int { return r4_f32_sqrt_bits(a) }
fn w_from_i32(v: Int) -> Int { return r4_f32_from_i32_bits(v) }
fn w_to_i32(b: Int) -> Int { return r4_f32_to_i32_bits(b) }
fn w_cmp(a: Int, b: Int) -> Int { return r4_f32_cmp_bits(a, b) }
fn w_neg(b: Int) -> Int { return r4_f32_neg_bits(b) }
fn w_abs(b: Int) -> Int { return r4_f32_abs_bits(b) }
fn w_floor(b: Int) -> Int { return r4_f32_floor_bits(b) }
fn w_ceil(b: Int) -> Int { return r4_f32_ceil_bits(b) }
fn w_round(b: Int) -> Int { return r4_f32_round_bits(b) }
fn w_uadd(a: Int, b: Int) -> Int { return r4_u32_add_wrap(a, b) }
fn w_usub(a: Int, b: Int) -> Int { return r4_u32_sub_wrap(a, b) }
fn w_umul(a: Int, b: Int) -> Int { return r4_u32_mul_wrap(a, b) }
fn w_rotl(v: Int, n: Int) -> Int { return r4_u32_rotl(v, n) }
fn w_rotr(v: Int, n: Int) -> Int { return r4_u32_rotr(v, n) }

fn main() -> Int {
  let n = rd32()
  let mut i = 0
  while i < n {
    let op = rd32()
    let a = rd32()
    if op == 1 { wr32(w_add(a, rd32())) }
    else if op == 2 { wr32(w_sub(a, rd32())) }
    else if op == 3 { wr32(w_mul(a, rd32())) }
    else if op == 4 { wr32(w_div(a, rd32())) }
    else if op == 5 { wr32(w_sqrt(a)) }
    else if op == 6 { wr32(w_from_i32(a)) }
    else if op == 7 { wr32(w_to_i32(a)) }
    else if op == 8 { wr32(w_cmp(a, rd32())) }
    else if op == 9 { wr32(w_neg(a)) }
    else if op == 10 { wr32(w_abs(a)) }
    else if op == 11 { wr32(w_floor(a)) }
    else if op == 12 { wr32(w_ceil(a)) }
    else if op == 13 { wr32(w_round(a)) }
    else if op == 14 { wr32(w_uadd(a, rd32())) }
    else if op == 15 { wr32(w_usub(a, rd32())) }
    else if op == 16 { wr32(w_umul(a, rd32())) }
    else if op == 17 { wr32(w_rotl(a, rd32())) }
    else if op == 18 { wr32(w_rotr(a, rd32())) }
    i = i + 1
  }
  return 0
}
`;

const FEAT12_SRC = `
module alpha
export fn sum16(
  a0: Int, a1: Int, a2: Int, a3: Int,
  a4: Int, a5: Int, a6: Int, a7: Int,
  a8: Int, a9: Int, a10: Int, a11: Int,
  a12: Int, a13: Int, a14: Int, a15: Int
) -> Int {
  return -99999
}
export fn entry_calc(x: Int) -> Int {
  return beta::sum16(x, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16)
}

module beta
export fn sum16(
  a0: Int, a1: Int, a2: Int, a3: Int,
  a4: Int, a5: Int, a6: Int, a7: Int,
  a8: Int, a9: Int, a10: Int, a11: Int,
  a12: Int, a13: Int, a14: Int, a15: Int
) -> Int {
  return a0 *% 1 +% a1 *% 2 +% a2 *% 3 +% a3 *% 4
    +% a4 *% 5 +% a5 *% 6 +% a6 *% 7 +% a7 *% 8
    +% a8 *% 9 +% a9 *% 10 +% a10 *% 11 +% a11 *% 12
    +% a12 *% 13 +% a13 *% 14 +% a14 *% 15 +% a15 *% 16
}

program
${IO_HELPERS}
fn wrap_ops(a: Int, b: Int) -> Int {
  let s = a +% b
  let d = a -% b
  let p = a *% b
  return (s +% d) ^ p
}

fn main() -> Int {
  let imax = 2147483647
  let imin = -2147483647 - 1
  wr32(imax +% 1)
  wr32(imin -% 1)
  wr32(imax *% 2)
  wr32(imin *% -1)
  wr32(wrap_ops(imax, 17))
  wr32(wrap_ops(imin, -3))
  wr32(alpha::entry_calc(1))
  wr32(beta::sum16(10, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15))
  return 0
}
`;

function compileToObj(compiler, src, outObj, args = []) {
  const r = spawnSync(compiler, args, { input: src, maxBuffer: 32 << 20 });
  assert.equal(r.status, 0, `compiler failed (${compiler}): ${r.stderr.toString()}`);
  fs.writeFileSync(outObj, r.stdout);
  return r.stdout;
}

function packI32s(nums) {
  const buf = Buffer.alloc(nums.length * 4);
  for (let i = 0; i < nums.length; i++) buf.writeInt32LE(nums[i] | 0, i * 4);
  return buf;
}

function unpackI32s(buf) {
  assert.equal(buf.length % 4, 0, `unexpected byte count ${buf.length}`);
  const out = [];
  for (let o = 0; o < buf.length; o += 4) out.push(buf.readInt32LE(o));
  return out;
}

function parseElf64Undef(buf) {
  assert.equal(buf.subarray(0, 4).toString('latin1'), '\x7fELF');
  assert.equal(buf[4], 2);
  assert.equal(buf[5], 1);
  const eMachine = buf.readUInt16LE(18);
  const shoff = Number(buf.readBigUInt64LE(40));
  const shentsize = buf.readUInt16LE(58);
  const shnum = buf.readUInt16LE(60);
  const shstrndx = buf.readUInt16LE(62);
  const sec = i => {
    const o = shoff + i * shentsize;
    return {
      nameOff: buf.readUInt32LE(o),
      offset: Number(buf.readBigUInt64LE(o + 24)),
      size: Number(buf.readBigUInt64LE(o + 32)),
    };
  };
  const shstr = sec(shstrndx);
  const getCStr = (base, off) => {
    const end = buf.indexOf(0, base + off);
    return buf.subarray(base + off, end).toString('utf8');
  };
  const byName = new Map();
  for (let i = 0; i < shnum; i++) {
    const s = sec(i);
    byName.set(getCStr(shstr.offset, s.nameOff), s);
  }
  const symtab = byName.get('.symtab');
  const strtab = byName.get('.strtab');
  const undef = [];
  for (let o = symtab.offset; o < symtab.offset + symtab.size; o += 24) {
    const stName = buf.readUInt32LE(o);
    const stShndx = buf.readUInt16LE(o + 6);
    const nm = getCStr(strtab.offset, stName);
    if (stShndx === 0 && nm) undef.push(nm);
  }
  const textSec = byName.get('.text');
  const relaSec = byName.get('.rela.text');
  return {
    eMachine,
    text: buf.subarray(textSec.offset, textSec.offset + textSec.size),
    relaCount: relaSec ? relaSec.size / 24 : 0,
    undef,
  };
}

function parseMachO64Undef(buf) {
  const magic = buf.readUInt32LE(0);
  const cputype = buf.readUInt32LE(4);
  const ncmds = buf.readUInt32LE(16);
  assert.equal(magic, 0xfeedfacf);
  assert.equal(cputype, 0x0100000c);
  let off = 32;
  const undef = [];
  for (let i = 0; i < ncmds; i++) {
    const cmd = buf.readUInt32LE(off);
    const cmdsize = buf.readUInt32LE(off + 4);
    if (cmd === 0x2) {
      const symoff = buf.readUInt32LE(off + 8);
      const nsyms = buf.readUInt32LE(off + 12);
      const stroff = buf.readUInt32LE(off + 16);
      for (let j = 0; j < nsyms; j++) {
        const so = symoff + j * 16;
        const nStrx = buf.readUInt32LE(so);
        const nType = buf[so + 4];
        if ((nType & 0x0e) === 0x0 && (nType & 0x01) !== 0) {
          const end = buf.indexOf(0, stroff + nStrx);
          undef.push(buf.subarray(stroff + nStrx, end).toString('utf8'));
        }
      }
    }
    off += cmdsize;
  }
  return { magic, cputype, undef };
}

function parseCoffMeta(buf) {
  const machine = buf.readUInt16LE(0);
  const nsecs = buf.readUInt16LE(2);
  const symtabOff = buf.readUInt32LE(8);
  const nsyms = buf.readUInt32LE(12);
  assert.equal(machine, 0x8664);
  const sec0 = 20;
  const relocOff = buf.readUInt32LE(sec0 + 24);
  const nreloc16 = buf.readUInt16LE(sec0 + 32);
  const chars = buf.readUInt32LE(sec0 + 36);
  const hasOvfl = (chars & 0x01000000) !== 0;
  const ovflCount = hasOvfl && relocOff ? buf.readUInt32LE(relocOff) : nreloc16;
  const strtabOff = symtabOff + nsyms * 18;
  const undef = [];
  for (let i = 0; i < nsyms; i++) {
    const o = symtabOff + i * 18;
    const secNum = buf.readInt16LE(o + 12);
    if (secNum === 0) {
      let nm;
      if (buf.readUInt32LE(o) === 0) {
        const soff = buf.readUInt32LE(o + 4);
        const end = buf.indexOf(0, strtabOff + soff);
        nm = buf.subarray(strtabOff + soff, end).toString('utf8');
      } else {
        nm = buf.subarray(o, o + 8).toString('utf8').replace(/\0+$/, '');
      }
      if (nm) undef.push(nm);
    }
  }
  return { machine, nsecs, nreloc16, hasOvfl, ovflCount, undef };
}

function i32(x) { return x | 0; }

function buildOracle(tmp) {
  const oracleC = path.join(tmp, 'oracle.c');
  fs.writeFileSync(oracleC, `
#include <stdint.h>
#include <stdio.h>
extern int32_t r4_f32_add_bits(int32_t a, int32_t b);
extern int32_t r4_f32_sub_bits(int32_t a, int32_t b);
extern int32_t r4_f32_mul_bits(int32_t a, int32_t b);
extern int32_t r4_f32_div_bits(int32_t a, int32_t b);
extern int32_t r4_f32_sqrt_bits(int32_t a);
extern int32_t r4_f32_from_i32_bits(int32_t v);
extern int32_t r4_f32_to_i32_bits(int32_t bits);
extern int32_t r4_f32_cmp_bits(int32_t a, int32_t b);
extern int32_t r4_f32_neg_bits(int32_t bits);
extern int32_t r4_f32_abs_bits(int32_t bits);
extern int32_t r4_f32_floor_bits(int32_t bits);
extern int32_t r4_f32_ceil_bits(int32_t bits);
extern int32_t r4_f32_round_bits(int32_t bits);
extern int32_t r4_u32_add_wrap(int32_t a, int32_t b);
extern int32_t r4_u32_sub_wrap(int32_t a, int32_t b);
extern int32_t r4_u32_mul_wrap(int32_t a, int32_t b);
extern int32_t r4_u32_rotl(int32_t v, int32_t n);
extern int32_t r4_u32_rotr(int32_t v, int32_t n);
static int32_t rd32(void) {
  uint8_t b[4] = {0, 0, 0, 0};
  if (fread(b, 1, 4, stdin) != 4) return 0;
  return (int32_t)((uint32_t)b[0] | ((uint32_t)b[1] << 8) | ((uint32_t)b[2] << 16) | ((uint32_t)b[3] << 24));
}
static void wr32(int32_t v) {
  uint32_t u = (uint32_t)v;
  uint8_t b[4] = { (uint8_t)u, (uint8_t)(u >> 8), (uint8_t)(u >> 16), (uint8_t)(u >> 24) };
  (void)fwrite(b, 1, 4, stdout);
}
int32_t runelle_stage4_entry(void) {
  int32_t n = rd32();
  for (int32_t i = 0; i < n; i++) {
    int32_t op = rd32(), a = rd32();
    int32_t r = 0;
    if (op == 1) r = r4_f32_add_bits(a, rd32());
    else if (op == 2) r = r4_f32_sub_bits(a, rd32());
    else if (op == 3) r = r4_f32_mul_bits(a, rd32());
    else if (op == 4) r = r4_f32_div_bits(a, rd32());
    else if (op == 5) r = r4_f32_sqrt_bits(a);
    else if (op == 6) r = r4_f32_from_i32_bits(a);
    else if (op == 7) r = r4_f32_to_i32_bits(a);
    else if (op == 8) r = r4_f32_cmp_bits(a, rd32());
    else if (op == 9) r = r4_f32_neg_bits(a);
    else if (op == 10) r = r4_f32_abs_bits(a);
    else if (op == 11) r = r4_f32_floor_bits(a);
    else if (op == 12) r = r4_f32_ceil_bits(a);
    else if (op == 13) r = r4_f32_round_bits(a);
    else if (op == 14) r = r4_u32_add_wrap(a, rd32());
    else if (op == 15) r = r4_u32_sub_wrap(a, rd32());
    else if (op == 16) r = r4_u32_mul_wrap(a, rd32());
    else if (op == 17) r = r4_u32_rotl(a, rd32());
    else if (op == 18) r = r4_u32_rotr(a, rd32());
    wr32(r);
  }
  return 0;
}
`);
  const oracleBin = path.join(tmp, 'oracle');
  execFileSync('gcc', [
    '-O2', '-o', oracleBin, oracleC,
    path.join(tmp, 'rt4.o'),
    path.join(tmp, 'rt_sys64.o'),
    path.join(tmp, 'rt_scalar.o'),
  ]);
  return oracleBin;
}

test('rc5opt fixed point, Runelle 1.2 upgrades, hardware f32/u32 parity, zero relocs, and benchmark', { skip: SKIP }, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-rc5-hw-scalar-'));
  try {
    const rt4O = path.join(tmp, 'rt4.o');
    const rt5FastO = path.join(tmp, 'rt5_fast.o');
    const rtSys64O = path.join(tmp, 'rt_sys64.o');
    const rtScalarO = path.join(tmp, 'rt_scalar.o');
    execFileSync('gcc', ['-O2', '-c', '-o', rt4O, RT4_SRC]);
    execFileSync('gcc', ['-O2', '-c', '-o', rt5FastO, RT5_FAST_SRC]);
    execFileSync('gcc', ['-O2', '-c', '-o', rtSys64O, RT4_SYS64_SRC]);
    execFileSync('gcc', ['-O2', '-c', '-o', rtScalarO, RT4_SCALAR_SRC]);

    let seedRc4Opt = SEED_RC4OPT;
    if (!fs.existsSync(seedRc4Opt)) {
      const boot = bootstrapStage4Compilers(tmp, ['linux-x64']);
      const rc4OptO = path.join(tmp, 'rc4opt_3.o');
      compileToObj(boot['linux-x64'], fs.readFileSync(RC4_OPT_SRC), rc4OptO);
      seedRc4Opt = path.join(tmp, 'rc4opt_3');
      execFileSync('gcc', ['-no-pie', '-o', seedRc4Opt, rc4OptO, boot.rt4Obj]);
    }

    // 1. Fixed-point bootstrap: rc4opt_3 -> rc5opt_1 -> rc5opt_2 === rc5opt_3
    const rc5Src = fs.readFileSync(RC5_SRC);
    compileToObj(seedRc4Opt, rc5Src, path.join(tmp, 'rc5opt_1.o'));
    const rc5_1 = path.join(tmp, 'rc5opt_1');
    execFileSync('gcc', ['-no-pie', '-o', rc5_1, path.join(tmp, 'rc5opt_1.o'), rt4O]);
    const o2 = compileToObj(rc5_1, rc5Src, path.join(tmp, 'rc5opt_2.o'));
    const rc5_2 = path.join(tmp, 'rc5opt_2');
    execFileSync('gcc', ['-no-pie', '-o', rc5_2, path.join(tmp, 'rc5opt_2.o'), rt4O]);
    const o3 = compileToObj(rc5_2, rc5Src, path.join(tmp, 'rc5opt_3.o'));
    const rc5_3 = path.join(tmp, 'rc5opt_3');
    execFileSync('gcc', ['-no-pie', '-o', rc5_3, path.join(tmp, 'rc5opt_3.o'), rt4O]);
    assert.equal(sha(o2), sha(o3), 'rc5opt_2.o must be bit-identical to rc5opt_3.o');

    // Build rc5win64 and rc5arm64 with rc5opt_3
    compileToObj(rc5_3, fs.readFileSync(RC5_WIN64_SRC), path.join(tmp, 'rc5win64.o'));
    const rc5win64 = path.join(tmp, 'rc5win64');
    execFileSync('gcc', ['-no-pie', '-o', rc5win64, path.join(tmp, 'rc5win64.o'), rt4O]);

    compileToObj(rc5_3, fs.readFileSync(RC5_ARM64_SRC), path.join(tmp, 'rc5arm64.o'));
    const rc5arm64 = path.join(tmp, 'rc5arm64');
    execFileSync('gcc', ['-no-pie', '-o', rc5arm64, path.join(tmp, 'rc5arm64.o'), rt5FastO]);

    // 2. Runelle 1.2 feature parity: wrapping ops, 16-param ABI, qualified forward calls
    const f12X64 = compileToObj(rc5_3, FEAT12_SRC, path.join(tmp, 'feat12_x64.o'));
    const f12Win64 = compileToObj(rc5win64, FEAT12_SRC, path.join(tmp, 'feat12_win64.o'));
    const f12Arm64 = compileToObj(rc5arm64, FEAT12_SRC, path.join(tmp, 'feat12_arm64.o'));
    assert.deepEqual(parseElf64Undef(f12X64).undef, ['runelle_read', 'runelle_write']);
    assert.deepEqual(parseCoffMeta(f12Win64).undef, ['runelle_read', 'runelle_write']);
    assert.deepEqual(parseElf64Undef(f12Arm64).undef, ['runelle_read', 'runelle_write']);

    const f12Bin = path.join(tmp, 'feat12');
    execFileSync('gcc', ['-no-pie', '-o', f12Bin, path.join(tmp, 'feat12_x64.o'), rt4O]);
    const f12Out = unpackI32s(execFileSync(f12Bin));
    const imax = 2147483647;
    const imin = -2147483648;
    const wrapOps = (a, b) => {
      const s = i32(a + b);
      const d = i32(a - b);
      const p = Math.imul(a, b);
      return i32(i32(s + d) ^ p);
    };
    const sum16 = (...xs) => xs.reduce((acc, v, idx) => i32(acc + Math.imul(v, idx + 1)), 0);
    assert.deepEqual(f12Out, [
      imin,
      imax,
      -2,
      imin,
      wrapOps(imax, 17),
      wrapOps(imin, -3),
      sum16(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16),
      sum16(10, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15),
    ]);

    // Confirm checked '+' still traps with exit 3
    const trapSrc = `program\nfn main() -> Int { let x = 2147483647\n let y = read()\n write(x + y)\n return 0\n}\n`;
    compileToObj(rc5_3, trapSrc, path.join(tmp, 'trap.o'));
    const trapBin = path.join(tmp, 'trap');
    execFileSync('gcc', ['-no-pie', '-o', trapBin, path.join(tmp, 'trap.o'), rt4O]);
    const trapRun = spawnSync(trapBin, { input: Buffer.from([1]) });
    assert.equal(trapRun.status, 3);

    // 3. Win64 COFF extended relocations (>= 65535 relocations)
    const fns = [];
    for (let f = 0; f < 20; f++) {
      fns.push(`fn f${f}() -> Int {\n  let mut s = 0\n` + '  s = s +% read()\n'.repeat(3277) + '  return s\n}');
    }
    const callSum = Array.from({ length: 20 }, (_, f) => `f${f}()`).join(' +% ');
    const manyCalls = `program\n${fns.join('\n')}\nfn main() -> Int {\n  write((${callSum}) & 255)\n  return 0\n}\n`;
    const bigCoff = compileToObj(rc5win64, manyCalls, path.join(tmp, 'big_win64.o'));
    const bigMeta = parseCoffMeta(bigCoff);
    assert.equal(bigMeta.nreloc16, 0xFFFF);
    assert.equal(bigMeta.hasOvfl, true);
    assert.equal(bigMeta.ovflCount, 65542); // 65540 reads + 1 write + 1 sentinel

    // 4. Zero undefined f32/u32/r4_fast_* relocs across x64, win64, arm64 ELF & Mach-O
    const x64Obj = compileToObj(rc5_3, ALL18_SRC, path.join(tmp, 'all18_x64.o'));
    const winObj = compileToObj(rc5win64, ALL18_SRC, path.join(tmp, 'all18_win64.o'));
    const a64Elf = compileToObj(rc5arm64, ALL18_SRC, path.join(tmp, 'all18_arm64.o'));
    const a64MachO = compileToObj(rc5arm64, ALL18_SRC, path.join(tmp, 'all18_arm64_macho.o'), ['--format', 'macho']);

    const x64Info = parseElf64Undef(x64Obj);
    const winInfo = parseCoffMeta(winObj);
    const a64Info = parseElf64Undef(a64Elf);
    const a64MachOInfo = parseMachO64Undef(a64MachO);
    assert.deepEqual(x64Info.undef, ['runelle_read', 'runelle_write']);
    assert.deepEqual(winInfo.undef, ['runelle_read', 'runelle_write']);
    assert.equal(a64Info.eMachine, 183);
    assert.deepEqual(a64Info.undef, ['runelle_read', 'runelle_write']);
    assert.deepEqual(a64MachOInfo.undef, ['_runelle_read', '_runelle_write']);

    // Verify expected AArch64 hardware opcodes are emitted
    const a64Words = new Set();
    for (let o = 0; o + 4 <= a64Info.text.length; o += 4) a64Words.add(a64Info.text.readUInt32LE(o));
    for (const [name, word] of [
      ['fadd', 0x1e212800], ['fsub', 0x1e213800], ['fmul', 0x1e210800], ['fdiv', 0x1e211800],
      ['fsqrt', 0x1e21c020], ['scvtf', 0x1e220000], ['fcvtzs', 0x1e380000], ['fcmp', 0x1e212000],
      ['cset_gt', 0x1a9fd7e0], ['csinv_pl', 0x5a9f5000], ['movn_m2', 0x12800029], ['csel_vs', 0x1a806120],
      ['eor_neg', 0x52010000], ['and_abs', 0x12007800], ['frintm_s', 0x1e254000], ['frintp_s', 0x1e24c000],
      ['frintm_d', 0x1e654000], ['fmov_half', 0x1e6c1001], ['add_u32', 0x0b010000], ['sub_u32', 0x4b010000],
      ['mul_u32', 0x1b017c00], ['neg_w9', 0x4b0103e9], ['ror_w9', 0x1ac92c00], ['ror_w1', 0x1ac12c00],
    ]) {
      assert.ok(a64Words.has(word), `Missing AArch64 opcode ${name} (0x${word.toString(16)})`);
    }

    // Verify expected x64 & Win64 SSE2/ALU mnemonics
    for (const objPath of [path.join(tmp, 'all18_x64.o'), path.join(tmp, 'all18_win64.o')]) {
      const dis = execFileSync('objdump', ['-d', '-M', 'intel', objPath], { encoding: 'utf8' });
      for (const mn of ['addss', 'subss', 'mulss', 'divss', 'sqrtss', 'cvtsi2ss', 'cvttss2si', 'ucomiss', 'ucomisd', 'cvtss2sd', 'cvtsd2ss', 'rol', 'ror']) {
        assert.ok(dis.includes(mn), `Missing ${mn} in ${objPath}`);
      }
    }

    // 5. Bit-exact IEEE-754 parity vs C runtime-stage4-sys64.c + runtime-stage4-scalar.c
    const all18Bin = path.join(tmp, 'all18');
    execFileSync('gcc', ['-no-pie', '-o', all18Bin, path.join(tmp, 'all18_x64.o'), rt4O]);
    const oracleBin = buildOracle(tmp);

    const f32Vals = [
      0x00000000, 0x80000000, // +0.0, -0.0
      0x3f800000, 0xbf800000, // +1.0, -1.0
      0x3f000000, 0xbf000000, // +0.5, -0.5
      0x3effffff, 0xbf000001, // 0.49999997f, -0.50000006f
      0x3fc00000, 0xbfc00000, // +1.5, -1.5
      0x40200000, 0xc0200000, // +2.5, -2.5
      0x40490fdb,             // pi
      0x00000001, 0x80000001, // min +/- subnormal
      0x007fffff, 0x807fffff, // max +/- subnormal
      0x00800000,             // min positive normal
      0x7f7fffff, 0xff7fffff, // max +/- finite normal
      0x4affffff, 0xcaffffff, // +/- 8388607.5f
      0x4b000000, 0xcb000000, // +/- 8388608.0f (2^23)
      0x4effffff,             // 2147483520.0f (largest f32 < INT32_MAX)
      0x4f000000, 0xcf000000, // +/- 2147483648.0f
      0xcf000001,             // < -2147483648.0f
      0x7f800000, 0xff800000, // +Inf, -Inf
      0x7fc00000, 0x7fc01234, // qNaN with payload
      0xffc00001,             // negative qNaN with payload
      0x7f800001, 0xff800001, // sNaN
    ].map(i32);

    const i32Vals = [0, 1, -1, 2, -2, 42, -123456, 16777216, 16777217, 2147483646, 2147483647, -2147483647, -2147483648];
    const u32Vals = [0, 1, -1, 2, -2, 0x7fffffff, i32(0x80000000), i32(0xdeadbeef), 0x12345678, i32(0xfffffff0)];
    const shifts = [0, 1, 7, 13, 31, 32, 33, -1, -13];

    const ops = [];
    const cmpSet = [
      0x00000000, 0x80000000, 0x3f800000, 0xbf800000, 0x00000001, 0x80000001,
      0x7f7fffff, 0xff7fffff, 0x7f800000, 0xff800000, 0x7fc00000, 0x7fc01234,
      0xffc00001, 0x7f800001,
    ].map(i32);
    for (const a of cmpSet) {
      for (const b of cmpSet) {
        ops.push([8, a, b]);
        ops.push([1, a, b]);
        ops.push([2, a, b]);
        ops.push([3, a, b]);
        ops.push([4, a, b]);
      }
    }
    for (const a of f32Vals) {
      ops.push([5, a]);
      ops.push([7, a]);
      ops.push([9, a]);
      ops.push([10, a]);
      ops.push([11, a]);
      ops.push([12, a]);
      ops.push([13, a]);
    }
    for (const v of i32Vals) ops.push([6, v]);
    for (const a of u32Vals) {
      for (const b of u32Vals) {
        ops.push([14, a, b]);
        ops.push([15, a, b]);
        ops.push([16, a, b]);
      }
      for (const s of shifts) {
        ops.push([17, a, s]);
        ops.push([18, a, s]);
      }
    }

    const words = [ops.length];
    for (const rec of ops) words.push(...rec);
    const input = packI32s(words);

    const got = unpackI32s(execFileSync(all18Bin, { input, maxBuffer: 32 << 20 }));
    const exp = unpackI32s(execFileSync(oracleBin, { input, maxBuffer: 32 << 20 }));
    assert.equal(got.length, ops.length);
    assert.equal(exp.length, ops.length);

    let nanCount = 0;
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i][0];
      const g = got[i];
      const e = exp[i];
      const isF32Res = op === 1 || op === 2 || op === 3 || op === 4 || op === 5;
      const gNan = ((g & 0x7fffffff) >>> 0) > 0x7f800000;
      const eNan = ((e & 0x7fffffff) >>> 0) > 0x7f800000;
      if (isF32Res && gNan && eNan) {
        nanCount++;
        continue;
      }
      assert.equal(g, e, `mismatch #${i} op=${JSON.stringify(ops[i])}: got=${g} (0x${(g >>> 0).toString(16)}) exp=${e} (0x${(e >>> 0).toString(16)})`);
    }

    // 6. Verify f32 ops preserve hoisted f64 xmm registers (xmm6..xmm15) inside a loop
    const mixSrc = `program
${IO_HELPERS}
extern fn r4_f64_from_i32(v: Int) -> Int
extern fn r4_f64_add(dst: Int, a: Int, b: Int) -> Int
extern fn r4_f64_to_i32(h: Int) -> Int
extern fn r4_f64_free(h: Int) -> Int
${ALL18_DECLS}
fn main() -> Int {
  let acc = r4_f64_from_i32(100)
  let one = r4_f64_from_i32(1)
  let mut f = r4_f32_from_i32_bits(1)
  let step = r4_f32_from_i32_bits(2)
  let mut u = 1
  let mut i = 0
  while i < 10 {
    r4_f64_add(acc, acc, one)
    f = r4_f32_add_bits(f, step)
    u = r4_u32_add_wrap(r4_u32_rotl(u, 3), i)
    i = i + 1
  }
  wr32(r4_f64_to_i32(acc))
  wr32(r4_f32_to_i32_bits(r4_f32_floor_bits(r4_f32_sqrt_bits(r4_f32_mul_bits(f, r4_f32_from_i32_bits(4))))))
  wr32(u)
  r4_f64_free(one)
  r4_f64_free(acc)
  return 0
}
`;
    compileToObj(rc5_3, mixSrc, path.join(tmp, 'mix.o'));
    const mixBin = path.join(tmp, 'mix');
    execFileSync('gcc', ['-no-pie', '-o', mixBin, path.join(tmp, 'mix.o'), rt5FastO]);
    const mixOut = unpackI32s(execFileSync(mixBin));
    assert.equal(mixOut[0], 110);
    assert.equal(mixOut[1], 9);
    let eu = 1;
    for (let i = 0; i < 10; i++) eu = i32(i32((eu << 3) | (eu >>> 29)) + i);
    assert.equal(mixOut[2], eu);

    // 7. Benchmark tight f32+u32 loop and pure u32 loop: rc5opt_3 (inline) vs rc4opt_3 (C runtime calls)
    const benchSrc = `program
${IO_HELPERS}
${ALL18_DECLS}
fn main() -> Int {
  let n = 20000000
  let a = r4_f32_from_i32_bits(3)
  let b = r4_f32_from_i32_bits(5)
  let c = r4_f32_from_i32_bits(7)
  let mut x = r4_f32_from_i32_bits(1)
  let mut y = r4_f32_from_i32_bits(2)
  let mut h = 305419896
  let mut i = 0
  while i < n {
    let t = r4_f32_add_bits(r4_f32_mul_bits(x, a), b)
    x = r4_f32_abs_bits(r4_f32_sub_bits(t, c))
    y = r4_f32_add_bits(y, r4_f32_neg_bits(x))
    h = r4_u32_add_wrap(r4_u32_rotl(h, 7), r4_u32_mul_wrap(i, -1640531535))
    i = i + 1
  }
  wr32(r4_f32_to_i32_bits(r4_f32_add_bits(x, y)) ^ h)
  return 0
}
`;
    const benchU32Src = `program
${IO_HELPERS}
${ALL18_DECLS}
fn main() -> Int {
  let n = 40000000
  let mut h = 305419896
  let mut g = 1144201745
  let mut i = 0
  while i < n {
    h = r4_u32_add_wrap(r4_u32_rotl(h, 7), r4_u32_mul_wrap(i, -1640531535))
    g = r4_u32_add_wrap(r4_u32_rotl(g, 13), r4_u32_mul_wrap(h, -1640531535))
    i = i + 1
  }
  wr32(h ^ g)
  return 0
}
`;
    const benchSqrtSrc = `program
${IO_HELPERS}
${ALL18_DECLS}
fn main() -> Int {
  let n = 4000000
  let half = 1056964608
  let three = r4_f32_from_i32_bits(3)
  let one = r4_f32_from_i32_bits(1)
  let mut x = r4_f32_from_i32_bits(2)
  let mut i = 0
  while i < n {
    x = r4_f32_sqrt_bits(r4_f32_abs_bits(r4_f32_sub_bits(r4_f32_add_bits(r4_f32_mul_bits(x, half), three), one)))
    i = i + 1
  }
  wr32(x)
  return 0
}
`;
    const nestedSrc = `program
${IO_HELPERS}
${ALL18_DECLS}
fn main() -> Int {
  let a = r4_f32_from_i32_bits(3)
  let b = r4_f32_from_i32_bits(5)
  let c = r4_f32_from_i32_bits(7)
  let d = 1056964608
  let e = -1090519040
  let qnan = 2143294004
  let neg0 = -2147483648
  // Deeply nested tree exercising dst_xmm 0..3 spill paths, floor/ceil/round, neg/abs, sqrt, cmp, to_i32
  let r0 = r4_f32_add_bits(
    r4_f32_mul_bits(r4_f32_sub_bits(a, b), r4_f32_add_bits(c, d)),
    r4_f32_sqrt_bits(r4_f32_abs_bits(r4_f32_sub_bits(r4_f32_neg_bits(a), r4_f32_mul_bits(b, r4_f32_add_bits(c, r4_f32_sub_bits(d, e))))))
  )
  wr32(r0)
  wr32(r4_f32_floor_bits(r4_f32_add_bits(e, r4_f32_mul_bits(a, d))))
  wr32(r4_f32_ceil_bits(r4_f32_sub_bits(r4_f32_neg_bits(d), a)))
  wr32(r4_f32_round_bits(r4_f32_add_bits(r4_f32_from_i32_bits(2), d)))
  wr32(r4_f32_round_bits(r4_f32_neg_bits(1056964609))) // -0.50000006f
  wr32(r4_f32_round_bits(r4_f32_abs_bits(neg0)))
  wr32(r4_f32_to_i32_bits(r4_f32_add_bits(qnan, a)))
  wr32(r4_f32_cmp_bits(r4_f32_add_bits(qnan, a), b))
  wr32(r4_f32_cmp_bits(r4_f32_mul_bits(a, b), r4_f32_add_bits(c, r4_f32_from_i32_bits(8))))
  wr32(r4_f32_cmp_bits(r4_f32_sub_bits(a, b), r4_f32_sub_bits(c, d)))
  // Deeply nested floor/ceil/round on right-hand side (hits dst_xmm == 2 / 3 save/restore)
  let r1 = r4_f32_add_bits(
    r4_f32_mul_bits(a, b),
    r4_f32_add_bits(
      r4_f32_sub_bits(c, d),
      r4_f32_round_bits(r4_f32_add_bits(r4_f32_floor_bits(r4_f32_add_bits(e, c)), r4_f32_ceil_bits(r4_f32_sub_bits(d, a))))
    )
  )
  wr32(r1)
  // Loop with break and continue verifying hoisted f32 writeback on break
  let mut lx = r4_f32_from_i32_bits(1)
  let mut ly = r4_f32_from_i32_bits(10)
  let mut k = 0
  while k < 20 {
    k = k + 1
    if k == 3 { continue }
    lx = r4_f32_add_bits(lx, d)
    ly = r4_f32_sub_bits(ly, lx)
    if k == 7 { break }
  }
  wr32(lx)
  wr32(ly)
  // Reverse self-update (dst read in right operand: x = y + x)
  let mut rx = r4_f32_from_i32_bits(2)
  let mut ry = r4_f32_from_i32_bits(3)
  let mut j = 0
  while j < 5 {
    rx = r4_f32_add_bits(ry, rx)
    ry = r4_f32_add_bits(rx, ry)
    j = j + 1
  }
  wr32(rx)
  wr32(ry)
  // Non-pure f32 args (mixed with u32 ops & nested calls)
  let mut mix = r4_f32_from_i32_bits(1)
  let mut m = 0
  while m < 4 {
    mix = r4_f32_add_bits(mix, r4_f32_from_i32_bits(r4_u32_add_wrap(m, 1)))
    m = m + 1
  }
  wr32(mix)
  return 0
}
`;
    const nObj5 = compileToObj(rc5_3, nestedSrc, path.join(tmp, 'nested_rc5.o'));
    const nObj4 = compileToObj(seedRc4Opt, nestedSrc, path.join(tmp, 'nested_rc4.o'));
    const nWinObj = compileToObj(rc5win64, nestedSrc, path.join(tmp, 'nested_win64.o'));
    const nArmElf = compileToObj(rc5arm64, nestedSrc, path.join(tmp, 'nested_arm64.o'));
    const nArmMachO = compileToObj(rc5arm64, nestedSrc, path.join(tmp, 'nested_arm64_macho.o'), ['--format', 'macho']);
    assert.deepEqual(parseElf64Undef(nObj5).undef, ['runelle_read', 'runelle_write']);
    assert.deepEqual(parseCoffMeta(nWinObj).undef, ['runelle_read', 'runelle_write']);
    assert.deepEqual(parseElf64Undef(nArmElf).undef, ['runelle_read', 'runelle_write']);
    assert.deepEqual(parseMachO64Undef(nArmMachO).undef, ['_runelle_read', '_runelle_write']);

    // Verify Win64 NEVER touches non-volatile xmm6..xmm15 and balances any saved rdi/rsi/r12/r13
    for (const wObjPath of [path.join(tmp, 'all18_win64.o'), path.join(tmp, 'nested_win64.o')]) {
      const dis = execFileSync('objdump', ['-d', '-M', 'intel', wObjPath], { encoding: 'utf8' });
      assert.doesNotMatch(dis, /\bxmm(?:[6-9]|1[0-5])\b/, `Win64 clobbered non-volatile XMM in ${wObjPath}`);
      for (const reg of ['rdi', 'rsi', 'r12', 'r13']) {
        const pushes = (dis.match(new RegExp(`\\bpush\\s+${reg}\\b`, 'g')) || []).length;
        const pops = (dis.match(new RegExp(`\\bpop\\s+${reg}\\b`, 'g')) || []).length;
        assert.equal(pushes, pops, `Unbalanced Win64 save/restore of ${reg} in ${wObjPath}`);
      }
    }

    // Verify nested f32 chain on x64 keeps values in XMM across sqrt(abs(sub(add(mul)))) without movd round-trips
    const sqrtX64Obj = compileToObj(rc5_3, benchSqrtSrc, path.join(tmp, 'sqrtss_rc5.o'));
    const sqrtDis = execFileSync('objdump', ['-d', '-M', 'intel', path.join(tmp, 'sqrtss_rc5.o')], { encoding: 'utf8' });
    assert.match(sqrtDis, /mulss\s+xmm[45],/, 'Expected loop-resident xmm4/xmm5 mulss in sqrtss chain');
    assert.match(sqrtDis, /sqrtss\s+xmm[45],xmm[45]/, 'Expected direct in-place sqrtss xmm4,xmm4');
    assert.doesNotMatch(sqrtDis, /movd\s+eax,xmm[045]\s*\n[^\n]*\band\s+/, 'Unexpected GPR round-trip for abs inside sqrtss chain');
    assert.deepEqual(parseElf64Undef(sqrtX64Obj).undef, ['runelle_read', 'runelle_write']);

    // Verify nested f32 chain on ARM64 emits fneg/fabs/fsqrt in FP regs with zero fmov w0/s0 round-trips inside chain
    const sqrtArmObj = compileToObj(rc5arm64, benchSqrtSrc, path.join(tmp, 'sqrtss_arm64.o'));
    const sqrtArmInfo = parseElf64Undef(sqrtArmObj);
    assert.deepEqual(sqrtArmInfo.undef, ['runelle_read', 'runelle_write']);
    const sqrtArmWords = [];
    for (let o = 0; o + 4 <= sqrtArmInfo.text.length; o += 4) sqrtArmWords.push(sqrtArmInfo.text.readUInt32LE(o));
    assert.ok(sqrtArmWords.includes(0x1e20c000), 'Expected ARM64 fabs s0, s0 in nested sqrt chain');
    assert.ok(sqrtArmWords.includes(0x1e21c000), 'Expected ARM64 fsqrt s0, s0 in nested sqrt chain');

    const nBin5 = path.join(tmp, 'nested_rc5');
    const nBin4 = path.join(tmp, 'nested_rc4');
    execFileSync('gcc', ['-no-pie', '-o', nBin5, path.join(tmp, 'nested_rc5.o'), rt4O]);
    execFileSync('gcc', ['-no-pie', '-o', nBin4, path.join(tmp, 'nested_rc4.o'), rt4O, rtSys64O, rtScalarO]);
    assert.deepEqual(unpackI32s(execFileSync(nBin5)), unpackI32s(execFileSync(nBin4)));

    const timeMedian = bin => {
      const trials = [];
      let out;
      for (let t = 0; t < 3; t++) {
        const t0 = process.hrtime.bigint();
        out = unpackI32s(execFileSync(bin));
        trials.push(Number(process.hrtime.bigint() - t0) / 1e6);
      }
      trials.sort((x, y) => x - y);
      return { out, ms: trials[1] };
    };

    const runBench = (tag, src) => {
      const o5 = compileToObj(rc5_3, src, path.join(tmp, `${tag}_rc5.o`));
      const o4 = compileToObj(seedRc4Opt, src, path.join(tmp, `${tag}_rc4.o`));
      assert.deepEqual(parseElf64Undef(o5).undef, ['runelle_read', 'runelle_write']);
      assert.ok(parseElf64Undef(o4).undef.some(s => s.startsWith('r4_f32_') || s.startsWith('r4_u32_')));
      const b5 = path.join(tmp, `${tag}_rc5`);
      const b4 = path.join(tmp, `${tag}_rc4`);
      execFileSync('gcc', ['-no-pie', '-o', b5, path.join(tmp, `${tag}_rc5.o`), rt4O]);
      execFileSync('gcc', ['-no-pie', '-o', b4, path.join(tmp, `${tag}_rc4.o`), rt4O, rtSys64O, rtScalarO]);
      const r5 = timeMedian(b5);
      const r4 = timeMedian(b4);
      assert.deepEqual(r5.out, r4.out);
      return { out: r5.out, rc5_ms: Number(r5.ms.toFixed(2)), rc4_ms: Number(r4.ms.toFixed(2)), speedup_x: Number((r4.ms / r5.ms).toFixed(2)) };
    };

    const f32u32Bench = runBench('f32u32', benchSrc);
    const u32Bench = runBench('u32', benchU32Src);
    const sqrtssBench = runBench('sqrtss', benchSqrtSrc);
    assert.ok(f32u32Bench.speedup_x > 1.15, `Expected f32+u32 speedup > 1.15x, got ${f32u32Bench.speedup_x}x`);
    assert.ok(u32Bench.speedup_x > 1.5, `Expected u32 speedup > 1.5x, got ${u32Bench.speedup_x}x`);
    assert.ok(sqrtssBench.speedup_x > 1.05, `Expected sqrtss speedup > 1.05x, got ${sqrtssBench.speedup_x}x`);

    console.log(JSON.stringify({
      rc5opt_sha256: sha(o3),
      ops_tested: ops.length,
      nan_pairs_verified: nanCount,
      win64_ovfl_relocs: bigMeta.ovflCount,
      f32u32_bench: f32u32Bench,
      u32_bench: u32Bench,
      sqrtss_bench: sqrtssBench,
    }));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
