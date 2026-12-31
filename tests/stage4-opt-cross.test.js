'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const STAGE4_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage4');
const STDLIB_S4_DIR = path.join(REPO_ROOT, 'stdlib', 'stage4');
const CROSS_OPT_VERIFY_JS = path.join(REPO_ROOT, 'tools', 'ci', 'stage4-cross-opt-verify.js');

const { executeArm64 } = require(path.join(REPO_ROOT, 'compiler', 'experimental', 'module-bytes', 'arm64-decode'));
const { validateStage4Elf64, validateStage4MachO } = require(path.join(REPO_ROOT, 'tools', 'ci', 'stage4-cross-verify.js'));
const {
  validateStage4CoffOpt,
  bootstrapOptCrossCompilers,
  extractBenchWorkload,
} = require(CROSS_OPT_VERIFY_JS);

const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };
const SKIP = process.platform !== 'linux' || process.arch !== 'x64';

function runBounded(exe, args = [], opts = {}) {
  const { input, cwd, env = CLEAN_ENV } = opts;
  const r = spawnSync('/usr/bin/setpriv', [
    '--no-new-privs', '/usr/bin/prlimit', '--cpu=10', '--', exe, ...args,
  ], { cwd, env, input, maxBuffer: 32 << 20, timeout: 20000 });
  if (r.error) throw r.error;
  return r;
}

function assertCleanElfExe(exePath, env) {
  const ph = execFileSync('readelf', ['-lW', exePath], { encoding: 'utf8', env, timeout: 15000 });
  assert.match(ph, /GNU_STACK.* RW /, `${exePath} must have GNU_STACK RW`);
  const dyn = execFileSync('readelf', ['-d', exePath], { encoding: 'utf8', env, timeout: 15000 });
  const needed = dyn.split('\n').filter(l => l.includes('(NEEDED)'));
  assert.equal(needed.length, 1, `expected only libc.so.6 NEEDED in ${exePath}`);
  assert.match(needed[0], /\[libc\.so\.6\]/);
}

// Offline Linux x64 MS-ABI canary trampoline verifying ALL 7 Win64 non-volatile registers
// (rbx, rsi, rdi, r12, r13, r14, r15) are preserved across runelle_stage4_entry (normal & trap unwind).
const WIN64_MSABI_SHIM_S = `.intel_syntax noprefix
.text
.globl call_win64_opt_checked
call_win64_opt_checked:
  push rbp
  mov rbp, rsp
  push rbx
  push r12
  push r13
  push r14
  push r15
  sub rsp, 56
  mov [rbp-48], rdi
  mov [rbp-56], rsi
  mov r10, [rbp-48]
  movabs rbx, 0x1122334455667788
  movabs rsi, 0x2233445566778899
  movabs rdi, 0x33445566778899aa
  movabs r12, 0x445566778899aabb
  movabs r13, 0x5566778899aabbcc
  movabs r14, 0x66778899aabbccdd
  movabs r15, 0x778899aabbccddee
  call r10
  mov r8d, eax
  movabs r9, 0x1122334455667788
  cmp rbx, r9
  jne .Lclobber
  movabs r9, 0x2233445566778899
  cmp rsi, r9
  jne .Lclobber
  movabs r9, 0x33445566778899aa
  cmp rdi, r9
  jne .Lclobber
  movabs r9, 0x445566778899aabb
  cmp r12, r9
  jne .Lclobber
  movabs r9, 0x5566778899aabbcc
  cmp r13, r9
  jne .Lclobber
  movabs r9, 0x66778899aabbccdd
  cmp r14, r9
  jne .Lclobber
  movabs r9, 0x778899aabbccddee
  cmp r15, r9
  jne .Lclobber
  mov rcx, [rbp-56]
  mov DWORD PTR [rcx], r8d
  xor eax, eax
  jmp .Ldone
.Lclobber:
  mov eax, 1
.Ldone:
  add rsp, 56
  pop r15
  pop r14
  pop r13
  pop r12
  pop rbx
  pop rbp
  ret
.section .note.GNU-stack,"",@progbits
`;

const WIN64_MSABI_RUNNER_C = `#define _GNU_SOURCE
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
extern int call_win64_opt_checked(void *fn, int32_t *out_rc);
static uint16_t rd16(const uint8_t *p) { return (uint16_t)(p[0] | (p[1] << 8)); }
static uint32_t rd32(const uint8_t *p) {
  return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}
int main(int argc, char **argv) {
  if (argc != 2) return 10;
  FILE *f = fopen(argv[1], "rb");
  if (!f) return 11;
  fseek(f, 0, SEEK_END);
  long len = ftell(f);
  fseek(f, 0, SEEK_SET);
  if (len < 60) return 12;
  uint8_t *obj = malloc((size_t)len);
  if (!obj || (long)fread(obj, 1, (size_t)len, f) != len) return 13;
  fclose(f);
  if (rd16(obj) != 0x8664 || rd16(obj + 2) != 1) return 14;
  uint32_t raw_sz = rd32(obj + 36);
  uint32_t raw_ptr = rd32(obj + 40);
  uint16_t nrel = rd16(obj + 52);
  if (nrel != 0 || raw_sz == 0 || (long)(raw_ptr + raw_sz) > len) return 15;
  size_t pages = ((size_t)raw_sz + 4095u) & ~4095u;
  void *code = mmap(NULL, pages, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  if (code == MAP_FAILED) return 16;
  memcpy(code, obj + raw_ptr, raw_sz);
  if (mprotect(code, pages, PROT_READ | PROT_EXEC) != 0) return 17;
  int32_t rc = -999;
  int bad = call_win64_opt_checked(code, &rc);
  munmap(code, pages);
  free(obj);
  if (bad != 0) return 99;
  printf("%d\\n", (int)rc);
  return 0;
}
`;

// Independent AArch64 binary instruction decoder covering the full optimizing emitter ISA
// (adds/subs/add/sub, smull/sxtw/sdiv/msub, bitmask and/orr/eor/ands, shifts, cbz/cbnz/tbz/tbnz,
// b.cond/b/bl/ret, movz/movn/movk, ldr/str/ldur/stur/stp/ldp), enforcing 16-byte SP alignment
// and preservation of all callee-saved registers x19..x29 and sp.
const signExt = (val, bits) => BigInt.asIntN(bits, BigInt(val));
const i32 = v => Number(BigInt.asIntN(32, v));
const u32 = v => BigInt.asUintN(32, v);

function condOk(cond, f) {
  switch (cond) {
    case 0: return f.Z;
    case 1: return !f.Z;
    case 2: return f.C;
    case 3: return !f.C;
    case 4: return f.N;
    case 5: return !f.N;
    case 6: return f.V;
    case 7: return !f.V;
    case 8: return f.C && !f.Z;
    case 9: return !f.C || f.Z;
    case 10: return f.N === f.V;
    case 11: return f.N !== f.V;
    case 12: return !f.Z && f.N === f.V;
    case 13: return f.Z || f.N !== f.V;
    case 14: case 15: return true;
    default: throw new Error(`Bad AArch64 cond: ${cond}`);
  }
}
function flagsAdd(a, b, bits) {
  const mask = (1n << BigInt(bits)) - 1n;
  const sign = 1n << BigInt(bits - 1);
  const ua = a & mask, ub = b & mask;
  const us = ua + ub, res = us & mask;
  const sa = (ua & sign) !== 0n, sb = (ub & sign) !== 0n, sr = (res & sign) !== 0n;
  return { res, N: sr, Z: res === 0n, C: us > mask, V: sa === sb && sr !== sa };
}
function flagsSub(a, b, bits) {
  const mask = (1n << BigInt(bits)) - 1n;
  const sign = 1n << BigInt(bits - 1);
  const ua = a & mask, ub = b & mask;
  const res = (ua - ub) & mask;
  const sa = (ua & sign) !== 0n, sb = (ub & sign) !== 0n, sr = (res & sign) !== 0n;
  return { res, N: sr, Z: res === 0n, C: ua >= ub, V: sa !== sb && sr !== sa };
}
function decodeBitmask(N, immr, imms, regBits) {
  const len = 31 - Math.clz32(((N << 6) | (~imms & 0x3f)) >>> 0);
  if (len < 1) throw new Error('Invalid logical bitmask imm');
  const esize = 1 << len;
  const levels = esize - 1;
  const S = imms & levels;
  const R = immr & levels;
  const ones = (1n << BigInt(S + 1)) - 1n;
  let welem = ones;
  if (R !== 0) {
    const emask = (1n << BigInt(esize)) - 1n;
    welem = ((ones >> BigInt(R)) | (ones << BigInt(esize - R))) & emask;
  }
  let res = 0n;
  for (let i = 0; i < regBits; i += esize) res |= welem << BigInt(i);
  return BigInt.asUintN(regBits, res);
}

function execArm64Opt(text, maxSteps = 5000000) {
  assert(Buffer.isBuffer(text) && text.length > 0 && text.length % 4 === 0);
  const nIns = text.length / 4;
  const insns = new Uint32Array(nIns);
  for (let i = 0; i < nIns; i++) insns[i] = text.readUInt32LE(i * 4);
  const STACK_BASE = 0x100000n, STACK_SIZE = 0x100000;
  const RET_SENTINEL = 0xdeadbeef0000n;
  const stack = new Uint8Array(STACK_SIZE);
  const dv = new DataView(stack.buffer);
  const rmem = (a, sz) => {
    assert(a >= STACK_BASE && a + BigInt(sz) <= STACK_BASE + BigInt(STACK_SIZE), `read OOB 0x${a.toString(16)}`);
    const o = Number(a - STACK_BASE);
    return sz === 4 ? BigInt(dv.getUint32(o, true)) : dv.getBigUint64(o, true);
  };
  const wmem = (a, sz, v) => {
    assert(a >= STACK_BASE && a + BigInt(sz) <= STACK_BASE + BigInt(STACK_SIZE), `write OOB 0x${a.toString(16)}`);
    const o = Number(a - STACK_BASE);
    if (sz === 4) dv.setUint32(o, Number(u32(v)), true);
    else dv.setBigUint64(o, BigInt.asUintN(64, v), true);
  };
  const regs = new BigUint64Array(31);
  const canaries = {};
  for (let r = 19; r <= 29; r++) {
    canaries[r] = 0x1100220033004400n + BigInt(r) * 0x0102030405n;
    regs[r] = canaries[r];
  }
  let sp = STACK_BASE + BigInt(STACK_SIZE);
  const initSP = sp;
  regs[30] = RET_SENTINEL;
  const getX = r => r === 31 ? 0n : regs[r];
  const getW = r => r === 31 ? 0n : u32(regs[r]);
  const setX = (r, v) => { if (r !== 31) regs[r] = BigInt.asUintN(64, v); };
  const setW = (r, v) => { if (r !== 31) regs[r] = u32(v); };
  const getXS = r => r === 31 ? sp : regs[r];
  const setXS = (r, v) => { const nv = BigInt.asUintN(64, v); if (r === 31) sp = nv; else regs[r] = nv; };
  let f = { N: false, Z: false, C: false, V: false };
  let pc = 0n, steps = 0;
  const stats = { cbz: 0, cbnz: 0, tbz: 0, tbnz: 0, adds: 0, subs: 0, smull: 0, msub: 0 };

  while (pc !== RET_SENTINEL) {
    assert(++steps <= maxSteps, `AArch64 step budget exceeded at pc=0x${pc.toString(16)}`);
    const ins = insns[Number(pc / 4n)];
    let npc = pc + 4n;
    const m = (mask, val) => ((ins & mask) >>> 0) === val;
    if ((ins >>> 0) === 0xd65f03c0) npc = regs[30];
    else if (m(0xfc000000, 0x14000000)) npc = pc + signExt(ins & 0x03ffffff, 26) * 4n;
    else if (m(0xfc000000, 0x94000000)) { regs[30] = pc + 4n; npc = pc + signExt(ins & 0x03ffffff, 26) * 4n; }
    else if (m(0xff000010, 0x54000000)) { if (condOk(ins & 15, f)) npc = pc + signExt((ins >>> 5) & 0x7ffff, 19) * 4n; }
    else if (m(0xff000000, 0x34000000)) { stats.cbz++; if (getW(ins & 31) === 0n) npc = pc + signExt((ins >>> 5) & 0x7ffff, 19) * 4n; }
    else if (m(0xff000000, 0x35000000)) { stats.cbnz++; if (getW(ins & 31) !== 0n) npc = pc + signExt((ins >>> 5) & 0x7ffff, 19) * 4n; }
    else if (m(0x7f000000, 0x36000000)) {
      stats.tbz++;
      const bit = (((ins >>> 31) & 1) << 5) | ((ins >>> 19) & 31);
      if (((getX(ins & 31) >> BigInt(bit)) & 1n) === 0n) npc = pc + signExt((ins >>> 5) & 0x3fff, 14) * 4n;
    } else if (m(0x7f000000, 0x37000000)) {
      stats.tbnz++;
      const bit = (((ins >>> 31) & 1) << 5) | ((ins >>> 19) & 31);
      if (((getX(ins & 31) >> BigInt(bit)) & 1n) !== 0n) npc = pc + signExt((ins >>> 5) & 0x3fff, 14) * 4n;
    } else if (m(0xffe00000, 0x52800000) || m(0xffe00000, 0x52a00000)) {
      setW(ins & 31, BigInt((ins >>> 5) & 0xffff) << BigInt(((ins >>> 21) & 3) * 16));
    } else if (m(0xffe00000, 0x12800000) || m(0xffe00000, 0x12a00000)) {
      setW(ins & 31, ~(BigInt((ins >>> 5) & 0xffff) << BigInt(((ins >>> 21) & 3) * 16)));
    } else if (m(0xffe00000, 0x72800000) || m(0xffe00000, 0x72a00000)) {
      const sh = BigInt(((ins >>> 21) & 3) * 16);
      setW(ins & 31, (getW(ins & 31) & ~(0xffffn << sh)) | (BigInt((ins >>> 5) & 0xffff) << sh));
    } else if (m(0xffe0ffe0, 0x2a0003e0)) setW(ins & 31, getW((ins >>> 16) & 31));
    else if (m(0xffe0ffe0, 0xaa0003e0)) setX(ins & 31, getX((ins >>> 16) & 31));
    else if (m(0xffe0ffe0, 0x2a2003e0)) setW(ins & 31, ~getW((ins >>> 16) & 31));
    else if (m(0xffc00000, 0x12000000)) setW(ins & 31, getW((ins >>> 5) & 31) & decodeBitmask((ins >>> 22) & 1, (ins >>> 16) & 63, (ins >>> 10) & 63, 32));
    else if (m(0xffc00000, 0x32000000)) setW(ins & 31, getW((ins >>> 5) & 31) | decodeBitmask((ins >>> 22) & 1, (ins >>> 16) & 63, (ins >>> 10) & 63, 32));
    else if (m(0xffc00000, 0x52000000)) setW(ins & 31, getW((ins >>> 5) & 31) ^ decodeBitmask((ins >>> 22) & 1, (ins >>> 16) & 63, (ins >>> 10) & 63, 32));
    else if (m(0xffc00000, 0x72000000)) {
      const res = u32(getW((ins >>> 5) & 31) & decodeBitmask((ins >>> 22) & 1, (ins >>> 16) & 63, (ins >>> 10) & 63, 32));
      f = { N: (res & 0x80000000n) !== 0n, Z: res === 0n, C: false, V: false };
      setW(ins & 31, res);
    } else if (m(0xffe0fc00, 0x0a000000)) setW(ins & 31, getW((ins >>> 5) & 31) & getW((ins >>> 16) & 31));
    else if (m(0xffe0fc00, 0x2a000000)) setW(ins & 31, getW((ins >>> 5) & 31) | getW((ins >>> 16) & 31));
    else if (m(0xffe0fc00, 0x4a000000)) setW(ins & 31, getW((ins >>> 5) & 31) ^ getW((ins >>> 16) & 31));
    else if (m(0xffe0fc00, 0x6a000000)) {
      const res = u32(getW((ins >>> 5) & 31) & getW((ins >>> 16) & 31));
      f = { N: (res & 0x80000000n) !== 0n, Z: res === 0n, C: false, V: false };
      setW(ins & 31, res);
    } else if (m(0xffc00000, 0x53000000)) {
      const immr = (ins >>> 16) & 63, imms = (ins >>> 10) & 63;
      const val = getW((ins >>> 5) & 31);
      if (imms === 31) setW(ins & 31, val >> BigInt(immr));
      else if (imms + 1 === immr) setW(ins & 31, val << BigInt(31 - imms));
      else throw new Error(`Unhandled UBFM32 immr=${immr} imms=${imms}`);
    } else if (m(0xffc00000, 0x13000000)) {
      const immr = (ins >>> 16) & 63, imms = (ins >>> 10) & 63;
      assert.equal(imms, 31, 'Unhandled SBFM32');
      setW(ins & 31, BigInt(i32(getW((ins >>> 5) & 31)) >> immr));
    } else if (m(0xfffffc00, 0x93407c00)) setX(ins & 31, signExt(getW((ins >>> 5) & 31), 32));
    else if (m(0xffc00000, 0xd3400000)) {
      const immr = (ins >>> 16) & 63, imms = (ins >>> 10) & 63;
      assert.equal(imms, 63, 'Unhandled UBFM64');
      setX(ins & 31, getX((ins >>> 5) & 31) >> BigInt(immr));
    } else if (m(0xffe0fc00, 0x1ac02000)) setW(ins & 31, getW((ins >>> 5) & 31) << (getW((ins >>> 16) & 31) & 31n));
    else if (m(0xffe0fc00, 0x1ac02400)) setW(ins & 31, getW((ins >>> 5) & 31) >> (getW((ins >>> 16) & 31) & 31n));
    else if (m(0xffe0fc00, 0x1ac02800)) setW(ins & 31, BigInt(i32(getW((ins >>> 5) & 31)) >> Number(getW((ins >>> 16) & 31) & 31n)));
    else if (m(0xffc00000, 0x91000000)) setXS(ins & 31, getXS((ins >>> 5) & 31) + BigInt((ins >>> 10) & 0xfff));
    else if (m(0xffc00000, 0xd1000000)) setXS(ins & 31, getXS((ins >>> 5) & 31) - BigInt((ins >>> 10) & 0xfff));
    else if (m(0xffe0fc00, 0xcb206000)) setXS(ins & 31, getXS((ins >>> 5) & 31) - getX((ins >>> 16) & 31));
    else if (m(0xffc00000, 0x11000000)) setW(ins & 31, getW((ins >>> 5) & 31) + BigInt((ins >>> 10) & 0xfff));
    else if (m(0xffc00000, 0x51000000)) setW(ins & 31, getW((ins >>> 5) & 31) - BigInt((ins >>> 10) & 0xfff));
    else if (m(0xffe0fc00, 0x0b000000)) setW(ins & 31, getW((ins >>> 5) & 31) + getW((ins >>> 16) & 31));
    else if (m(0xffe0fc00, 0x4b000000)) setW(ins & 31, getW((ins >>> 5) & 31) - getW((ins >>> 16) & 31));
    else if (m(0xffc00000, 0x31000000)) { stats.adds++; const r = flagsAdd(getW((ins >>> 5) & 31), BigInt((ins >>> 10) & 0xfff), 32); f = r; setW(ins & 31, r.res); }
    else if (m(0xffc00000, 0x71000000)) { stats.subs++; const r = flagsSub(getW((ins >>> 5) & 31), BigInt((ins >>> 10) & 0xfff), 32); f = r; setW(ins & 31, r.res); }
    else if (m(0xffe0fc00, 0x2b000000)) { stats.adds++; const r = flagsAdd(getW((ins >>> 5) & 31), getW((ins >>> 16) & 31), 32); f = r; setW(ins & 31, r.res); }
    else if (m(0xffe0fc00, 0x6b000000)) { stats.subs++; const r = flagsSub(getW((ins >>> 5) & 31), getW((ins >>> 16) & 31), 32); f = r; setW(ins & 31, r.res); }
    else if (m(0xffe0fc00, 0xeb000000)) { const r = flagsSub(getX((ins >>> 5) & 31), getX((ins >>> 16) & 31), 64); f = r; setX(ins & 31, r.res); }
    else if (m(0xffe0fc00, 0x9b207c00)) { stats.smull++; setX(ins & 31, BigInt(i32(getW((ins >>> 5) & 31))) * BigInt(i32(getW((ins >>> 16) & 31)))); }
    else if (m(0xffe08000, 0x1b008000)) {
      stats.msub++;
      setW(ins & 31, getW((ins >>> 10) & 31) - getW((ins >>> 5) & 31) * getW((ins >>> 16) & 31));
    } else if (m(0xffe0fc00, 0x1ac00c00)) {
      const a = i32(getW((ins >>> 5) & 31)), b = i32(getW((ins >>> 16) & 31));
      if (b === 0) setW(ins & 31, 0n);
      else if (a === -2147483648 && b === -1) setW(ins & 31, 0x80000000n);
      else setW(ins & 31, BigInt(Math.trunc(a / b) | 0));
    } else if (m(0xffff0fe0, 0x1a9f07e0)) setW(ins & 31, condOk(((ins >>> 12) & 15) ^ 1, f) ? 1n : 0n);
    else if (m(0xffc00000, 0xb9400000)) setW(ins & 31, rmem(getXS((ins >>> 5) & 31) + BigInt(((ins >>> 10) & 0xfff) * 4), 4));
    else if (m(0xffc00000, 0xb9000000)) wmem(getXS((ins >>> 5) & 31) + BigInt(((ins >>> 10) & 0xfff) * 4), 4, getW(ins & 31));
    else if (m(0xffe00c00, 0xb8400000)) setW(ins & 31, rmem(getXS((ins >>> 5) & 31) + signExt((ins >>> 12) & 0x1ff, 9), 4));
    else if (m(0xffe00c00, 0xb8000000)) wmem(getXS((ins >>> 5) & 31) + signExt((ins >>> 12) & 0x1ff, 9), 4, getW(ins & 31));
    else if (m(0xffc00000, 0xa9800000)) {
      const rn = (ins >>> 5) & 31, off = signExt((ins >>> 15) & 0x7f, 7) * 8n;
      const addr = getXS(rn) + off;
      if (rn === 31) assert.equal(addr & 15n, 0n, 'Unaligned SP in STP pre-index');
      setXS(rn, addr);
      wmem(addr, 8, getX(ins & 31));
      wmem(addr + 8n, 8, getX((ins >>> 10) & 31));
    } else if (m(0xffc00000, 0xa8c00000)) {
      const rn = (ins >>> 5) & 31, off = signExt((ins >>> 15) & 0x7f, 7) * 8n;
      const addr = getXS(rn);
      if (rn === 31) assert.equal(addr & 15n, 0n, 'Unaligned SP in LDP post-index');
      setX(ins & 31, rmem(addr, 8));
      setX((ins >>> 10) & 31, rmem(addr + 8n, 8));
      setXS(rn, addr + off);
    } else if (m(0xffc00000, 0xa9000000)) {
      const rn = (ins >>> 5) & 31, off = signExt((ins >>> 15) & 0x7f, 7) * 8n;
      const addr = getXS(rn) + off;
      if (rn === 31) assert.equal(addr & 15n, 0n, 'Unaligned SP in STP offset');
      wmem(addr, 8, getX(ins & 31));
      wmem(addr + 8n, 8, getX((ins >>> 10) & 31));
    } else if (m(0xffc00000, 0xa9400000)) {
      const rn = (ins >>> 5) & 31, off = signExt((ins >>> 15) & 0x7f, 7) * 8n;
      const addr = getXS(rn) + off;
      if (rn === 31) assert.equal(addr & 15n, 0n, 'Unaligned SP in LDP offset');
      setX(ins & 31, rmem(addr, 8));
      setX((ins >>> 10) & 31, rmem(addr + 8n, 8));
    } else {
      throw new Error(`Unhandled AArch64 instruction 0x${(ins >>> 0).toString(16).padStart(8, '0')} at pc=0x${pc.toString(16)}`);
    }
    pc = npc;
  }
  for (let r = 19; r <= 29; r++) {
    assert.equal(regs[r], canaries[r], `Callee-saved x${r} clobbered`);
  }
  assert.equal(sp, initSP, 'SP unbalanced on return');
  return { value: i32(regs[0]), stats, steps };
}

test.describe('Runelle Stage-4 Optimizing Cross-Platform Compilers (Win64 PE/COFF + ARM64 ELF64/Mach-O)', { skip: SKIP }, () => {
  let tmp;
  let comps;
  let winRunner;

  const concatLibs = (libs, src) =>
    [...libs.map(l => fs.readFileSync(path.join(STDLIB_S4_DIR, `${l}.runelle`), 'utf8')), src].join('\n') + '\n';

  test.before(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s4-opt-cross-test-'));
    comps = bootstrapOptCrossCompilers(tmp, ['win64-coff', 'arm64-macho', 'arm64-elf']);

    const shimDir = path.join(tmp, 'win64-shim');
    fs.mkdirSync(shimDir);
    fs.writeFileSync(path.join(shimDir, 'shim.S'), WIN64_MSABI_SHIM_S);
    fs.writeFileSync(path.join(shimDir, 'runner.c'), WIN64_MSABI_RUNNER_C);
    execFileSync('gcc', [
      '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror',
      'runner.c', 'shim.S', '-Wl,-z,noexecstack', '-o', 'win64_opt_runner',
    ], { cwd: shimDir, env: comps.cleanEnv, timeout: 15000 });
    winRunner = path.join(shimDir, 'win64_opt_runner');
  });

  test.after(() => {
    if (tmp && fs.existsSync(tmp)) fs.rmSync(tmp, { recursive: true, force: true });
  });

  test('1. Both optimizing cross-compilers compile natively via rc4_3 & rc4opt_3 under poison shims (libc.so.6 only, GNU_STACK RW)', () => {
    assertCleanElfExe(comps.optByRc4['win64-coff'], comps.cleanEnv);
    assertCleanElfExe(comps.opt['win64-coff'], comps.cleanEnv);
    assertCleanElfExe(comps.optByRc4['arm64-elf'], comps.cleanEnv);
    assertCleanElfExe(comps.opt['arm64-elf'], comps.cleanEnv);
  });

  test('2. Pure/edge/trap/TCO/magic-div/inlining suite: rc4_3 === rc4opt_3, Win64 MS-ABI 7-reg canary exec, ARM64 full decoder & arm64-decode.js', () => {
    const outDir = path.join(tmp, 'pure-cases');
    fs.mkdirSync(outDir);

    const cases = [
      ['arith_8p_fib_match', `
        program
        fn w8(a:Int,b:Int,c:Int,d:Int,e:Int,f:Int,g:Int,h:Int)->Int {
          return a*1 + b*2 + c*3 + d*4 + e*5 + f*6 + g*7 + h*8
        }
        fn w8c(a:Int,b:Int,c:Int,d:Int,e:Int,f:Int,g:Int,h:Int)->Int {
          return w8(a+1, b*2, c+3, d-1, e+2, f*3, g+1, h-2)
        }
        fn fib(n:Int)->Int { if n <= 1 { return n } return fib(n - 1) + fib(n - 2) }
        fn main()->Int {
          let mut s = 0
          let mut i = 0
          while i < 10 {
            i = i + 1
            if i % 2 == 0 { continue }
            if i > 7 { break }
            s = s + i
          }
          let m = match s { 16 => 100, _ => 0 }
          return m + fib(10) + w8(1, 2, 3, 4, 5, 6, 7, 8) + w8c(1, 1, 1, 2, 1, 1, 2, 3)
        }
      `, 443, false],
      ['odd_sdep_8arg_mut_neg_iv', `
        program
        fn w8(a:Int,b:Int,c:Int,d:Int,e:Int,f:Int,g:Int,h:Int)->Int {
          return a*1 + b*2 + c*3 + d*4 + e*5 + f*6 + g*7 + h*8
        }
        fn bump(x:Int)->Int { return x + 10 }
        fn take2(a:Int, b:Int)->Int { return a * 100 + b }
        fn div_edge(x:Int)->Int {
          return (x/2) ^ (x/3) ^ (x/5) ^ (x/7) ^ (x/10) ^ (x/13) ^ (x/251) ^ (x/256) ^ (x/1000003) ^ (x/(-2)) ^ (x/(-7))
        }
        fn main()->Int {
          let mut k = 5
          let r1 = bump(k) + w8(k+1, k+2, k+3, k+4, k+5, k+6, k+7, k+8)
          let r2 = (bump(2) + bump(3)) + w8(10+1, 10+2, 10+3, 10+4, 10+5, 10+6, 10+7, 10+8)
          let r3 = take2(k, if k > 0 { k = 9; k } else { 0 })
          let mut c = 10
          let mut cs = 0
          while c > 0 { cs = cs + c; c = c - 1 }
          return r1 + r2 + r3 + cs + (div_edge(-2147483648) & 1023) + (div_edge(2147483647) & 1023)
        }
      `, 2233, false],
      ['self_tco_gcd_sum', `
        program
        fn gcd(a:Int, b:Int)->Int { if b == 0 { return a } return gcd(b, a % b) }
        fn sum_to(n:Int, acc:Int)->Int { if n <= 0 { return acc } return sum_to(n - 1, acc + n) }
        fn main()->Int { return gcd(1071, 462) + sum_to(10000, 0) }
      `, 50005021, false],
      ['branch_fusion_tbz_cbz', `
        program
        fn mix(n:Int)->Int {
          let mut acc = 0
          let mut i = 0
          while i < n {
            if (i & 1) == 0 { acc = acc + 1 }
            if (i & 8) != 0 { acc = acc + 2 }
            if (i & 0x0f) == 0 { acc = acc + 5 }
            if shr(i, 5) != 0 { acc = acc + 3 }
            if (i & 0x55) == 0 { acc = acc + 7 }
            let z = i & 3
            if z == 0 { acc = acc + 11 }
            i = i + 1
          }
          return acc
        }
        fn main()->Int { return mix(100) }
      `, 716, false],
      ['inlining_copy_prop', `
        program
        fn rotr(x:Int, n:Int)->Int { return shr(x, n) | (x << (32 - n)) }
        fn add_bias(a:Int, b:Int)->Int { let y = a; return y + b + 3 }
        fn main()->Int {
          let mut acc = 0x12345678
          let mut i = 0
          while i < 10 { acc = add_bias(rotr(acc, 7), i); i = i + 1 }
          return acc
        }
      `, -671900180, false],
      ['short_circuit_and_dead_branch', `
        program
        fn main()->Int {
          let z = 0
          geis (z == 0 || (10 / z) == 1) && !(z != 0 && (10 / z) == 1)
          if false { return 2147483647 + 1 }
          return 42
        }
      `, 42, true],
      ['90_locals', (() => {
        let s = 'program\nfn main()->Int {\n';
        for (let i = 0; i < 90; i++) s += `  let x${i} = ${i}\n`;
        s += '  let mut t = 0\n';
        for (let i = 0; i < 90; i++) s += `  t = t + x${i}\n`;
        return s + '  return t\n}\n';
      })(), 4005, true],
      ['trap_geis', 'program\nfn main()->Int { geis 4 > 9; return 0 }\n', 2, true],
      ['trap_geis_tbz', 'program\nfn main()->Int { let x = 5; geis (x & 2) != 0; return 0 }\n', 2, false],
      ['trap_geis_cbz', 'program\nfn main()->Int { let x = 0; geis x != 0; return 0 }\n', 2, true],
      ['trap_ovf_add', 'program\nfn main()->Int { let x = 2147483647; return x + 1 }\n', 3, true],
      ['trap_ovf_sub', 'program\nfn main()->Int { let x = -2147483648; return x - 1 }\n', 3, true],
      ['trap_ovf_mul', 'program\nfn main()->Int { let x = 100000; return x * 100000 }\n', 3, true],
      ['trap_ovf_neg', 'program\nfn main()->Int { let x = -2147483648; return -x }\n', 3, true],
      ['trap_div0', 'program\nfn main()->Int { let x = 9; let y = 0; return x / y }\n', 3, true],
      ['trap_div_min', 'program\nfn main()->Int { let x = -2147483648; let y = -1; return x / y }\n', 3, true],
      ['trap_rem_min', 'program\nfn main()->Int { let x = -2147483648; let y = -1; return x % y }\n', 3, true],
      ['trap_iv_le_ovf', 'program\nfn main()->Int { let mut i = 2147483647; while i <= 2147483647 { i = i + 1 } return i }\n', 3, true],
      ['trap_depth', 'program\nfn rec(n:Int)->Int { return rec(n + 1) + 1 }\nfn main()->Int { return rec(0) }\n', 2, true],
      ['trap_abort0', 'program\nfn main()->Int { abort(0); return 9 }\n', 1, true],
      ['trap_abort7', 'program\nfn main()->Int { abort(7); return 9 }\n', 7, true],
      ['trap_in_deep_reg_fn', `
        program
        fn deep(a:Int,b:Int,c:Int,d:Int,e:Int,f:Int,g:Int,h:Int)->Int {
          let mut s1 = a+b; let mut s2 = c+d; let mut s3 = e+f; let mut s4 = g+h
          let mut s5 = s1+s2; let mut s6 = s3+s4; let mut s7 = s5+s6; let mut s8 = s7+1
          let mut i = 0
          while i < 5 {
            s1 = s1+i; s2 = s2+s1; s3 = s3+s2; s4 = s4+s3
            s5 = s5+s4; s6 = s6+s5; s7 = s7+s6; s8 = s8+s7
            i = i + 1
          }
          geis s8 == -1
          return s1+s2+s3+s4+s5+s6+s7+s8
        }
        fn main()->Int { return deep(1,2,3,4,5,6,7,8) }
      `, 2, true],
    ];

    let tbzCount = 0;
    let cbzCount = 0;
    const qemuProbe = spawnSync('qemu-aarch64', ['--version'], { env: comps.cleanEnv });
    const hasQemu = !qemuProbe.error && qemuProbe.status === 0;

    for (const [name, src, wantVal, basicArm64Ok] of cases) {
      // Win64 PE/COFF: rc4_3 === rc4opt_3 + objdump audit + 7-reg canary execution
      const w4 = runBounded(comps.optByRc4['win64-coff'], [], { input: src, cwd: outDir, env: comps.poisonEnv });
      const wO = runBounded(comps.opt['win64-coff'], [], { input: src, cwd: outDir, env: comps.poisonEnv });
      assert.equal(w4.status, 0, `win64(rc4) ${name} failed`);
      assert.equal(wO.status, 0, `win64(rc4opt) ${name} failed`);
      assert(w4.stdout.equals(wO.stdout), `win64 rc4_3 !== rc4opt_3 on ${name}`);
      const wObj = path.join(outDir, `${name}.obj`);
      fs.writeFileSync(wObj, wO.stdout);
      const wMeta = validateStage4CoffOpt(wO.stdout, { expectZeroRelocs: true, objPath: wObj });
      assert.equal(wMeta.objdumpAudited, true);
      const wx = runBounded(winRunner, [wObj], { cwd: outDir, env: comps.cleanEnv });
      assert.equal(wx.status, 0, `win64 exec ${name} status=${wx.status} (99=callee-saved clobber)`);
      assert.equal(Number(wx.stdout.toString().trim()), wantVal, `win64 ${name} mismatch`);

      // ARM64 ELF64 & Mach-O: rc4_3 === rc4opt_3 + ELF .text === Mach-O .text + full decoder execution
      const a4e = runBounded(comps.optByRc4['arm64-elf'], ['--format', 'elf'], { input: src, cwd: outDir, env: comps.poisonEnv });
      const aOe = runBounded(comps.opt['arm64-elf'], ['--format', 'elf'], { input: src, cwd: outDir, env: comps.poisonEnv });
      const a4m = runBounded(comps.optByRc4['arm64-macho'], ['--format', 'macho'], { input: src, cwd: outDir, env: comps.poisonEnv });
      const aOm = runBounded(comps.opt['arm64-macho'], ['--format', 'macho'], { input: src, cwd: outDir, env: comps.poisonEnv });
      assert.equal(a4e.status, 0); assert.equal(aOe.status, 0);
      assert.equal(a4m.status, 0); assert.equal(aOm.status, 0);
      assert(a4e.stdout.equals(aOe.stdout), `arm64 elf rc4_3 !== rc4opt_3 on ${name}`);
      assert(a4m.stdout.equals(aOm.stdout), `arm64 macho rc4_3 !== rc4opt_3 on ${name}`);
      const eMeta = validateStage4Elf64(aOe.stdout, { expectMachine: 183, expectZeroRelocs: true });
      const mMeta = validateStage4MachO(aOm.stdout, { expectZeroRelocs: true });
      assert(eMeta.text.equals(mMeta.text), `arm64 elf !== macho .text on ${name}`);

      const emu = execArm64Opt(eMeta.text);
      assert.equal(emu.value, wantVal, `arm64 ${name} got ${emu.value}, want ${wantVal}`);
      tbzCount += emu.stats.tbz + emu.stats.tbnz;
      cbzCount += emu.stats.cbz + emu.stats.cbnz;

      if (basicArm64Ok) {
        const ref = executeArm64(eMeta.text, 0, Buffer.alloc(264), 'Int');
        assert.equal(ref.ok, true);
        assert.equal(ref.value, wantVal);
      }
      void hasQemu;
    }
    assert(tbzCount > 0, 'Expected tbz/tbnz branch fusion to execute');
    assert(cbzCount > 0, 'Expected cbz/cbnz branch fusion to execute');
  });

  test('3. Standard === Spell byte-identical objects + ARM64 format selectors/precedence + >32 KiB far-trap fallback', () => {
    const outDir = path.join(tmp, 'parity-fmt');
    fs.mkdirSync(outDir);
    const stdS = `
      module math_u
      export const K: Int = 7
      export fn mix(x: Int) -> Int {
        let mut a = x * K
        a = a + 3
        geis a > 10
        return a
      }
      program
      import math_u.mix
      fn main() -> Int {
        let mut s = 0
        let mut i = 0
        while i < 8 { s = s + mix(i + 2); i = i + 1 }
        return s
      }
    `;
    const spellS = `
      domain math_u
      grant rune K: Int = 7
      grant art mix(x: Int) -> Int {
        bind mut a = x * K
        set a = a + 3
        geis a > 10
        return a
      }
      system
      access math_u.mix
      art main() -> Int {
        bind mut s = 0
        bind mut i = 0
        while i < 8 { set s = s + invoke mix(i + 2); set i = i + 1 }
        return s
      }
    `;
    assert(runBounded(comps.opt['win64-coff'], [], { input: stdS, env: comps.poisonEnv }).stdout
      .equals(runBounded(comps.opt['win64-coff'], [], { input: spellS, env: comps.poisonEnv }).stdout));
    assert(runBounded(comps.opt['arm64-elf'], ['--format', 'elf'], { input: stdS, env: comps.poisonEnv }).stdout
      .equals(runBounded(comps.opt['arm64-elf'], ['--format', 'elf'], { input: spellS, env: comps.poisonEnv }).stdout));
    assert(runBounded(comps.opt['arm64-macho'], ['--format', 'macho'], { input: stdS, env: comps.poisonEnv }).stdout
      .equals(runBounded(comps.opt['arm64-macho'], ['--format', 'macho'], { input: spellS, env: comps.poisonEnv }).stdout));

    const tiny = 'program\nfn main()->Int { return 42 }\n';
    const dflt = runBounded(comps.opt['arm64-elf'], [], { input: tiny, env: comps.poisonEnv });
    const fElf = runBounded(comps.opt['arm64-elf'], ['--format', 'elf'], { input: tiny, env: comps.poisonEnv });
    const fMacho = runBounded(comps.opt['arm64-macho'], ['--format', 'macho'], { input: tiny, env: comps.poisonEnv });
    const envMacho = runBounded(comps.opt['arm64-elf'], [], { input: tiny, env: { ...comps.poisonEnv, RUNELLE_ARM64_FORMAT: 'macho' } });
    const dirMacho = runBounded(comps.opt['arm64-elf'], [], { input: '// target: arm64-macho\n' + tiny, env: comps.poisonEnv });
    const prec = runBounded(comps.opt['arm64-elf'], ['--elf'], { input: '// target: arm64-macho\n' + tiny, env: { ...comps.poisonEnv, RUNELLE_ARM64_FORMAT: 'macho' } });
    const bad = runBounded(comps.opt['arm64-elf'], ['--format', 'bogus'], { input: tiny, env: comps.poisonEnv });
    assert(dflt.stdout.equals(fElf.stdout));
    assert(fMacho.stdout.equals(envMacho.stdout));
    assert(fMacho.stdout.equals(dirMacho.stdout));
    assert(prec.stdout.equals(fElf.stdout));
    assert.notEqual(bad.status, 0);

    // Force > 32 KiB .text to exercise TBZ/TBNZ far-trap fallback
    let big = 'program\n';
    for (let i = 0; i < 200; i++) {
      big += `fn f${i}(a:Int,b:Int,c:Int,d:Int)->Int { let mut s = a; let mut j = 0; while j < 5 { if (s & 1) == 0 { s = s + b * 3 + (c / 7) } else { s = s + d * 5 + (b % 3) } j = j + 1 } return s }\n`;
    }
    big += 'fn main()->Int { let x = f199(5, 2, 14, 3); geis (x & 1) != 0; return x }\n';
    const bf = runBounded(comps.opt['arm64-elf'], ['--format', 'elf'], { input: big, env: comps.poisonEnv });
    assert.equal(bf.status, 0);
    const bm = validateStage4Elf64(bf.stdout, { expectMachine: 183, expectZeroRelocs: true });
    assert(bm.textSize > 32768);
  });

  test('4. >= 25% .text size reduction vs unoptimized baselines on sieve_arith, hashmap_ops, packet_framer + full stdlib relocs', () => {
    const outDir = path.join(tmp, 'bench-sizes');
    fs.mkdirSync(outDir);
    const workloads = [
      ['sieve_arith', concatLibs(['mem', 'vec', 'str', 'io'], extractBenchWorkload('W1_RUNELLE'))],
      ['hashmap_ops', concatLibs(['mem', 'vec', 'str', 'hashmap', 'io'], extractBenchWorkload('W2_RUNELLE'))],
      ['packet_framer', concatLibs(['mem', 'vec', 'str', 'io'], extractBenchWorkload('W3_RUNELLE'))],
    ];
    for (const [name, src] of workloads) {
      const wb = runBounded(comps.base['win64-coff'], [], { input: src, env: comps.poisonEnv });
      const wo = runBounded(comps.opt['win64-coff'], [], { input: src, env: comps.poisonEnv });
      const wo4 = runBounded(comps.optByRc4['win64-coff'], [], { input: src, env: comps.poisonEnv });
      assert.equal(wb.status, 0); assert.equal(wo.status, 0);
      assert(wo.stdout.equals(wo4.stdout));
      const wBasePath = path.join(outDir, `${name}.base.obj`);
      const wOptPath = path.join(outDir, `${name}.opt.obj`);
      fs.writeFileSync(wBasePath, wb.stdout);
      fs.writeFileSync(wOptPath, wo.stdout);
      const wbMeta = validateStage4CoffOpt(wb.stdout, { expectZeroRelocs: false, objPath: wBasePath, isBaseline: true });
      const woMeta = validateStage4CoffOpt(wo.stdout, { expectZeroRelocs: false, objPath: wOptPath, isBaseline: false });
      const wRed = ((wbMeta.textSize - woMeta.textSize) / wbMeta.textSize) * 100;
      assert(wRed >= 25, `win64 ${name} .text reduction ${wRed.toFixed(2)}% < 25%`);

      const ab = runBounded(comps.base['arm64-elf'], ['--format', 'elf'], { input: src, env: comps.poisonEnv });
      const ao = runBounded(comps.opt['arm64-elf'], ['--format', 'elf'], { input: src, env: comps.poisonEnv });
      const ao4 = runBounded(comps.optByRc4['arm64-elf'], ['--format', 'elf'], { input: src, env: comps.poisonEnv });
      const aom = runBounded(comps.opt['arm64-macho'], ['--format', 'macho'], { input: src, env: comps.poisonEnv });
      assert.equal(ab.status, 0); assert.equal(ao.status, 0); assert.equal(aom.status, 0);
      assert(ao.stdout.equals(ao4.stdout));
      const abMeta = validateStage4Elf64(ab.stdout, { expectMachine: 183 });
      const aoMeta = validateStage4Elf64(ao.stdout, { expectMachine: 183 });
      const amMeta = validateStage4MachO(aom.stdout);
      assert(aoMeta.text.equals(amMeta.text));
      const aRed = ((abMeta.textSize - aoMeta.textSize) / abMeta.textSize) * 100;
      assert(aRed >= 25, `arm64 ${name} .text reduction ${aRed.toFixed(2)}% < 25%`);
    }

    // Full 7-module stdlib + structs/enums/match/strings reloc audit
    const fullSrc = concatLibs(['mem', 'vec', 'str', 'hashmap', 'io', 'net', 'media'], `
      domain arm_opt_demo
      grant form Box2 { a: Int, b: Int }
      grant aspect Kind { Zero, Pair(x: Int, y: Int) }
      system
      art main() -> Int {
        bind bx = Box2 { a: 11, b: 22 }
        bind kd = Kind::Pair(bx.a, bx.b)
        bind r = match kd { Kind::Pair(x, y) => x + y, Zero => 0 }
        bind v = vec_new()
        vec_push(v, r)
        io_println(str_concat("", str_concat("opt=", str_from_i32(vec_get(v, 0)))))
        return 0
      }
    `);
    const ae = runBounded(comps.opt['arm64-elf'], ['--format', 'elf'], { input: fullSrc, env: comps.poisonEnv });
    const am = runBounded(comps.opt['arm64-macho'], ['--format', 'macho'], { input: fullSrc, env: comps.poisonEnv });
    const efPath = path.join(outDir, 'all_stdlib_opt.arm64.o');
    fs.writeFileSync(efPath, ae.stdout);
    const reOut = execFileSync('readelf', ['-W', '-h', '-S', '-s', '-r', efPath], { encoding: 'utf8', env: comps.cleanEnv });
    assert.match(reOut, /Machine:\s+AArch64/);
    assert.match(reOut, /R_AARCH64_ADR_PREL_PG_HI21/);
    assert.match(reOut, /R_AARCH64_ADD_ABS_LO12_NC/);
    assert.match(reOut, /R_AARCH64_CALL26/);
    assert.match(reOut, /\.note\.GNU-stack/);
    const mMeta = validateStage4MachO(am.stdout);
    assert(mMeta.symbols.includes('_runelle_stage4_entry'));
    assert(mMeta.symbols.includes('l_.s0'));
    assert(mMeta.relocTypes.includes(2));
    assert(mMeta.relocTypes.includes(3));
    assert(mMeta.relocTypes.includes(4));
  });

  test('5. tools/ci/stage4-cross-opt-verify.js emit-bundle & verify-bundle --compile-only round-trip', () => {
    const bundleDir = path.join(tmp, 'ci-opt-bundle');
    const runCli = args => {
      const r = spawnSync(process.execPath, [CROSS_OPT_VERIFY_JS, ...args], {
        cwd: REPO_ROOT, encoding: 'utf8', timeout: 180000,
      });
      if (r.error) throw r.error;
      assert.equal(r.status, 0, `stage4-cross-opt-verify ${args.join(' ')} failed:\n${r.stdout}\n${r.stderr}`);
      return r.stdout;
    };
    const emitOut = runCli(['--emit-bundle', bundleDir]);
    assert.match(emitOut, /STAGE4-CROSS-OPT-BUNDLE EMITTED/);
    for (const tgt of ['win64-coff', 'arm64-macho', 'arm64-elf']) {
      const vOut = runCli(['--verify-bundle', bundleDir, '--target', tgt, '--compile-only']);
      assert.match(vOut, new RegExp(`STAGE4-CROSS-OPT-VERIFY PASS: target=${tgt}`));
    }
  });

  test('6. Guardrails: tools/macos/SHA256SUMS passes 73/73', () => {
    execFileSync('sha256sum', ['--quiet', '-c', 'tools/macos/SHA256SUMS'], {
      cwd: REPO_ROOT, env: comps.cleanEnv, timeout: 15000,
    });
    const lines = fs.readFileSync(path.join(REPO_ROOT, 'tools', 'macos', 'SHA256SUMS'), 'utf8').trim().split('\n');
    assert.equal(lines.length, 73);
  });
});
