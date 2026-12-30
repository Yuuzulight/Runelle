'use strict';

// Direct AArch64 (AAPCS64) emitter for module-bytes.
// Produces BOTH:
//   - Mach-O 64-bit arm64 relocatable object (.o), symbol `_runelle_bytes`
//   - ELF64 AArch64 relocatable object (.o), symbol `runelle_bytes`
//
// Public AAPCS64 C prototype (16-byte struct returned in x0:x1):
//   typedef struct { int64_t result; uint64_t remaining; } observation;
//   observation runelle_bytes(uint32_t fuel, const uint8_t *frame);
//
// Entry registers:
//   w0 = initial fuel budget (0..10000)
//   x1 = immutable read-only pointer to owned 264-byte Version-1 snapshot frame
// Return registers:
//   x0 = signed i64 result (sign-extended i32) or fault code 0x80000000..0x80000003
//   x1 = remaining fuel (0..10000)
//
// Internal register contract:
//   x19 (callee-saved) = remaining fuel (w19)
//   x20 (callee-saved) = immutable read-only frame pointer (never modified, never written to)
//   w2                 = internal fault flag (0 = ok, 1 = fault)
//   x29/x30            = FP/LR; sp always 16-byte aligned.
//
// Note: Apple Silicon and Linux ARM64 hardware execution cannot run on Linux x64;
// emitted machine code is verified offline via the independent AArch64 decoder
// and emulator (arm64-decode.js) plus structural Mach-O/ELF64 validators.
const { MAX_FUEL, MAX_REPEAT } = require('../../../ir/schema');
const { EXTENDED_LIMITS, resolveLimits, lowerModuleBytes } = require('./plan');
const { SYMBOL_NAME, MAX_TEXT, MAX_TEXT_EXTENDED, frameSizeFor } = require('./linux-x64');

const EM_AARCH64 = 183;
const MH_MAGIC_64 = 0xfeedfacf;
const CPU_TYPE_ARM64 = 0x0100000c;
const CPU_SUBTYPE_ARM64_ALL = 0;
const MH_OBJECT = 1;
const LC_SEGMENT_64 = 0x19;
const LC_SYMTAB = 0x02;
const S_ATTR_PURE_INSTRUCTIONS = 0x80000000;
const S_ATTR_SOME_INSTRUCTIONS = 0x00000400;
const MACHO_SYMBOL_NAME = '_' + SYMBOL_NAME;

const COND = {
  EQ: 0,
  NE: 1,
  HS: 2,
  LO: 3,
  VS: 6,
  HI: 8,
  GE: 10,
  LT: 11,
};

function encodeArm64(frames, options) {
  const limits = resolveLimits(options);
  const maxText = limits === EXTENDED_LIMITS ? MAX_TEXT_EXTENDED : MAX_TEXT;
  const words = [];
  const fixups = [];
  const labels = new Map();

  const emit = w => words.push(w >>> 0);
  const mark = name => labels.set(name, words.length);
  const here = () => words.length;

  const XZR = 31, SP = 31, FP = 29, LR = 30;

  // Immediate helpers
  const movz32 = (rd, imm16, hw = 0) => emit(0x52800000 | (hw << 21) | ((imm16 & 0xffff) << 5) | rd);
  const movk32 = (rd, imm16, hw = 0) => emit(0x72800000 | (hw << 21) | ((imm16 & 0xffff) << 5) | rd);
  function movImm32(rd, val) {
    const u = val >>> 0;
    movz32(rd, u & 0xffff, 0);
    if ((u >>> 16) !== 0) movk32(rd, (u >>> 16) & 0xffff, 1);
  }

  // Register moves
  const movReg32 = (rd, rn) => emit(0x2a0003e0 | (rn << 16) | rd);
  const movReg64 = (rd, rn) => emit(0xaa0003e0 | (rn << 16) | rd);
  const movToSp = rn => emit(0x91000000 | (rn << 5) | SP);   // ADD SP, Xn, #0
  const movFromSp = rd => emit(0x910003e0 | rd);             // ADD Xd, SP, #0
  const sxtw = (xd, wn) => emit(0x93407c00 | (wn << 5) | xd); // SBFM Xd, Xn, #0, #31

  // Arithmetic / logical
  const addImm64 = (xd, xn, imm12) => emit(0x91000000 | ((imm12 & 0xfff) << 10) | (xn << 5) | xd);
  const subImm64 = (xd, xn, imm12) => emit(0xd1000000 | ((imm12 & 0xfff) << 10) | (xn << 5) | xd);
  const addImm32 = (wd, wn, imm12) => emit(0x11000000 | ((imm12 & 0xfff) << 10) | (wn << 5) | wd);
  const subsImm32 = (wd, wn, imm12) => emit(0x71000000 | ((imm12 & 0xfff) << 10) | (wn << 5) | wd);
  const cmpImm32 = (wn, imm12) => subsImm32(XZR, wn, imm12);
  const cmnImm32 = (wn, imm12) => emit(0x31000000 | ((imm12 & 0xfff) << 10) | (wn << 5) | XZR);
  const addsReg32 = (wd, wn, wm) => emit(0x2b000000 | (wm << 16) | (wn << 5) | wd);
  const subsReg32 = (wd, wn, wm) => emit(0x6b000000 | (wm << 16) | (wn << 5) | wd);
  const cmpReg32 = (wn, wm) => subsReg32(XZR, wn, wm);
  const cmpReg64 = (xn, xm) => emit(0xeb000000 | (xm << 16) | (xn << 5) | XZR);
  const smull = (xd, wn, wm) => emit(0x9b207c00 | (wm << 16) | (wn << 5) | xd);
  const sdiv32 = (wd, wn, wm) => emit(0x1ac00c00 | (wm << 16) | (wn << 5) | wd);
  const eorImm1_32 = (wd, wn) => emit(0x52000000 | (wn << 5) | wd); // EOR Wd, Wn, #1
  const cset32 = (wd, cond) => emit(0x1a9f07e0 | ((cond ^ 1) << 12) | wd);

  // Memory
  const ldr32 = (wt, xn, off) => emit(0xb9400000 | ((off >>> 2) << 10) | (xn << 5) | wt);
  const str32 = (wt, xn, off) => emit(0xb9000000 | ((off >>> 2) << 10) | (xn << 5) | wt);
  const ldur32 = (wt, xn, simm9) => emit(0xb8400000 | ((simm9 & 0x1ff) << 12) | (xn << 5) | wt);
  const stur32 = (wt, xn, simm9) => emit(0xb8000000 | ((simm9 & 0x1ff) << 12) | (xn << 5) | wt);
  const ldr64 = (xt, xn, off) => emit(0xf9400000 | ((off >>> 3) << 10) | (xn << 5) | xt);
  const str64 = (xt, xn, off) => emit(0xf9000000 | ((off >>> 3) << 10) | (xn << 5) | xt);
  const ldrbReg = (wt, xn, xm) => emit(0x38606800 | (xm << 16) | (xn << 5) | wt);
  const stpPre = (xt1, xt2, xn, off) => emit(0xa9800000 | (((off >> 3) & 0x7f) << 15) | (xt2 << 10) | (xn << 5) | xt1);
  const ldpPost = (xt1, xt2, xn, off) => emit(0xa8c00000 | (((off >> 3) & 0x7f) << 15) | (xt2 << 10) | (xn << 5) | xt1);
  const stpOff = (xt1, xt2, xn, off) => emit(0xa9000000 | (((off >> 3) & 0x7f) << 15) | (xt2 << 10) | (xn << 5) | xt1);
  const ldpOff = (xt1, xt2, xn, off) => emit(0xa9400000 | (((off >> 3) & 0x7f) << 15) | (xt2 << 10) | (xn << 5) | xt1);

  // Branches
  const b = name => { fixups.push(['b26', here(), name]); emit(0x14000000); };
  const bl = name => { fixups.push(['b26', here(), name]); emit(0x94000000); };
  const bcond = (cond, name) => { fixups.push(['b19', here(), name]); emit(0x54000000 | cond); };
  const cbz32 = (wt, name) => { fixups.push(['b19', here(), name]); emit(0x34000000 | wt); };
  const cbnz32 = (wt, name) => { fixups.push(['b19', here(), name]); emit(0x35000000 | wt); };
  const ret = () => emit(0xd65f03c0);

  // Slot access at [x29 - 4*(slot+1)] for all slots 0..maxSlots-1.
  function loadSlot(reg, slot) {
    if (!Number.isInteger(slot) || slot < 0 || slot >= limits.maxSlots) {
      throw Error('Bad module bytes slot: ' + slot);
    }
    const disp = 4 * (slot + 1);
    if (disp <= 256) {
      ldur32(reg, FP, -disp);
    } else {
      subImm64(9, FP, disp);
      ldr32(reg, 9, 0);
    }
  }
  function storeSlot(reg, slot) {
    if (!Number.isInteger(slot) || slot < 0 || slot >= limits.maxSlots) {
      throw Error('Bad module bytes slot: ' + slot);
    }
    const disp = 4 * (slot + 1);
    if (disp <= 256) {
      stur32(reg, FP, -disp);
    } else {
      subImm64(9, FP, disp);
      str32(reg, 9, 0);
    }
  }

  function block({ steps, result, results }, storeOuts = null, numParams = 0) {
    for (const s of steps) {
      if (s.cost) {
        if (s.cost <= 4095) {
          subsImm32(19, 19, s.cost);
        } else {
          movImm32(1, s.cost);
          subsReg32(19, 19, 1);
        }
        bcond(COND.LO, 'limit');
      }
      if (s.op === 'charge') continue;
      if (s.op === 'const') {
        movImm32(0, s.value);
      } else if (s.op === 'input') {
        movz32(0, 0);
      } else if (s.op === 'length') {
        ldr32(0, 20, 4); // w0 = [x20+4]
      } else if (s.op === 'byte') {
        loadSlot(0, s.right);
        cmpImm32(0, 0);
        bcond(COND.LT, 'bounds');
        ldr32(1, 20, 4);
        cmpReg32(0, 1);
        bcond(COND.GE, 'bounds');
        addImm64(9, 20, 8);
        ldrbReg(0, 9, 0); // w0 = u8 [x20+8+x0] (x0 already zero-extended by loadSlot)
      } else if (s.op === 'param') {
        // Param k is at [x29 + 16 + 8*k] (range 16..136, multiple of 8).
        ldr32(0, FP, 16 + 8 * s.param);
      } else if (s.op === 'repeat' && s.outs) {
        const loop = Symbol(), exit = Symbol();
        const k = s.outs.length;
        const bufBytes = Math.ceil((k * 4) / 16) * 16;
        const argsBytes = Math.ceil((k + 2) / 2) * 16;
        const total = bufBytes + argsBytes;
        loadSlot(1, s.count);
        movImm32(2, MAX_REPEAT);
        cmpReg32(1, 2);
        bcond(COND.HI, 'badCount');
        subImm64(SP, SP, total);
        addImm64(9, SP, argsBytes);
        str64(9, SP, (k + 1) * 8); // sret
        for (let j = 0; j < k; j++) {
          loadSlot(0, s.seeds[j]);
          str64(0, SP, j * 8);
        }
        str64(XZR, SP, k * 8); // index = 0
        mark(loop);
        loadSlot(1, s.count);
        ldr32(2, SP, k * 8);
        cmpReg32(2, 1);
        bcond(COND.HS, exit);
        bl(s.callee);
        cbnz32(2, 'fault_done');
        for (let j = 0; j < k; j++) {
          ldr32(0, SP, argsBytes + j * 4);
          str64(0, SP, j * 8);
        }
        ldr32(2, SP, k * 8);
        addImm32(2, 2, 1);
        str64(2, SP, k * 8);
        b(loop);
        mark(exit);
        for (let j = 0; j < k; j++) {
          ldr32(0, SP, j * 8);
          storeSlot(0, s.outs[j]);
        }
        addImm64(SP, SP, total);
        continue;
      } else if (s.op === 'repeat') {
        const loop = Symbol(), exit = Symbol();
        loadSlot(1, s.count);
        movImm32(2, MAX_REPEAT);
        cmpReg32(1, 2);
        bcond(COND.HI, 'badCount');
        loadSlot(0, s.seed);
        subImm64(SP, SP, 16);
        str64(0, SP, 0);   // acc slot (arg 0)
        str64(XZR, SP, 8); // index slot = 0 (arg 1)
        mark(loop);
        loadSlot(1, s.count);
        ldr32(2, SP, 8);
        cmpReg32(2, 1);
        bcond(COND.HS, exit);
        bl(s.callee);
        cbnz32(2, 'fault_done');
        str64(0, SP, 0);
        ldr32(2, SP, 8);
        addImm32(2, 2, 1);
        str64(2, SP, 8);
        b(loop);
        mark(exit);
        ldr32(0, SP, 0);
        addImm64(SP, SP, 16);
      } else if (s.op === 'call' && s.outs) {
        const k = s.outs.length;
        const n = s.args.length;
        const bufBytes = Math.ceil((k * 4) / 16) * 16;
        const argsBytes = Math.ceil((n + 1) / 2) * 16;
        const total = bufBytes + argsBytes;
        subImm64(SP, SP, total);
        addImm64(9, SP, argsBytes);
        for (let i = 0; i < n; i++) {
          loadSlot(0, s.args[i]);
          str64(0, SP, i * 8);
        }
        str64(9, SP, n * 8); // sret at [x29 + 16 + 8*n]
        bl(s.callee);
        cbnz32(2, 'fault_done');
        for (let j = 0; j < k; j++) {
          ldr32(0, SP, argsBytes + j * 4);
          storeSlot(0, s.outs[j]);
        }
        addImm64(SP, SP, total);
        continue;
      } else if (s.op === 'call') {
        const n = s.args.length;
        if (n) {
          const alloc = Math.ceil(n / 2) * 16;
          subImm64(SP, SP, alloc);
          for (let i = 0; i < n; i++) {
            loadSlot(0, s.args[i]);
            str64(0, SP, i * 8);
          }
          bl(s.callee);
          cbnz32(2, 'fault_done');
          addImm64(SP, SP, alloc);
        } else {
          bl(s.callee);
          cbnz32(2, 'fault_done');
        }
      } else if (s.op === 'if' && s.outs) {
        const alt = Symbol(), end = Symbol();
        loadSlot(0, s.left);
        cbz32(0, alt);
        block(s.yes, s.outs);
        b(end);
        mark(alt);
        block(s.no, s.outs);
        mark(end);
        continue;
      } else {
        loadSlot(0, s.left);
        if (s.op === 'if') {
          const alt = Symbol(), end = Symbol();
          cbz32(0, alt);
          block(s.yes);
          b(end);
          mark(alt);
          block(s.no);
          mark(end);
        } else if (s.op === 'not') {
          eorImm1_32(0, 0);
        } else if (s.op !== 'copy') {
          loadSlot(1, s.right);
          if (s.op === 'div') {
            const safe = Symbol();
            cbz32(1, 'division');
            cmnImm32(1, 1);
            bcond(COND.NE, safe);
            movz32(2, 0x8000, 1); // w2 = 0x80000000 (INT32_MIN)
            cmpReg32(0, 2);
            bcond(COND.EQ, 'overflow');
            mark(safe);
            sdiv32(0, 0, 1);
          } else if (s.op === 'lt' || s.op === 'eq') {
            cmpReg32(0, 1);
            cset32(0, s.op === 'lt' ? COND.LT : COND.EQ);
          } else if (s.op === 'add') {
            addsReg32(0, 0, 1);
            bcond(COND.VS, 'overflow');
          } else if (s.op === 'sub') {
            subsReg32(0, 0, 1);
            bcond(COND.VS, 'overflow');
          } else if (s.op === 'mul') {
            smull(0, 0, 1);
            sxtw(2, 0);
            cmpReg64(0, 2);
            bcond(COND.NE, 'overflow');
          } else {
            throw Error('Unsupported AArch64 op: ' + s.op);
          }
        }
      }
      storeSlot(0, s.out);
    }
    if (storeOuts === null) {
      loadSlot(0, result);
    } else if (Array.isArray(storeOuts)) {
      for (let j = 0; j < storeOuts.length; j++) {
        loadSlot(0, results[j]);
        storeSlot(0, storeOuts[j]);
      }
    } else if (storeOuts === 'sret') {
      ldr64(9, FP, 16 + 8 * numParams);
      for (let j = 0; j < results.length; j++) {
        loadSlot(0, results[j]);
        str32(0, 9, j * 4);
      }
    }
  }

  const entryId = frames.length - 1;
  // AAPCS64 outer trampoline: saves/restores x29, x30, x19, x20.
  stpPre(FP, LR, SP, -32);
  movFromSp(FP);
  stpOff(19, 20, FP, 16);
  movReg32(19, 0);           // w19 = fuel
  movReg64(20, 1);           // x20 = immutable frame pointer
  movImm32(1, MAX_FUEL);
  cmpReg32(19, 1);
  bcond(COND.HI, 'outer_limit');
  bl(entryId);
  cbnz32(2, 'outer_done');   // fault: w0 already zero-extended in x0
  sxtw(0, 0);                // ok: sign-extend i32 result into x0
  b('outer_done');
  mark('outer_limit');
  movz32(19, 0);
  movz32(0, 0x0002, 0);
  movk32(0, 0x8000, 1);
  mark('outer_done');
  movReg32(1, 19);           // x1 = zero-extended remaining fuel
  ldpOff(19, 20, FP, 16);
  ldpPost(FP, LR, SP, 32);
  ret();

  // Shared fault stubs (unwind via x29 without touching x20).
  mark('overflow'); movz32(0, 0x0000, 0); movk32(0, 0x8000, 1); b('fault_done');
  mark('division'); movz32(0, 0x0001, 0); movk32(0, 0x8000, 1); b('fault_done');
  mark('bounds');   movz32(0, 0x0003, 0); movk32(0, 0x8000, 1); b('fault_done');
  mark('limit');    movz32(19, 0);
  mark('badCount'); movz32(0, 0x0002, 0); movk32(0, 0x8000, 1);
  mark('fault_done');
  movz32(2, 1);              // w2 = 1 (fault)
  movToSp(FP);
  ldpPost(FP, LR, SP, 16);
  ret();

  for (let id = 0; id < frames.length; id++) {
    const fsize = frameSizeFor(frames[id].slots.length);
    const isMultiRet = (frames[id].returnArity || 1) > 1;
    mark(id);
    stpPre(FP, LR, SP, -16);
    movFromSp(FP);
    subImm64(SP, SP, fsize);
    block(frames[id].body, isMultiRet ? 'sret' : null, frames[id].params.length);
    movz32(2, 0);            // w2 = 0 (ok)
    movToSp(FP);
    ldpPost(FP, LR, SP, 16);
    ret();
  }

  for (const [kind, at, label] of fixups) {
    if (!labels.has(label)) throw Error('Missing AArch64 label');
    const delta = labels.get(label) - at;
    if (kind === 'b26') {
      if (delta < -(1 << 25) || delta >= (1 << 25)) throw Error('AArch64 b26 out of range');
      words[at] = (words[at] & 0xfc000000) | (delta & 0x03ffffff);
    } else {
      if (delta < -(1 << 18) || delta >= (1 << 18)) throw Error('AArch64 b19 out of range');
      words[at] = (words[at] & 0xff00001f) | ((delta & 0x7ffff) << 5);
    }
  }

  const text = Buffer.alloc(words.length * 4);
  for (let i = 0; i < words.length; i++) text.writeUInt32LE(words[i] >>> 0, i * 4);
  if (!text.length || text.length > maxText) throw Error('Invalid AArch64 text size: ' + text.length);
  return { type: frames[entryId].type, text };
}

function packArm64Elf(text, maxText = MAX_TEXT) {
  if (!text.length || text.length > maxText || text.length % 4 !== 0) {
    throw Error('Invalid AArch64 ELF text size');
  }
  const names = '\0.text\0.symtab\0.strtab\0.note.GNU-stack\0' + SYMBOL_NAME + '\0';
  const symbols = 64 + 5 * 64; // 384
  const strings = symbols + 2 * 24; // 432
  const start = Math.ceil((strings + names.length) / 16) * 16; // 496
  const object = Buffer.alloc(start + text.length);
  const half = (at, n) => object.writeUInt16LE(n, at);
  const word = (at, n) => object.writeUInt32LE(n, at);
  const wide = (at, n) => object.writeBigUInt64LE(BigInt(n), at);
  object.write('\x7fELF\x02\x01\x01', 0);
  half(16, 1);           // ET_REL
  half(18, EM_AARCH64);  // EM_AARCH64 = 183
  word(20, 1);           // EV_CURRENT
  wide(40, 64);          // e_shoff
  half(52, 64);          // e_ehsize
  half(58, 64);          // e_shentsize
  half(60, 5);           // e_shnum
  half(62, 3);           // e_shstrndx

  function section(i, name, type, flags, offset, size, align) {
    const p = 64 + i * 64;
    word(p, names.indexOf(name)); word(p + 4, type); wide(p + 8, flags);
    wide(p + 24, offset); wide(p + 32, size); wide(p + 48, align);
  }
  section(1, '.text', 1, 6, start, text.length, 4);
  section(2, '.symtab', 2, 0, symbols, 48, 8);
  word(232, 3); word(236, 1); wide(248, 24);
  section(3, '.strtab', 3, 0, strings, names.length, 1);
  section(4, '.note.GNU-stack', 1, 0, start, 0, 1);
  word(symbols + 24, names.indexOf(SYMBOL_NAME));
  object[symbols + 28] = 0x12; // STB_GLOBAL | STT_FUNC
  half(symbols + 30, 1); wide(symbols + 40, text.length);
  object.write(names, strings);
  text.copy(object, start);
  return object;
}

function packArm64MachO(text, maxText = MAX_TEXT) {
  if (!text.length || text.length > maxText || text.length % 4 !== 0) {
    throw Error('Invalid AArch64 Mach-O text size');
  }
  const headerSize = 32;
  const segCmdSize = 72 + 80; // segment_command_64 + 1 section_64
  const symCmdSize = 24;      // symtab_command
  const sizeofcmds = segCmdSize + symCmdSize; // 176
  const textOffset = headerSize + sizeofcmds; // 208 (16-byte aligned)
  const symOffset = Math.ceil((textOffset + text.length) / 8) * 8;
  const nsyms = 1;
  const strRaw = Buffer.from('\0' + MACHO_SYMBOL_NAME + '\0', 'ascii');
  const strSize = Math.ceil(strRaw.length / 8) * 8;
  const strOffset = symOffset + nsyms * 16;
  const totalSize = strOffset + strSize;
  const obj = Buffer.alloc(totalSize);

  // mach_header_64 (32 bytes)
  obj.writeUInt32LE(MH_MAGIC_64, 0);
  obj.writeInt32LE(CPU_TYPE_ARM64, 4);
  obj.writeInt32LE(CPU_SUBTYPE_ARM64_ALL, 8);
  obj.writeUInt32LE(MH_OBJECT, 12);
  obj.writeUInt32LE(2, 16);                // ncmds = 2
  obj.writeUInt32LE(sizeofcmds, 20);
  obj.writeUInt32LE(0x00002000, 24);       // MH_SUBSECTIONS_VIA_SYMBOLS
  obj.writeUInt32LE(0, 28);                // reserved

  // LC_SEGMENT_64 (72 bytes)
  const seg = headerSize;
  obj.writeUInt32LE(LC_SEGMENT_64, seg);
  obj.writeUInt32LE(segCmdSize, seg + 4);
  // segname = "" (16 zero bytes)
  obj.writeBigUInt64LE(0n, seg + 24);                      // vmaddr
  obj.writeBigUInt64LE(BigInt(text.length), seg + 32);     // vmsize
  obj.writeBigUInt64LE(BigInt(textOffset), seg + 40);      // fileoff
  obj.writeBigUInt64LE(BigInt(text.length), seg + 48);     // filesize
  obj.writeInt32LE(7, seg + 56);                           // maxprot (rwx)
  obj.writeInt32LE(5, seg + 60);                           // initprot (rx)
  obj.writeUInt32LE(1, seg + 64);                          // nsects = 1
  obj.writeUInt32LE(0, seg + 68);                          // flags

  // section_64: __TEXT,__text (80 bytes)
  const sec = seg + 72;
  obj.write('__text', sec, 'ascii');
  obj.write('__TEXT', sec + 16, 'ascii');
  obj.writeBigUInt64LE(0n, sec + 32);                      // addr
  obj.writeBigUInt64LE(BigInt(text.length), sec + 40);     // size
  obj.writeUInt32LE(textOffset, sec + 48);                 // offset
  obj.writeUInt32LE(2, sec + 52);                          // align = 2^2 = 4
  obj.writeUInt32LE(0, sec + 56);                          // reloff = 0
  obj.writeUInt32LE(0, sec + 60);                          // nreloc = 0
  obj.writeUInt32LE((S_ATTR_PURE_INSTRUCTIONS | S_ATTR_SOME_INSTRUCTIONS) >>> 0, sec + 64);

  // LC_SYMTAB (24 bytes)
  const symCmd = seg + segCmdSize;
  obj.writeUInt32LE(LC_SYMTAB, symCmd);
  obj.writeUInt32LE(symCmdSize, symCmd + 4);
  obj.writeUInt32LE(symOffset, symCmd + 8);
  obj.writeUInt32LE(nsyms, symCmd + 12);
  obj.writeUInt32LE(strOffset, symCmd + 16);
  obj.writeUInt32LE(strSize, symCmd + 20);

  // Raw __text bytes
  text.copy(obj, textOffset);

  // nlist_64 for _runelle_bytes
  obj.writeUInt32LE(1, symOffset);         // n_strx = 1
  obj.writeUInt8(0x0f, symOffset + 4);     // n_type = N_SECT | N_EXT
  obj.writeUInt8(1, symOffset + 5);        // n_sect = 1 (__text)
  obj.writeInt16LE(0, symOffset + 6);      // n_desc
  obj.writeBigUInt64LE(0n, symOffset + 8); // n_value = 0

  // String table
  strRaw.copy(obj, strOffset);

  return obj;
}

function validateArm64Elf(obj, expectedText, maxText = MAX_TEXT) {
  if (!Buffer.isBuffer(obj) || obj.length < 496) throw Error('ARM64 ELF too small');
  if (obj.readUInt32LE(0) !== 0x464c457f) throw Error('Bad ELF magic');
  if (obj[4] !== 2 || obj[5] !== 1 || obj[6] !== 1) throw Error('Expected ELF64 LE');
  if (obj.readUInt16LE(16) !== 1 || obj.readUInt16LE(18) !== EM_AARCH64) throw Error('Expected ET_REL EM_AARCH64');
  const names = '\0.text\0.symtab\0.strtab\0.note.GNU-stack\0' + SYMBOL_NAME + '\0';
  const start = Math.ceil((432 + names.length) / 16) * 16;
  const textSize = Number(obj.readBigUInt64LE(64 + 64 + 32));
  if (textSize <= 0 || textSize > maxText || textSize % 4 !== 0 || obj.length !== start + textSize) {
    throw Error('Invalid ARM64 ELF length');
  }
  if (expectedText && !obj.subarray(start).equals(expectedText)) throw Error('ARM64 ELF .text mismatch');
  const symName = obj.toString('latin1', 432 + obj.readUInt32LE(384 + 24), 432 + names.length - 1);
  if (symName !== SYMBOL_NAME) throw Error('Bad ARM64 ELF symbol: ' + symName);
  return { machine: EM_AARCH64, textSize, symbol: symName, relocations: 0 };
}

function validateArm64MachO(obj, expectedText, maxText = MAX_TEXT) {
  if (!Buffer.isBuffer(obj) || obj.length < 208) throw Error('ARM64 Mach-O too small');
  if (obj.readUInt32LE(0) !== MH_MAGIC_64) throw Error('Bad Mach-O magic');
  if (obj.readInt32LE(4) !== CPU_TYPE_ARM64 || obj.readInt32LE(8) !== CPU_SUBTYPE_ARM64_ALL) {
    throw Error('Expected CPU_TYPE_ARM64');
  }
  if (obj.readUInt32LE(12) !== MH_OBJECT) throw Error('Expected MH_OBJECT');
  if (obj.readUInt32LE(16) !== 2 || obj.readUInt32LE(20) !== 176) throw Error('Unexpected Mach-O load commands');
  if (obj.readUInt32LE(32) !== LC_SEGMENT_64) throw Error('Expected LC_SEGMENT_64');
  const sec = 32 + 72;
  const sectname = obj.toString('ascii', sec, sec + 16).replace(/\0+$/, '');
  const segname = obj.toString('ascii', sec + 16, sec + 32).replace(/\0+$/, '');
  if (sectname !== '__text' || segname !== '__TEXT') throw Error('Expected __TEXT,__text');
  const textSize = Number(obj.readBigUInt64LE(sec + 40));
  const textOff = obj.readUInt32LE(sec + 48);
  const nreloc = obj.readUInt32LE(sec + 60);
  if (nreloc !== 0 || textOff !== 208 || textSize <= 0 || textSize > maxText || textSize % 4 !== 0) {
    throw Error('Invalid Mach-O __text section');
  }
  if (expectedText && !obj.subarray(textOff, textOff + textSize).equals(expectedText)) {
    throw Error('ARM64 Mach-O __text mismatch');
  }
  const symCmd = 32 + 152;
  if (obj.readUInt32LE(symCmd) !== LC_SYMTAB) throw Error('Expected LC_SYMTAB');
  const symoff = obj.readUInt32LE(symCmd + 8);
  const nsyms = obj.readUInt32LE(symCmd + 12);
  const stroff = obj.readUInt32LE(symCmd + 16);
  const strsize = obj.readUInt32LE(symCmd + 20);
  if (nsyms !== 1 || stroff + strsize !== obj.length) throw Error('Bad Mach-O symtab bounds');
  const strx = obj.readUInt32LE(symoff);
  const symType = obj.readUInt8(symoff + 4);
  const symSect = obj.readUInt8(symoff + 5);
  if (symType !== 0x0f || symSect !== 1) throw Error('Bad Mach-O symbol metadata');
  const end = obj.indexOf(0, stroff + strx);
  const symName = obj.toString('ascii', stroff + strx, end);
  if (symName !== MACHO_SYMBOL_NAME) throw Error('Bad Mach-O symbol: ' + symName);
  return { cputype: CPU_TYPE_ARM64, textSize, symbol: symName, relocations: 0 };
}

function compileArm64ModuleBytes(entry, libs, target, options) {
  if (target !== 'arm64-macho' && target !== 'arm64-elf') {
    throw Error('Unsupported ARM64 target: ' + String(target));
  }
  if (arguments.length !== 3 && arguments.length !== 4) {
    throw Error('Unsupported ARM64 options');
  }
  const limits = resolveLimits(options);
  const opt = limits === EXTENDED_LIMITS ? { profile: 'extended' } : undefined;
  const maxText = limits === EXTENDED_LIMITS ? MAX_TEXT_EXTENDED : MAX_TEXT;
  const plan = lowerModuleBytes(entry, libs, opt);
  const { type, text } = encodeArm64(plan.frames, opt);
  const object = target === 'arm64-macho' ? packArm64MachO(text, maxText) : packArm64Elf(text, maxText);
  if (target === 'arm64-macho') validateArm64MachO(object, text, maxText);
  else validateArm64Elf(object, text, maxText);
  return { type, text, object, plan };
}

module.exports = {
  EM_AARCH64,
  MH_MAGIC_64,
  CPU_TYPE_ARM64,
  MACHO_SYMBOL_NAME,
  encodeArm64,
  packArm64Elf,
  packArm64MachO,
  validateArm64Elf,
  validateArm64MachO,
  compileArm64ModuleBytes,
};
