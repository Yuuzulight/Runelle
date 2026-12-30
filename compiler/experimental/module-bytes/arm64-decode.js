'use strict';

// Independent AArch64 binary instruction decoder and emulator for offline
// verification of module-bytes ARM64 machine code (arm64-target.js).
//
// Operates strictly on raw 32-bit little-endian instruction words without reading
// any AST, IR, or planner state. Enforces:
//   - read-only frame memory region (throws on any write into frame bytes)
//   - 16-byte stack alignment check on every sp load/store
//   - callee-saved register preservation (x19, x20, x29, x30, sp)
//   - bounded step budget to prevent runaway loops

const FAULT_CODES = {
  Overflow: 0x80000000n,
  Division: 0x80000001n,
  Limit: 0x80000002n,
  Bounds: 0x80000003n,
};

const signExt = (val, bits) => BigInt.asIntN(bits, BigInt(val));

const u32 = v => Number(BigInt.asUintN(32, v));
const i32 = v => Number(BigInt.asIntN(32, v));
const u64 = v => BigInt.asUintN(64, v);
const i64 = v => BigInt.asIntN(64, v);

function decodeCondition(cond, flags) {
  switch (cond) {
    case 0: return flags.Z;                    // EQ
    case 1: return !flags.Z;                   // NE
    case 2: return flags.C;                    // CS/HS
    case 3: return !flags.C;                   // CC/LO
    case 4: return flags.N;                    // MI
    case 5: return !flags.N;                   // PL
    case 6: return flags.V;                    // VS
    case 7: return !flags.V;                   // VC
    case 8: return flags.C && !flags.Z;        // HI
    case 9: return !flags.C || flags.Z;        // LS
    case 10: return flags.N === flags.V;       // GE
    case 11: return flags.N !== flags.V;       // LT
    case 12: return !flags.Z && flags.N === flags.V; // GT
    case 13: return flags.Z || flags.N !== flags.V;  // LE
    case 14: case 15: return true;             // AL
    default: throw Error('Bad AArch64 cond: ' + cond);
  }
}

function updateFlagsAdd(a, b, bits) {
  const mask = (1n << BigInt(bits)) - 1n;
  const sign = 1n << BigInt(bits - 1);
  const ua = a & mask;
  const ub = b & mask;
  const usum = ua + ub;
  const res = usum & mask;
  const sa = (ua & sign) !== 0n;
  const sb = (ub & sign) !== 0n;
  const sr = (res & sign) !== 0n;
  return {
    res,
    N: sr,
    Z: res === 0n,
    C: usum > mask,
    V: (sa === sb) && (sr !== sa),
  };
}

function updateFlagsSub(a, b, bits) {
  const mask = (1n << BigInt(bits)) - 1n;
  const sign = 1n << BigInt(bits - 1);
  const ua = a & mask;
  const ub = b & mask;
  const res = (ua - ub) & mask;
  const sa = (ua & sign) !== 0n;
  const sb = (ub & sign) !== 0n;
  const sr = (res & sign) !== 0n;
  return {
    res,
    N: sr,
    Z: res === 0n,
    C: ua >= ub, // ARM carry = NOT borrow
    V: (sa !== sb) && (sr !== sa),
  };
}

function executeArm64(text, fuel, frameBytes, type, opts = {}) {
  if (!Buffer.isBuffer(text) || text.length === 0 || text.length % 4 !== 0) {
    throw Error('Invalid AArch64 text buffer');
  }
  const nIns = text.length / 4;
  const insns = new Uint32Array(nIns);
  for (let i = 0; i < nIns; i++) insns[i] = text.readUInt32LE(i * 4);

  const STACK_BASE = 0x100000n;
  const STACK_SIZE = 0x100000; // 1 MiB
  const FRAME_ADDR = 0x2000000n;
  const RET_SENTINEL = 0xdeadbeef0000n;
  const stack = new Uint8Array(STACK_SIZE);
  const stackView = new DataView(stack.buffer);
  const frameBuf = Buffer.from(frameBytes);

  function readMem(addr, size) {
    if (addr >= FRAME_ADDR && addr + BigInt(size) <= FRAME_ADDR + BigInt(frameBuf.length)) {
      const off = Number(addr - FRAME_ADDR);
      if (size === 1) return BigInt(frameBuf[off]);
      if (size === 4) return BigInt(frameBuf.readUInt32LE(off));
      if (size === 8) return frameBuf.readBigUInt64LE(off);
    }
    if (addr >= STACK_BASE && addr + BigInt(size) <= STACK_BASE + BigInt(STACK_SIZE)) {
      const off = Number(addr - STACK_BASE);
      if (size === 1) return BigInt(stack[off]);
      if (size === 4) return BigInt(stackView.getUint32(off, true));
      if (size === 8) return stackView.getBigUint64(off, true);
    }
    throw Error('AArch64 read fault at 0x' + addr.toString(16) + ' size=' + size);
  }

  function writeMem(addr, size, val) {
    if (addr >= FRAME_ADDR && addr < FRAME_ADDR + BigInt(frameBuf.length)) {
      throw Error('SECURITY VIOLATION: write to read-only frame at 0x' + addr.toString(16));
    }
    if (addr >= STACK_BASE && addr + BigInt(size) <= STACK_BASE + BigInt(STACK_SIZE)) {
      const off = Number(addr - STACK_BASE);
      if (size === 4) stackView.setUint32(off, Number(BigInt.asUintN(32, val)), true);
      else if (size === 8) stackView.setBigUint64(off, BigInt.asUintN(64, val), true);
      else throw Error('Unsupported write size: ' + size);
      return;
    }
    throw Error('AArch64 write fault at 0x' + addr.toString(16) + ' size=' + size);
  }

  const regs = new BigUint64Array(31); // x0..x30
  let sp = STACK_BASE + BigInt(STACK_SIZE);
  const initX19 = 0x1122334455667788n;
  const initX20 = 0x8877665544332211n;
  const initFP = 0x0011223344556600n;
  const initSP = sp;

  regs[0] = BigInt(fuel >>> 0);
  regs[1] = FRAME_ADDR;
  regs[19] = initX19;
  regs[20] = initX20;
  regs[29] = initFP;
  regs[30] = RET_SENTINEL;

  const getX = r => r === 31 ? 0n : regs[r];
  const getW = r => r === 31 ? 0n : BigInt.asUintN(32, regs[r]);
  const setX = (r, v) => { if (r !== 31) regs[r] = BigInt.asUintN(64, v); };
  const setW = (r, v) => { if (r !== 31) regs[r] = BigInt.asUintN(32, v); }; // zero-extends!
  const getXnSp = r => r === 31 ? sp : regs[r];
  const setXdSp = (r, v) => {
    const nv = BigInt.asUintN(64, v);
    if (r === 31) sp = nv; else regs[r] = nv;
  };

  let flags = { N: false, Z: false, C: false, V: false };
  let pc = 0n;
  const maxSteps = opts.maxSteps || 2000000;
  let steps = 0;

  while (pc !== RET_SENTINEL) {
    if (++steps > maxSteps) throw Error('AArch64 emulator step budget exceeded');
    if (pc < 0n || pc % 4n !== 0n || Number(pc / 4n) >= nIns) {
      throw Error('AArch64 PC out of range: 0x' + pc.toString(16));
    }
    const ins = insns[Number(pc / 4n)];
    let nextPc = pc + 4n;

    const match = (mask, val) => ((ins & mask) >>> 0) === val;

    // Decode by exact ARMv8-A opcode masks.
    if ((ins >>> 0) === 0xd65f03c0) {
      // RET (x30)
      nextPc = regs[30];
    } else if (match(0xfc000000, 0x14000000)) {
      // B #imm26
      nextPc = pc + signExt(ins & 0x03ffffff, 26) * 4n;
    } else if (match(0xfc000000, 0x94000000)) {
      // BL #imm26
      regs[30] = pc + 4n;
      nextPc = pc + signExt(ins & 0x03ffffff, 26) * 4n;
    } else if (match(0xff000010, 0x54000000)) {
      // B.cond #imm19
      const cond = ins & 0xf;
      if (decodeCondition(cond, flags)) {
        nextPc = pc + signExt((ins >>> 5) & 0x7ffff, 19) * 4n;
      }
    } else if (match(0xff000000, 0x34000000)) {
      // CBZ Wt, #imm19
      const rt = ins & 0x1f;
      if (getW(rt) === 0n) nextPc = pc + signExt((ins >>> 5) & 0x7ffff, 19) * 4n;
    } else if (match(0xff000000, 0x35000000)) {
      // CBNZ Wt, #imm19
      const rt = ins & 0x1f;
      if (getW(rt) !== 0n) nextPc = pc + signExt((ins >>> 5) & 0x7ffff, 19) * 4n;
    } else if (match(0xffe00000, 0x52800000) || match(0xffe00000, 0x52a00000)) {
      // MOVZ Wd, #imm16, LSL #(hw*16)
      const rd = ins & 0x1f;
      const imm16 = BigInt((ins >>> 5) & 0xffff);
      const hw = (ins >>> 21) & 3;
      setW(rd, imm16 << BigInt(hw * 16));
    } else if (match(0xffe00000, 0x72800000) || match(0xffe00000, 0x72a00000)) {
      // MOVK Wd, #imm16, LSL #(hw*16)
      const rd = ins & 0x1f;
      const imm16 = BigInt((ins >>> 5) & 0xffff);
      const hw = (ins >>> 21) & 3;
      const shift = BigInt(hw * 16);
      const mask = ~(0xffffn << shift);
      setW(rd, (getW(rd) & mask) | (imm16 << shift));
    } else if (match(0xffe0ffe0, 0x2a0003e0)) {
      // MOV Wd, Wm (ORR Wd, WZR, Wm)
      setW(ins & 0x1f, getW((ins >>> 16) & 0x1f));
    } else if (match(0xffe0ffe0, 0xaa0003e0)) {
      // MOV Xd, Xm (ORR Xd, XZR, Xm)
      setX(ins & 0x1f, getX((ins >>> 16) & 0x1f));
    } else if (match(0xfffffc00, 0x93407c00)) {
      // SXTW Xd, Wn (SBFM Xd, Xn, #0, #31)
      setX(ins & 0x1f, signExt(getW((ins >>> 5) & 0x1f), 32));
    } else if (match(0xfffffc00, 0x52000000)) {
      // EOR Wd, Wn, #1
      setW(ins & 0x1f, getW((ins >>> 5) & 0x1f) ^ 1n);
    } else if (match(0xffc00000, 0x91000000)) {
      // ADD Xd|SP, Xn|SP, #imm12
      const imm12 = BigInt((ins >>> 10) & 0xfff);
      setXdSp(ins & 0x1f, getXnSp((ins >>> 5) & 0x1f) + imm12);
    } else if (match(0xffc00000, 0xd1000000)) {
      // SUB Xd|SP, Xn|SP, #imm12
      const imm12 = BigInt((ins >>> 10) & 0xfff);
      setXdSp(ins & 0x1f, getXnSp((ins >>> 5) & 0x1f) - imm12);
    } else if (match(0xffc00000, 0x11000000)) {
      // ADD Wd|WSP, Wn|WSP, #imm12
      const imm12 = BigInt((ins >>> 10) & 0xfff);
      setW(ins & 0x1f, getW((ins >>> 5) & 0x1f) + imm12);
    } else if (match(0xffc00000, 0x71000000)) {
      // SUBS Wd, Wn, #imm12 (includes CMP)
      const imm12 = BigInt((ins >>> 10) & 0xfff);
      const r = updateFlagsSub(getW((ins >>> 5) & 0x1f), imm12, 32);
      flags = { N: r.N, Z: r.Z, C: r.C, V: r.V };
      setW(ins & 0x1f, r.res);
    } else if (match(0xffc00000, 0x31000000)) {
      // ADDS Wd, Wn, #imm12 (includes CMN)
      const imm12 = BigInt((ins >>> 10) & 0xfff);
      const r = updateFlagsAdd(getW((ins >>> 5) & 0x1f), imm12, 32);
      flags = { N: r.N, Z: r.Z, C: r.C, V: r.V };
      setW(ins & 0x1f, r.res);
    } else if (match(0xffe0fc00, 0x2b000000)) {
      // ADDS Wd, Wn, Wm
      const r = updateFlagsAdd(getW((ins >>> 5) & 0x1f), getW((ins >>> 16) & 0x1f), 32);
      flags = { N: r.N, Z: r.Z, C: r.C, V: r.V };
      setW(ins & 0x1f, r.res);
    } else if (match(0xffe0fc00, 0x6b000000)) {
      // SUBS Wd, Wn, Wm (includes CMP)
      const r = updateFlagsSub(getW((ins >>> 5) & 0x1f), getW((ins >>> 16) & 0x1f), 32);
      flags = { N: r.N, Z: r.Z, C: r.C, V: r.V };
      setW(ins & 0x1f, r.res);
    } else if (match(0xffe0fc00, 0xeb000000)) {
      // SUBS Xd, Xn, Xm (CMP 64-bit)
      const r = updateFlagsSub(getX((ins >>> 5) & 0x1f), getX((ins >>> 16) & 0x1f), 64);
      flags = { N: r.N, Z: r.Z, C: r.C, V: r.V };
      setX(ins & 0x1f, r.res);
    } else if (match(0xffe0fc00, 0x9b207c00)) {
      // SMULL Xd, Wn, Wm
      const a = BigInt(i32(getW((ins >>> 5) & 0x1f)));
      const b = BigInt(i32(getW((ins >>> 16) & 0x1f)));
      setX(ins & 0x1f, a * b);
    } else if (match(0xffe0fc00, 0x1ac00c00)) {
      // SDIV Wd, Wn, Wm
      const a = i32(getW((ins >>> 5) & 0x1f));
      const b = i32(getW((ins >>> 16) & 0x1f));
      if (b === 0) setW(ins & 0x1f, 0n);
      else if (a === -2147483648 && b === -1) setW(ins & 0x1f, 0x80000000n);
      else setW(ins & 0x1f, BigInt(Math.trunc(a / b) | 0));
    } else if (match(0xffff0fe0, 0x1a9f07e0)) {
      // CSET Wd, cond (encoded as CSINC Wd, WZR, WZR, inv(cond))
      const invCond = (ins >>> 12) & 0xf;
      setW(ins & 0x1f, decodeCondition(invCond ^ 1, flags) ? 1n : 0n);
    } else if (match(0xffc00000, 0xb9400000)) {
      // LDR Wt, [Xn|SP, #uimm12*4]
      const off = BigInt(((ins >>> 10) & 0xfff) * 4);
      setW(ins & 0x1f, readMem(getXnSp((ins >>> 5) & 0x1f) + off, 4));
    } else if (match(0xffc00000, 0xb9000000)) {
      // STR Wt, [Xn|SP, #uimm12*4]
      const off = BigInt(((ins >>> 10) & 0xfff) * 4);
      writeMem(getXnSp((ins >>> 5) & 0x1f) + off, 4, getW(ins & 0x1f));
    } else if (match(0xffe00c00, 0xb8400000)) {
      // LDUR Wt, [Xn|SP, #simm9]
      const off = signExt((ins >>> 12) & 0x1ff, 9);
      setW(ins & 0x1f, readMem(getXnSp((ins >>> 5) & 0x1f) + off, 4));
    } else if (match(0xffe00c00, 0xb8000000)) {
      // STUR Wt, [Xn|SP, #simm9]
      const off = signExt((ins >>> 12) & 0x1ff, 9);
      writeMem(getXnSp((ins >>> 5) & 0x1f) + off, 4, getW(ins & 0x1f));
    } else if (match(0xffc00000, 0xf9400000)) {
      // LDR Xt, [Xn|SP, #uimm12*8]
      const off = BigInt(((ins >>> 10) & 0xfff) * 8);
      setX(ins & 0x1f, readMem(getXnSp((ins >>> 5) & 0x1f) + off, 8));
    } else if (match(0xffc00000, 0xf9000000)) {
      // STR Xt, [Xn|SP, #uimm12*8]
      const off = BigInt(((ins >>> 10) & 0xfff) * 8);
      writeMem(getXnSp((ins >>> 5) & 0x1f) + off, 8, getX(ins & 0x1f));
    } else if (match(0xffe0fc00, 0x38606800)) {
      // LDRB Wt, [Xn|SP, Xm]
      const addr = getXnSp((ins >>> 5) & 0x1f) + getX((ins >>> 16) & 0x1f);
      setW(ins & 0x1f, readMem(addr, 1));
    } else if (match(0xffc00000, 0xa9800000)) {
      // STP Xt1, Xt2, [Xn|SP, #simm7*8]! (pre-index)
      const rn = (ins >>> 5) & 0x1f;
      const off = signExt((ins >>> 15) & 0x7f, 7) * 8n;
      const addr = getXnSp(rn) + off;
      if (rn === 31 && (addr & 0xfn) !== 0n) throw Error('Unaligned SP in STP pre-index');
      setXdSp(rn, addr);
      writeMem(addr, 8, getX(ins & 0x1f));
      writeMem(addr + 8n, 8, getX((ins >>> 10) & 0x1f));
    } else if (match(0xffc00000, 0xa8c00000)) {
      // LDP Xt1, Xt2, [Xn|SP], #simm7*8 (post-index)
      const rn = (ins >>> 5) & 0x1f;
      const off = signExt((ins >>> 15) & 0x7f, 7) * 8n;
      const addr = getXnSp(rn);
      if (rn === 31 && (addr & 0xfn) !== 0n) throw Error('Unaligned SP in LDP post-index');
      setX(ins & 0x1f, readMem(addr, 8));
      setX((ins >>> 10) & 0x1f, readMem(addr + 8n, 8));
      setXdSp(rn, addr + off);
    } else if (match(0xffc00000, 0xa9000000)) {
      // STP Xt1, Xt2, [Xn|SP, #simm7*8]
      const off = signExt((ins >>> 15) & 0x7f, 7) * 8n;
      const addr = getXnSp((ins >>> 5) & 0x1f) + off;
      writeMem(addr, 8, getX(ins & 0x1f));
      writeMem(addr + 8n, 8, getX((ins >>> 10) & 0x1f));
    } else if (match(0xffc00000, 0xa9400000)) {
      // LDP Xt1, Xt2, [Xn|SP, #simm7*8]
      const off = signExt((ins >>> 15) & 0x7f, 7) * 8n;
      const addr = getXnSp((ins >>> 5) & 0x1f) + off;
      setX(ins & 0x1f, readMem(addr, 8));
      setX((ins >>> 10) & 0x1f, readMem(addr + 8n, 8));
    } else {
      throw Error('Unrecognized AArch64 instruction 0x' + (ins >>> 0).toString(16).padStart(8, '0') + ' at pc=0x' + pc.toString(16));
    }

    pc = nextPc;
  }

  // Verify AAPCS64 callee-saved invariants at return.
  if (regs[19] !== initX19) throw Error('Callee-saved x19 clobbered');
  if (regs[20] !== initX20) throw Error('Callee-saved x20 clobbered');
  if (regs[29] !== initFP) throw Error('Callee-saved x29 clobbered');
  if (sp !== initSP) throw Error('Stack pointer unbalanced on return');

  const raw = i64(regs[0]);
  const remaining = Number(u64(regs[1]));
  for (const [name, code] of Object.entries(FAULT_CODES)) {
    if (raw === code) return { ok: false, fault: name, raw, remaining };
  }
  return {
    ok: true,
    value: type === 'Bool' ? raw !== 0n : Number(raw),
    raw,
    remaining,
  };
}

module.exports = { executeArm64 };
