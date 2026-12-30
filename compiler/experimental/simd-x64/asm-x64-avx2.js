'use strict';

// Pure-JS x86-64 + AVX2 (VEX) machine-code emitter.
// Zero external assemblers or compilers.

const GPR = Object.freeze({
  rax: 0, rcx: 1, rdx: 2, rbx: 3, rsp: 4, rbp: 5, rsi: 6, rdi: 7,
  r8: 8,  r9: 9,  r10: 10, r11: 11, r12: 12, r13: 13, r14: 14, r15: 15,
  eax: 0, ecx: 1, edx: 2, ebx: 3, esp: 4, ebp: 5, esi: 6, edi: 7,
  r8d: 8, r9d: 9, r10d: 10, r11d: 11, r12d: 12, r13d: 13, r14d: 14, r15d: 15,
});

const XMM = Object.freeze(Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`xmm${i}`, i])));
const YMM = Object.freeze(Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`ymm${i}`, i])));

const CC = Object.freeze({
  o: 0x0, no: 0x1, b: 0x2, c: 0x2, nae: 0x2, ae: 0x3, nb: 0x3, nc: 0x3,
  e: 0x4, z: 0x4, ne: 0x5, nz: 0x5, be: 0x6, na: 0x6, a: 0x7, nbe: 0x7,
  s: 0x8, ns: 0x9, l: 0xc, nge: 0xc, ge: 0xd, nl: 0xd, le: 0xe, ng: 0xe, g: 0xf, nle: 0xf,
});

function regId(table, name, kind) {
  if (typeof name === 'number') {
    if (!Number.isInteger(name) || name < 0 || name > 15) throw new Error(`Invalid ${kind} id: ${name}`);
    return name;
  }
  const id = table[name];
  if (id === undefined) throw new Error(`Unknown ${kind}: ${name}`);
  return id;
}

const gpr = name => regId(GPR, name, 'GPR');
const xmm = name => regId(XMM, name, 'XMM');
const ymm = name => regId(YMM, name, 'YMM');

function isInt8(v) {
  return Number.isInteger(v) && v >= -128 && v <= 127;
}

function isInt32(v) {
  return Number.isInteger(v) && v >= -2147483648 && v <= 2147483647;
}

class AsmX64Avx2 {
  constructor() {
    this.bytes = [];
    this.labels = new Map();
    this.fixups = []; // { at, label }
  }

  get offset() {
    return this.bytes.length;
  }

  u8(...vals) {
    for (const v of vals) this.bytes.push(v & 0xff);
  }

  i32(v) {
    const n = v | 0;
    this.bytes.push(n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff);
  }

  align(alignment = 16, pad = 0x90) {
    while (this.bytes.length % alignment !== 0) this.u8(pad);
  }

  label(name) {
    if (this.labels.has(name)) throw new Error(`Duplicate label: ${String(name)}`);
    this.labels.set(name, this.bytes.length);
  }

  rex(w, r, x, b) {
    const v = 0x40 | (w ? 8 : 0) | ((r & 8) ? 4 : 0) | ((x & 8) ? 2 : 0) | ((b & 8) ? 1 : 0);
    if (v !== 0x40) this.u8(v);
  }

  modrm(mod, reg, rm) {
    this.u8(((mod & 3) << 6) | ((reg & 7) << 3) | (rm & 7));
  }

  sib(scale, index, base) {
    const ss = { 1: 0, 2: 1, 4: 2, 8: 3 }[scale];
    if (ss === undefined) throw new Error(`Invalid SIB scale: ${scale}`);
    this.u8((ss << 6) | ((index & 7) << 3) | (base & 7));
  }

  // Emit ModRM (+ optional SIB + disp) for memory operand [base + index*scale + disp].
  memModrm(reg, baseName, indexName = null, scale = 1, disp = 0) {
    const base = gpr(baseName);
    const hasIndex = indexName !== null && indexName !== undefined;
    const index = hasIndex ? gpr(indexName) : 4;
    if (hasIndex && index === 4) throw new Error('rsp cannot be used as SIB index');
    if (!isInt32(disp)) throw new Error(`Displacement out of i32 range: ${disp}`);

    const needDisp0Force = (base & 7) === 5; // rbp/r13 require disp8=0
    let mod = 0;
    if (disp === 0 && !needDisp0Force) mod = 0;
    else if (isInt8(disp)) mod = 1;
    else mod = 2;

    if (hasIndex || (base & 7) === 4) {
      this.modrm(mod, reg, 4);
      this.sib(hasIndex ? scale : 1, index, base);
    } else {
      this.modrm(mod, reg, base);
    }

    if (mod === 1) this.u8(disp);
    else if (mod === 2) this.i32(disp);
  }

  // Emit VEX prefix (2-byte C5 when possible, else 3-byte C4).
  // m: 1=0F, 2=0F38, 3=0F3A; pp: 0=none, 1=66, 2=F3, 3=F2; l: 0=128, 1=256
  vex(m, pp, l, w, reg, vvvv, index, base) {
    const rBit = (reg >> 3) & 1;
    const xBit = (index >> 3) & 1;
    const bBit = (base >> 3) & 1;
    if (m === 1 && w === 0 && xBit === 0 && bBit === 0) {
      this.u8(0xc5, ((rBit ^ 1) << 7) | (((~vvvv) & 0xf) << 3) | ((l & 1) << 2) | (pp & 3));
    } else {
      this.u8(
        0xc4,
        ((rBit ^ 1) << 7) | ((xBit ^ 1) << 6) | ((bBit ^ 1) << 5) | (m & 0x1f),
        ((w & 1) << 7) | (((~vvvv) & 0xf) << 3) | ((l & 1) << 2) | (pp & 3)
      );
    }
  }

  rel32(label) {
    this.fixups.push({ at: this.bytes.length, label });
    this.i32(0);
  }

  // --- Core scalar x86-64 instructions ---

  ret() { this.u8(0xc3); }
  nop() { this.u8(0x90); }

  push_r64(reg) {
    const r = gpr(reg);
    this.rex(0, 0, 0, r);
    this.u8(0x50 + (r & 7));
  }

  pop_r64(reg) {
    const r = gpr(reg);
    this.rex(0, 0, 0, r);
    this.u8(0x58 + (r & 7));
  }

  shl_r64_imm(dst, imm) {
    const d = gpr(dst);
    this.rex(1, 0, 0, d);
    this.u8(0xc1);
    this.modrm(3, 4, d);
    this.u8(imm);
  }

  mov_r64_r64(dst, src) {
    const d = gpr(dst), s = gpr(src);
    this.rex(1, s, 0, d);
    this.u8(0x89);
    this.modrm(3, s, d);
  }

  mov_r32_r32(dst, src) {
    const d = gpr(dst), s = gpr(src);
    this.rex(0, s, 0, d);
    this.u8(0x89);
    this.modrm(3, s, d);
  }

  mov_r32_imm32(dst, imm) {
    const d = gpr(dst);
    this.rex(0, 0, 0, d);
    this.u8(0xb8 + (d & 7));
    this.i32(imm);
  }

  mov_r64_imm32(dst, imm) {
    const d = gpr(dst);
    this.rex(1, 0, 0, d);
    this.u8(0xc7);
    this.modrm(3, 0, d);
    this.i32(imm);
  }

  mov_r32_mem(dst, base, index = null, scale = 1, disp = 0) {
    const d = gpr(dst), b = gpr(base), x = index ? gpr(index) : 0;
    this.rex(0, d, x, b);
    this.u8(0x8b);
    this.memModrm(d, base, index, scale, disp);
  }

  mov_mem_r32(base, index, scale, disp, src) {
    const s = gpr(src), b = gpr(base), x = index ? gpr(index) : 0;
    this.rex(0, s, x, b);
    this.u8(0x89);
    this.memModrm(s, base, index, scale, disp);
  }

  movzx_r32_mem8(dst, base, index = null, scale = 1, disp = 0) {
    const d = gpr(dst), b = gpr(base), x = index ? gpr(index) : 0;
    this.rex(0, d, x, b);
    this.u8(0x0f, 0xb6);
    this.memModrm(d, base, index, scale, disp);
  }

  movsxd_r64_r32(dst, src) {
    const d = gpr(dst), s = gpr(src);
    this.rex(1, d, 0, s);
    this.u8(0x63);
    this.modrm(3, d, s);
  }

  movsxd_r64_mem32(dst, base, index = null, scale = 1, disp = 0) {
    const d = gpr(dst), b = gpr(base), x = index ? gpr(index) : 0;
    this.rex(1, d, x, b);
    this.u8(0x63);
    this.memModrm(d, base, index, scale, disp);
  }

  lea_r64_mem(dst, base, index = null, scale = 1, disp = 0) {
    const d = gpr(dst), b = gpr(base), x = index ? gpr(index) : 0;
    this.rex(1, d, x, b);
    this.u8(0x8d);
    this.memModrm(d, base, index, scale, disp);
  }

  xor_r32_r32(dst, src) {
    const d = gpr(dst), s = gpr(src);
    this.rex(0, s, 0, d);
    this.u8(0x31);
    this.modrm(3, s, d);
  }

  xor_r64_r64(dst, src) {
    const d = gpr(dst), s = gpr(src);
    this.rex(1, s, 0, d);
    this.u8(0x31);
    this.modrm(3, s, d);
  }

  add_r32_r32(dst, src) {
    const d = gpr(dst), s = gpr(src);
    this.rex(0, s, 0, d);
    this.u8(0x01);
    this.modrm(3, s, d);
  }

  add_r64_r64(dst, src) {
    const d = gpr(dst), s = gpr(src);
    this.rex(1, s, 0, d);
    this.u8(0x01);
    this.modrm(3, s, d);
  }

  add_r64_imm(dst, imm) {
    const d = gpr(dst);
    this.rex(1, 0, 0, d);
    if (isInt8(imm)) { this.u8(0x83); this.modrm(3, 0, d); this.u8(imm); }
    else { this.u8(0x81); this.modrm(3, 0, d); this.i32(imm); }
  }

  sub_r64_r64(dst, src) {
    const d = gpr(dst), s = gpr(src);
    this.rex(1, s, 0, d);
    this.u8(0x29);
    this.modrm(3, s, d);
  }

  sub_r64_imm(dst, imm) {
    const d = gpr(dst);
    this.rex(1, 0, 0, d);
    if (isInt8(imm)) { this.u8(0x83); this.modrm(3, 5, d); this.u8(imm); }
    else { this.u8(0x81); this.modrm(3, 5, d); this.i32(imm); }
  }

  imul_r32_r32(dst, src) {
    const d = gpr(dst), s = gpr(src);
    this.rex(0, d, 0, s);
    this.u8(0x0f, 0xaf);
    this.modrm(3, d, s);
  }

  imul_r64_r64(dst, src) {
    const d = gpr(dst), s = gpr(src);
    this.rex(1, d, 0, s);
    this.u8(0x0f, 0xaf);
    this.modrm(3, d, s);
  }

  and_r64_imm(dst, imm) {
    const d = gpr(dst);
    this.rex(1, 0, 0, d);
    if (isInt8(imm)) { this.u8(0x83); this.modrm(3, 4, d); this.u8(imm); }
    else { this.u8(0x81); this.modrm(3, 4, d); this.i32(imm); }
  }

  inc_r64(dst) {
    const d = gpr(dst);
    this.rex(1, 0, 0, d);
    this.u8(0xff);
    this.modrm(3, 0, d);
  }

  dec_r64(dst) {
    const d = gpr(dst);
    this.rex(1, 0, 0, d);
    this.u8(0xff);
    this.modrm(3, 1, d);
  }

  sar_r64_imm(dst, imm) {
    const d = gpr(dst);
    this.rex(1, 0, 0, d);
    this.u8(0xc1);
    this.modrm(3, 7, d);
    this.u8(imm);
  }

  cmp_r64_r64(a, b) {
    const ra = gpr(a), rb = gpr(b);
    this.rex(1, rb, 0, ra);
    this.u8(0x39);
    this.modrm(3, rb, ra);
  }

  cmp_r64_imm(a, imm) {
    const ra = gpr(a);
    this.rex(1, 0, 0, ra);
    if (isInt8(imm)) { this.u8(0x83); this.modrm(3, 7, ra); this.u8(imm); }
    else { this.u8(0x81); this.modrm(3, 7, ra); this.i32(imm); }
  }

  cmp_r32_imm(a, imm) {
    const ra = gpr(a);
    this.rex(0, 0, 0, ra);
    if (isInt8(imm)) { this.u8(0x83); this.modrm(3, 7, ra); this.u8(imm); }
    else { this.u8(0x81); this.modrm(3, 7, ra); this.i32(imm); }
  }

  cmova_r64_r64(dst, src) {
    const d = gpr(dst), s = gpr(src);
    this.rex(1, d, 0, s);
    this.u8(0x0f, 0x47);
    this.modrm(3, d, s);
  }

  test_r64_r64(a, b) {
    const ra = gpr(a), rb = gpr(b);
    this.rex(1, rb, 0, ra);
    this.u8(0x85);
    this.modrm(3, rb, ra);
  }

  test_r32_r32(a, b) {
    const ra = gpr(a), rb = gpr(b);
    this.rex(0, rb, 0, ra);
    this.u8(0x85);
    this.modrm(3, rb, ra);
  }

  test_r32_imm32(a, imm) {
    const ra = gpr(a);
    this.rex(0, 0, 0, ra);
    if (ra === 0) {
      this.u8(0xa9);
    } else {
      this.u8(0xf7);
      this.modrm(3, 0, ra);
    }
    this.i32(imm);
  }

  bsf_r32_r32(dst, src) {
    const d = gpr(dst), s = gpr(src);
    this.rex(0, d, 0, s);
    this.u8(0x0f, 0xbc);
    this.modrm(3, d, s);
  }

  jmp(label) {
    this.u8(0xe9);
    this.rel32(label);
  }

  jcc(cc, label) {
    const code = CC[cc];
    if (code === undefined) throw new Error(`Unknown condition code: ${cc}`);
    this.u8(0x0f, 0x80 + code);
    this.rel32(label);
  }

  // --- AVX2 / VEX instructions ---

  vzeroupper() {
    this.u8(0xc5, 0xf8, 0x77);
  }

  vmovd_xmm_r32(dst, src) {
    const d = xmm(dst), s = gpr(src);
    this.vex(1, 1, 0, 0, d, 0, 0, s);
    this.u8(0x6e);
    this.modrm(3, d, s);
  }

  vmovd_r32_xmm(dst, src) {
    const d = gpr(dst), s = xmm(src);
    this.vex(1, 1, 0, 0, s, 0, 0, d);
    this.u8(0x7e);
    this.modrm(3, s, d);
  }

  vmovq_r64_xmm(dst, src) {
    const d = gpr(dst), s = xmm(src);
    this.vex(1, 1, 0, 1, s, 0, 0, d);
    this.u8(0x7e);
    this.modrm(3, s, d);
  }

  vmovdqu_ymm_mem(dst, base, index = null, scale = 1, disp = 0) {
    const d = ymm(dst), b = gpr(base), x = index ? gpr(index) : 0;
    this.vex(1, 2, 1, 0, d, 0, x, b);
    this.u8(0x6f);
    this.memModrm(d, base, index, scale, disp);
  }

  vmovdqu_mem_ymm(base, index, scale, disp, src) {
    const s = ymm(src), b = gpr(base), x = index ? gpr(index) : 0;
    this.vex(1, 2, 1, 0, s, 0, x, b);
    this.u8(0x7f);
    this.memModrm(s, base, index, scale, disp);
  }

  vpxor_ymm(dst, src1, src2) {
    const d = ymm(dst), s1 = ymm(src1), s2 = ymm(src2);
    this.vex(1, 1, 1, 0, d, s1, 0, s2);
    this.u8(0xef);
    this.modrm(3, d, s2);
  }

  vpand_ymm(dst, src1, src2) {
    const d = ymm(dst), s1 = ymm(src1), s2 = ymm(src2);
    this.vex(1, 1, 1, 0, d, s1, 0, s2);
    this.u8(0xdb);
    this.modrm(3, d, s2);
  }

  vpor_ymm(dst, src1, src2) {
    const d = ymm(dst), s1 = ymm(src1), s2 = ymm(src2);
    this.vex(1, 1, 1, 0, d, s1, 0, s2);
    this.u8(0xeb);
    this.modrm(3, d, s2);
  }

  vpaddd_ymm(dst, src1, src2) {
    const d = ymm(dst), s1 = ymm(src1), s2 = ymm(src2);
    this.vex(1, 1, 1, 0, d, s1, 0, s2);
    this.u8(0xfe);
    this.modrm(3, d, s2);
  }

  vpaddq_ymm(dst, src1, src2) {
    const d = ymm(dst), s1 = ymm(src1), s2 = ymm(src2);
    this.vex(1, 1, 1, 0, d, s1, 0, s2);
    this.u8(0xd4);
    this.modrm(3, d, s2);
  }

  vpaddq_xmm(dst, src1, src2) {
    const d = xmm(dst), s1 = xmm(src1), s2 = xmm(src2);
    this.vex(1, 1, 0, 0, d, s1, 0, s2);
    this.u8(0xd4);
    this.modrm(3, d, s2);
  }

  vpcmpeqb_ymm(dst, src1, src2) {
    const d = ymm(dst), s1 = ymm(src1), s2 = ymm(src2);
    this.vex(1, 1, 1, 0, d, s1, 0, s2);
    this.u8(0x74);
    this.modrm(3, d, s2);
  }

  vpcmpgtb_ymm(dst, src1, src2) {
    const d = ymm(dst), s1 = ymm(src1), s2 = ymm(src2);
    this.vex(1, 1, 1, 0, d, s1, 0, s2);
    this.u8(0x64);
    this.modrm(3, d, s2);
  }

  vpmovmskb_r32_ymm(dst, src) {
    const d = gpr(dst), s = ymm(src);
    this.vex(1, 1, 1, 0, d, 0, 0, s);
    this.u8(0xd7);
    this.modrm(3, d, s);
  }

  vpbroadcastb_ymm_xmm(dst, src) {
    const d = ymm(dst), s = xmm(src);
    this.vex(2, 1, 1, 0, d, 0, 0, s);
    this.u8(0x78);
    this.modrm(3, d, s);
  }

  vpabsd_ymm(dst, src) {
    const d = ymm(dst), s = ymm(src);
    this.vex(2, 1, 1, 0, d, 0, 0, s);
    this.u8(0x1e);
    this.modrm(3, d, s);
  }

  vpmaxud_ymm(dst, src1, src2) {
    const d = ymm(dst), s1 = ymm(src1), s2 = ymm(src2);
    this.vex(2, 1, 1, 0, d, s1, 0, s2);
    this.u8(0x3f);
    this.modrm(3, d, s2);
  }

  vpmaxud_xmm(dst, src1, src2) {
    const d = xmm(dst), s1 = xmm(src1), s2 = xmm(src2);
    this.vex(2, 1, 0, 0, d, s1, 0, s2);
    this.u8(0x3f);
    this.modrm(3, d, s2);
  }

  vpmovsxdq_ymm_xmm(dst, src) {
    const d = ymm(dst), s = xmm(src);
    this.vex(2, 1, 1, 0, d, 0, 0, s);
    this.u8(0x25);
    this.modrm(3, d, s);
  }

  vpmovzxdq_ymm_xmm(dst, src) {
    const d = ymm(dst), s = xmm(src);
    this.vex(2, 1, 1, 0, d, 0, 0, s);
    this.u8(0x35);
    this.modrm(3, d, s);
  }

  vpmuldq_ymm(dst, src1, src2) {
    const d = ymm(dst), s1 = ymm(src1), s2 = ymm(src2);
    this.vex(2, 1, 1, 0, d, s1, 0, s2);
    this.u8(0x28);
    this.modrm(3, d, s2);
  }

  vextracti128_xmm_ymm(dst, src, imm8) {
    // VEX.256.66.0F3A.W0 39 /r ib (ModRM.reg = ymm src, ModRM.rm = xmm dst)
    const d = xmm(dst), s = ymm(src);
    this.vex(3, 1, 1, 0, s, 0, 0, d);
    this.u8(0x39);
    this.modrm(3, s, d);
    this.u8(imm8);
  }

  vpsrlq_ymm_imm(dst, src, imm8) {
    // VEX.NDD.256.66.0F.WIG 73 /2 ib
    const d = ymm(dst), s = ymm(src);
    this.vex(1, 1, 1, 0, 2, d, 0, s);
    this.u8(0x73);
    this.modrm(3, 2, s);
    this.u8(imm8);
  }

  vpsrldq_xmm_imm(dst, src, imm8) {
    // VEX.NDD.128.66.0F.WIG 73 /3 ib
    const d = xmm(dst), s = xmm(src);
    this.vex(1, 1, 0, 0, 3, d, 0, s);
    this.u8(0x73);
    this.modrm(3, 3, s);
    this.u8(imm8);
  }

  finalize() {
    const buf = Buffer.from(this.bytes);
    for (const { at, label } of this.fixups) {
      if (!this.labels.has(label)) {
        throw new Error(`Unresolved label: ${String(label)}`);
      }
      const target = this.labels.get(label);
      const disp = target - (at + 4);
      if (!isInt32(disp)) throw new Error(`Branch displacement out of range for ${String(label)}`);
      buf.writeInt32LE(disp, at);
    }
    return buf;
  }
}

module.exports = { AsmX64Avx2, GPR, XMM, YMM, CC };
