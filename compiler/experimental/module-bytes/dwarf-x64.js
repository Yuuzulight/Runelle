'use strict';

// Genuine DWARF v4 debug info & ELF64 object emission for Runelle's native
// Linux x86-64 module-bytes compiler (both `base` and `opt-v3`/`opt-v4`,
// standard `program`/`fn`/`struct` and spell `system`/`art`/`form`/`geis`).
//
// Zero external dependencies. Non-debug compilation paths remain untouched and
// 100% bit-identical with zero relocations.
//
// Sections emitted by `buildElf64WithDwarf`:
//   [1]  .text             PROGBITS AX
//   [2]  .debug_info       PROGBITS    (DWARF v4 CU, base types, subprograms, params)
//   [3]  .rela.debug_info  RELA     I  (R_X86_64_64 -> .text; R_X86_64_32 -> .debug_abbrev/.debug_line/.debug_str)
//   [4]  .debug_abbrev     PROGBITS    (DWARF v4 abbrev table)
//   [5]  .debug_line       PROGBITS    (DWARF v4 line number program)
//   [6]  .rela.debug_line  RELA     I  (R_X86_64_64 -> .text for DW_LNE_set_address)
//   [7]  .debug_str        PROGBITS MS (deduplicated NUL-terminated string table)
//   [8]  .note.GNU-stack   PROGBITS    (flags=0 -> non-executable RW stack)
//   [9]  .symtab           SYMTAB      (STT_SECTION + STB_LOCAL/STB_GLOBAL STT_FUNC)
//   [10] .strtab           STRTAB
//   [11] .shstrtab         STRTAB

const path = require('node:path');
const { link } = require('../../../runelle/modules');
const { tokenizePure } = require('../../../runelle/strings');
const { positionedTokens } = require('../../../tools/token-positions');
const { EXTENDED_LIMITS, resolveLimits, lowerModuleBytes } = require('./plan');
const { SYMBOL_NAME, MAX_TEXT, MAX_TEXT_EXTENDED, encodeLinuxX64 } = require('./linux-x64');

const DWARF_VERSION = 4;
const PRODUCER = 'Runelle native x64';

const DW_TAG = Object.freeze({
  formal_parameter: 0x05,
  compile_unit: 0x11,
  inlined_subroutine: 0x1d,
  base_type: 0x24,
  subprogram: 0x2e,
});

const DW_CHILDREN = Object.freeze({
  no: 0x00,
  yes: 0x01,
});

const DW_AT = Object.freeze({
  location: 0x02,
  name: 0x03,
  byte_size: 0x0b,
  stmt_list: 0x10,
  low_pc: 0x11,
  high_pc: 0x12,
  language: 0x13,
  comp_dir: 0x1b,
  inline: 0x20,
  producer: 0x25,
  abstract_origin: 0x31,
  decl_column: 0x39,
  decl_file: 0x3a,
  decl_line: 0x3b,
  encoding: 0x3e,
  external: 0x3f,
  frame_base: 0x40,
  type: 0x49,
  call_file: 0x58,
  call_line: 0x59,
});

const DW_FORM = Object.freeze({
  addr: 0x01,
  data2: 0x05,
  data4: 0x06,
  string: 0x08,
  data1: 0x0b,
  flag: 0x0c,
  strp: 0x0e,
  udata: 0x0f,
  ref4: 0x13,
  sec_offset: 0x17,
  exprloc: 0x18,
  flag_present: 0x19,
});

const DW_ATE = Object.freeze({
  boolean: 0x02,
  signed: 0x05,
});

const DW_LANG = Object.freeze({
  C: 0x0002,
  C99: 0x000c,
});

const DW_INL = Object.freeze({
  not_inlined: 0x00,
  inlined: 0x01,
});

const DW_LNS = Object.freeze({
  copy: 1,
  advance_pc: 2,
  advance_line: 3,
  set_file: 4,
  set_column: 5,
  negate_stmt: 6,
  set_basic_block: 7,
  const_add_pc: 8,
  fixed_advance_pc: 9,
  set_prologue_end: 10,
  set_epilogue_begin: 11,
  set_isa: 12,
});

const DW_LNE = Object.freeze({
  end_sequence: 1,
  set_address: 2,
  define_file: 3,
  set_discriminator: 4,
});

const DW_OP = Object.freeze({
  reg0: 0x50,
  breg0: 0x70,
  breg6: 0x76,
  fbreg: 0x91,
});

// x86-64 System V DWARF register numbering (AMD64 ABI Figure 3.36).
const X64_DWARF_REG = Object.freeze({
  rax: 0, eax: 0,
  rdx: 1, edx: 1,
  rcx: 2, ecx: 2,
  rbx: 3, ebx: 3,
  rsi: 4, esi: 4,
  rdi: 5, edi: 5,
  rbp: 6, ebp: 6,
  rsp: 7, esp: 7,
  r8: 8, r8d: 8,
  r9: 9, r9d: 9,
  r10: 10, r10d: 10,
  r11: 11, r11d: 11,
  r12: 12, r12d: 12,
  r13: 13, r13d: 13,
  r14: 14, r14d: 14,
  r15: 15, r15d: 15,
});

const R_X86_64_64 = 1;
const R_X86_64_32 = 10;

// ============================================================================
// LEB128 Encoders / Decoders
// ============================================================================
function encodeULEB128(value) {
  let v = typeof value === 'bigint' ? value : BigInt(value);
  if (v < 0n) throw RangeError('ULEB128 value must be non-negative: ' + value);
  const out = [];
  do {
    let byte = Number(v & 0x7fn);
    v >>= 7n;
    if (v !== 0n) byte |= 0x80;
    out.push(byte);
  } while (v !== 0n);
  return out;
}

function encodeSLEB128(value) {
  let v = typeof value === 'bigint' ? value : BigInt(value);
  const out = [];
  for (;;) {
    let byte = Number(v & 0x7fn);
    v >>= 7n;
    const signBit = (byte & 0x40) !== 0;
    if ((v === 0n && !signBit) || (v === -1n && signBit)) {
      out.push(byte);
      break;
    }
    out.push(byte | 0x80);
  }
  return out;
}

function decodeULEB128(buf, offset = 0) {
  let result = 0n;
  let shift = 0n;
  let pos = offset;
  for (;;) {
    if (pos >= buf.length) throw RangeError('Truncated ULEB128 at ' + offset);
    const byte = buf[pos++];
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) break;
    shift += 7n;
  }
  return { value: Number(result), bigint: result, nextOffset: pos };
}

function decodeSLEB128(buf, offset = 0) {
  let result = 0n;
  let shift = 0n;
  let pos = offset;
  let byte = 0;
  for (;;) {
    if (pos >= buf.length) throw RangeError('Truncated SLEB128 at ' + offset);
    byte = buf[pos++];
    result |= BigInt(byte & 0x7f) << shift;
    shift += 7n;
    if ((byte & 0x80) === 0) break;
  }
  if ((byte & 0x40) !== 0) {
    result |= (~0n) << shift;
  }
  return { value: Number(result), bigint: result, nextOffset: pos };
}

// ============================================================================
// ByteWriter helper
// ============================================================================
function createWriter() {
  const bytes = [];
  return {
    bytes,
    get length() { return bytes.length; },
    u8(v) { bytes.push(v & 0xff); },
    u16(v) { bytes.push(v & 0xff, (v >>> 8) & 0xff); },
    u32(v) { bytes.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff); },
    u64(v) {
      let b = typeof v === 'bigint' ? v : BigInt(v);
      for (let i = 0; i < 8; i++) {
        bytes.push(Number(b & 0xffn));
        b >>= 8n;
      }
    },
    uleb(v) { for (const b of encodeULEB128(v)) bytes.push(b); },
    sleb(v) { for (const b of encodeSLEB128(v)) bytes.push(b); },
    cstr(s) {
      const b = Buffer.from(String(s), 'utf8');
      for (let i = 0; i < b.length; i++) bytes.push(b[i]);
      bytes.push(0);
    },
    raw(arr) { for (let i = 0; i < arr.length; i++) bytes.push(arr[i] & 0xff); },
    patchU32(at, v) {
      bytes[at] = v & 0xff;
      bytes[at + 1] = (v >>> 8) & 0xff;
      bytes[at + 2] = (v >>> 16) & 0xff;
      bytes[at + 3] = (v >>> 24) & 0xff;
    },
    toBuffer() { return Buffer.from(bytes); },
  };
}

// ============================================================================
// .debug_str builder
// ============================================================================
function createStringTable() {
  const offsets = new Map();
  const chunks = [];
  let size = 0;
  function add(str) {
    const key = String(str);
    if (offsets.has(key)) return offsets.get(key);
    const off = size;
    const buf = Buffer.concat([Buffer.from(key, 'utf8'), Buffer.from([0])]);
    offsets.set(key, off);
    chunks.push(buf);
    size += buf.length;
    return off;
  }
  function build() {
    if (chunks.length === 0) return Buffer.from([0]);
    return Buffer.concat(chunks);
  }
  return { add, build, offsets };
}

// ============================================================================
// .debug_abbrev builder (DWARF v4)
// ============================================================================
const ABBREV = Object.freeze({
  CU: 1,
  BASE_TYPE: 2,
  SUBPROGRAM_CHILDREN: 3,
  SUBPROGRAM_LEAF: 4,
  PARAM_LOC: 5,
  PARAM_NOLOC: 6,
  SUBPROGRAM_ABSTRACT_CHILDREN: 7,
  SUBPROGRAM_ABSTRACT_LEAF: 8,
  INLINED_SUBROUTINE: 9,
});

const ABBREV_SPECS = Object.freeze([
  {
    code: ABBREV.CU,
    tag: DW_TAG.compile_unit,
    children: DW_CHILDREN.yes,
    attrs: [
      [DW_AT.producer, DW_FORM.strp],
      [DW_AT.language, DW_FORM.data2],
      [DW_AT.name, DW_FORM.strp],
      [DW_AT.comp_dir, DW_FORM.strp],
      [DW_AT.low_pc, DW_FORM.addr],
      [DW_AT.high_pc, DW_FORM.data4],
      [DW_AT.stmt_list, DW_FORM.sec_offset],
    ],
  },
  {
    code: ABBREV.BASE_TYPE,
    tag: DW_TAG.base_type,
    children: DW_CHILDREN.no,
    attrs: [
      [DW_AT.name, DW_FORM.strp],
      [DW_AT.encoding, DW_FORM.data1],
      [DW_AT.byte_size, DW_FORM.data1],
    ],
  },
  {
    code: ABBREV.SUBPROGRAM_CHILDREN,
    tag: DW_TAG.subprogram,
    children: DW_CHILDREN.yes,
    attrs: [
      [DW_AT.name, DW_FORM.strp],
      [DW_AT.decl_file, DW_FORM.udata],
      [DW_AT.decl_line, DW_FORM.udata],
      [DW_AT.decl_column, DW_FORM.udata],
      [DW_AT.type, DW_FORM.ref4],
      [DW_AT.external, DW_FORM.flag],
      [DW_AT.low_pc, DW_FORM.addr],
      [DW_AT.high_pc, DW_FORM.data4],
      [DW_AT.frame_base, DW_FORM.exprloc],
    ],
  },
  {
    code: ABBREV.SUBPROGRAM_LEAF,
    tag: DW_TAG.subprogram,
    children: DW_CHILDREN.no,
    attrs: [
      [DW_AT.name, DW_FORM.strp],
      [DW_AT.decl_file, DW_FORM.udata],
      [DW_AT.decl_line, DW_FORM.udata],
      [DW_AT.decl_column, DW_FORM.udata],
      [DW_AT.type, DW_FORM.ref4],
      [DW_AT.external, DW_FORM.flag],
      [DW_AT.low_pc, DW_FORM.addr],
      [DW_AT.high_pc, DW_FORM.data4],
      [DW_AT.frame_base, DW_FORM.exprloc],
    ],
  },
  {
    code: ABBREV.PARAM_LOC,
    tag: DW_TAG.formal_parameter,
    children: DW_CHILDREN.no,
    attrs: [
      [DW_AT.name, DW_FORM.strp],
      [DW_AT.decl_file, DW_FORM.udata],
      [DW_AT.decl_line, DW_FORM.udata],
      [DW_AT.decl_column, DW_FORM.udata],
      [DW_AT.type, DW_FORM.ref4],
      [DW_AT.location, DW_FORM.exprloc],
    ],
  },
  {
    code: ABBREV.PARAM_NOLOC,
    tag: DW_TAG.formal_parameter,
    children: DW_CHILDREN.no,
    attrs: [
      [DW_AT.name, DW_FORM.strp],
      [DW_AT.decl_file, DW_FORM.udata],
      [DW_AT.decl_line, DW_FORM.udata],
      [DW_AT.decl_column, DW_FORM.udata],
      [DW_AT.type, DW_FORM.ref4],
    ],
  },
  {
    code: ABBREV.SUBPROGRAM_ABSTRACT_CHILDREN,
    tag: DW_TAG.subprogram,
    children: DW_CHILDREN.yes,
    attrs: [
      [DW_AT.name, DW_FORM.strp],
      [DW_AT.decl_file, DW_FORM.udata],
      [DW_AT.decl_line, DW_FORM.udata],
      [DW_AT.decl_column, DW_FORM.udata],
      [DW_AT.type, DW_FORM.ref4],
      [DW_AT.inline, DW_FORM.data1],
    ],
  },
  {
    code: ABBREV.SUBPROGRAM_ABSTRACT_LEAF,
    tag: DW_TAG.subprogram,
    children: DW_CHILDREN.no,
    attrs: [
      [DW_AT.name, DW_FORM.strp],
      [DW_AT.decl_file, DW_FORM.udata],
      [DW_AT.decl_line, DW_FORM.udata],
      [DW_AT.decl_column, DW_FORM.udata],
      [DW_AT.type, DW_FORM.ref4],
      [DW_AT.inline, DW_FORM.data1],
    ],
  },
  {
    code: ABBREV.INLINED_SUBROUTINE,
    tag: DW_TAG.inlined_subroutine,
    children: DW_CHILDREN.no,
    attrs: [
      [DW_AT.abstract_origin, DW_FORM.ref4],
      [DW_AT.low_pc, DW_FORM.addr],
      [DW_AT.high_pc, DW_FORM.data4],
      [DW_AT.call_file, DW_FORM.udata],
      [DW_AT.call_line, DW_FORM.udata],
    ],
  },
]);

function buildDebugAbbrev() {
  const w = createWriter();
  for (const spec of ABBREV_SPECS) {
    w.uleb(spec.code);
    w.uleb(spec.tag);
    w.u8(spec.children);
    for (const [attr, form] of spec.attrs) {
      w.uleb(attr);
      w.uleb(form);
    }
    w.uleb(0);
    w.uleb(0);
  }
  w.u8(0); // end of abbrev table
  return w.toBuffer();
}

// ============================================================================
// .debug_line builder (DWARF v4 Line Number Program)
// ============================================================================
function buildDebugLine({ directories = [], files, rows, textLength }) {
  if (!Array.isArray(files) || files.length === 0) {
    throw Error('buildDebugLine requires at least one file entry');
  }
  if (!Number.isInteger(textLength) || textLength <= 0) {
    throw Error('buildDebugLine requires positive textLength');
  }
  const w = createWriter();
  const relocs = [];

  // DWARF v4 Line Number Program Header (32-bit DWARF)
  w.u32(0);                  // [0..4)  unit_length (patched at end)
  w.u16(DWARF_VERSION);      // [4..6)  version = 4
  w.u32(0);                  // [6..10) header_length (patched below)
  const headerStart = w.length; // 10

  w.u8(1);                   // minimum_instruction_length = 1 (x86-64)
  w.u8(1);                   // maximum_operations_per_instruction = 1 (DWARF v4)
  w.u8(1);                   // default_is_stmt = 1
  w.u8((-5) & 0xff);         // line_base = -5 (signed int8)
  w.u8(14);                  // line_range = 14
  w.u8(13);                  // opcode_base = 13 (standard opcodes 1..12)
  // standard_opcode_lengths for opcodes 1..12 (DWARF v4 Section 6.2.5.2)
  w.raw([0, 1, 1, 1, 1, 0, 0, 0, 1, 0, 0, 1]);

  // include_directories (1-indexed; dir 0 = DW_AT_comp_dir)
  for (const dir of directories) {
    w.cstr(dir);
  }
  w.u8(0);

  // file_names (1-indexed)
  for (const f of files) {
    w.cstr(f.name);
    w.uleb(f.dirIndex || 0);
    w.uleb(f.mtime || 0);
    w.uleb(f.size || 0);
  }
  w.u8(0);

  w.patchU32(6, w.length - headerStart);

  // Normalize rows: clamp to [0, textLength), sort by pcOffset, coalesce identical PCs.
  const sorted = (rows || [])
    .filter(r => r && Number.isInteger(r.pcOffset) && r.pcOffset >= 0 && r.pcOffset < textLength)
    .map((r, idx) => ({
      pcOffset: r.pcOffset,
      fileIndex: Math.max(1, r.fileIndex || 1),
      line: Math.max(1, r.line || 1),
      column: Math.max(1, r.column || 1),
      prologueEnd: Boolean(r.prologueEnd),
      order: idx,
    }))
    .sort((a, b) => a.pcOffset - b.pcOffset || a.order - b.order);

  const coalesced = [];
  for (const r of sorted) {
    const prev = coalesced[coalesced.length - 1];
    if (prev && prev.pcOffset === r.pcOffset) {
      // Keep latest source site at same PC, preserving prologueEnd flag.
      prev.fileIndex = r.fileIndex;
      prev.line = r.line;
      prev.column = r.column;
      prev.prologueEnd = prev.prologueEnd || r.prologueEnd;
    } else {
      coalesced.push({ ...r });
    }
  }

  // Ensure at least one row at offset 0 if empty.
  if (coalesced.length === 0) {
    coalesced.push({ pcOffset: 0, fileIndex: 1, line: 1, column: 1, prologueEnd: false });
  }

  // Emit DW_LNE_set_address (extended opcode 2, 8-byte address relocated against .text+0).
  w.u8(0);
  w.uleb(1 + 8);
  w.u8(DW_LNE.set_address);
  relocs.push({ offset: w.length, type: R_X86_64_64, target: '.text', addend: 0 });
  w.u64(0n);

  let curPc = 0;
  let curFile = 1;
  let curLine = 1;
  let curCol = 0;
  let emitted = 0;

  for (const row of coalesced) {
    if (
      emitted > 0 &&
      !row.prologueEnd &&
      row.fileIndex === curFile &&
      row.line === curLine &&
      row.column === curCol
    ) {
      continue;
    }
    if (row.fileIndex !== curFile) {
      w.u8(DW_LNS.set_file);
      w.uleb(row.fileIndex);
      curFile = row.fileIndex;
    }
    if (row.column !== curCol) {
      w.u8(DW_LNS.set_column);
      w.uleb(row.column);
      curCol = row.column;
    }
    if (row.line !== curLine) {
      w.u8(DW_LNS.advance_line);
      w.sleb(row.line - curLine);
      curLine = row.line;
    }
    if (row.pcOffset > curPc) {
      w.u8(DW_LNS.advance_pc);
      w.uleb(row.pcOffset - curPc);
      curPc = row.pcOffset;
    }
    if (row.prologueEnd) {
      w.u8(DW_LNS.set_prologue_end);
    }
    w.u8(DW_LNS.copy);
    emitted++;
  }

  if (textLength > curPc) {
    w.u8(DW_LNS.advance_pc);
    w.uleb(textLength - curPc);
  }
  // DW_LNE_end_sequence
  w.u8(0);
  w.uleb(1);
  w.u8(DW_LNE.end_sequence);

  w.patchU32(0, w.length - 4);
  return { buffer: w.toBuffer(), relocs, rows: coalesced };
}

// ============================================================================
// .debug_info builder (DWARF v4 Compilation Unit + DIE tree)
// ============================================================================
function encodeParamLocation(loc) {
  if (!loc) return null;
  if (loc.kind === 'fbreg') {
    return [DW_OP.fbreg, ...encodeSLEB128(loc.offset)];
  }
  if (loc.kind === 'reg') {
    const regNum = typeof loc.reg === 'number' ? loc.reg : X64_DWARF_REG[loc.reg];
    if (regNum === undefined || regNum < 0 || regNum > 31) return null;
    return [DW_OP.reg0 + regNum];
  }
  return null;
}

function buildDebugInfo({
  producer = PRODUCER,
  compDir,
  entryName,
  textLength,
  subprograms = [],
  abstractSubprograms = [],
  strtab,
}) {
  const strings = strtab || createStringTable();
  const w = createWriter();
  const relocs = [];

  const emitStrp = s => {
    const off = strings.add(s);
    relocs.push({ offset: w.length, type: R_X86_64_32, target: '.debug_str', addend: off });
    w.u32(0);
  };
  const emitTextAddr = addend => {
    relocs.push({ offset: w.length, type: R_X86_64_64, target: '.text', addend });
    w.u64(0n);
  };
  const emitExprloc = ops => {
    w.uleb(ops.length);
    w.raw(ops);
  };

  // DWARF v4 CU Header (11 bytes)
  w.u32(0);             // [0..4)  unit_length (patched at end)
  w.u16(DWARF_VERSION); // [4..6)  version = 4
  relocs.push({ offset: w.length, type: R_X86_64_32, target: '.debug_abbrev', addend: 0 });
  w.u32(0);             // [6..10) debug_abbrev_offset
  w.u8(8);              // [10]    address_size = 8 (x86-64)

  // DW_TAG_compile_unit
  w.uleb(ABBREV.CU);
  emitStrp(producer);
  w.u16(DW_LANG.C99);
  emitStrp(entryName);
  emitStrp(compDir);
  emitTextAddr(0);
  w.u32(textLength);
  relocs.push({ offset: w.length, type: R_X86_64_32, target: '.debug_line', addend: 0 });
  w.u32(0); // DW_AT_stmt_list

  // Base types: Int (signed 32-bit) and Bool (boolean 32-bit word in Runelle ABI)
  const typeDieOff = new Map();
  typeDieOff.set('Int', w.length);
  w.uleb(ABBREV.BASE_TYPE);
  emitStrp('Int');
  w.u8(DW_ATE.signed);
  w.u8(4);

  typeDieOff.set('Bool', w.length);
  w.uleb(ABBREV.BASE_TYPE);
  emitStrp('Bool');
  w.u8(DW_ATE.boolean);
  w.u8(4);

  const typeRef = t => typeDieOff.get(t === 'Bool' ? 'Bool' : 'Int');

  // Abstract subprograms (for opt-v3 inlined functions, if any)
  const abstractOffsets = new Map();
  for (const abs of abstractSubprograms) {
    const params = abs.params || [];
    const hasChildren = params.length > 0;
    abstractOffsets.set(abs.id, w.length);
    w.uleb(hasChildren ? ABBREV.SUBPROGRAM_ABSTRACT_CHILDREN : ABBREV.SUBPROGRAM_ABSTRACT_LEAF);
    emitStrp(abs.name);
    w.uleb(Math.max(1, abs.declFile || 1));
    w.uleb(Math.max(1, abs.declLine || 1));
    w.uleb(Math.max(1, abs.declColumn || 1));
    w.u32(typeRef(abs.returnType));
    w.u8(DW_INL.inlined);
    if (hasChildren) {
      for (const p of params) {
        w.uleb(ABBREV.PARAM_NOLOC);
        emitStrp(p.name);
        w.uleb(Math.max(1, p.declFile || abs.declFile || 1));
        w.uleb(Math.max(1, p.declLine || abs.declLine || 1));
        w.uleb(Math.max(1, p.declColumn || abs.declColumn || 1));
        w.u32(typeRef(p.type));
      }
      w.u8(0);
    }
  }

  // Concrete DW_TAG_subprogram DIEs
  for (const fn of subprograms) {
    if (!Number.isInteger(fn.lowPc) || !Number.isInteger(fn.highPc) || fn.highPc <= fn.lowPc) {
      continue;
    }
    const params = fn.params || [];
    const inlinedSites = (fn.inlinedSites || []).filter(
      s => abstractOffsets.has(s.abstractId) && s.highPc > s.lowPc
    );
    const hasChildren = params.length > 0 || inlinedSites.length > 0;

    w.uleb(hasChildren ? ABBREV.SUBPROGRAM_CHILDREN : ABBREV.SUBPROGRAM_LEAF);
    emitStrp(fn.name);
    w.uleb(Math.max(1, fn.declFile || 1));
    w.uleb(Math.max(1, fn.declLine || 1));
    w.uleb(Math.max(1, fn.declColumn || 1));
    w.u32(typeRef(fn.returnType));
    w.u8(fn.external ? 1 : 0);
    emitTextAddr(fn.lowPc);
    w.u32(fn.highPc - fn.lowPc);
    // DW_AT_frame_base = DW_OP_breg6 0 (rbp + 0)
    emitExprloc([DW_OP.breg6, ...encodeSLEB128(0)]);

    if (hasChildren) {
      for (const p of params) {
        const exprOps = encodeParamLocation(p.location);
        if (exprOps) {
          w.uleb(ABBREV.PARAM_LOC);
          emitStrp(p.name);
          w.uleb(Math.max(1, p.declFile || fn.declFile || 1));
          w.uleb(Math.max(1, p.declLine || fn.declLine || 1));
          w.uleb(Math.max(1, p.declColumn || fn.declColumn || 1));
          w.u32(typeRef(p.type));
          emitExprloc(exprOps);
        } else {
          w.uleb(ABBREV.PARAM_NOLOC);
          emitStrp(p.name);
          w.uleb(Math.max(1, p.declFile || fn.declFile || 1));
          w.uleb(Math.max(1, p.declLine || fn.declLine || 1));
          w.uleb(Math.max(1, p.declColumn || fn.declColumn || 1));
          w.u32(typeRef(p.type));
        }
      }
      for (const site of inlinedSites) {
        w.uleb(ABBREV.INLINED_SUBROUTINE);
        w.u32(abstractOffsets.get(site.abstractId));
        emitTextAddr(site.lowPc);
        w.u32(site.highPc - site.lowPc);
        w.uleb(Math.max(1, site.callFile || 1));
        w.uleb(Math.max(1, site.callLine || 1));
      }
      w.u8(0); // end of subprogram children
    }
  }

  w.u8(0); // end of CU children
  w.patchU32(0, w.length - 4);
  return { buffer: w.toBuffer(), relocs, strtab: strings };
}

function buildDwarfSections({
  producer = PRODUCER,
  compDir,
  entryName,
  textLength,
  directories = [],
  files,
  rows,
  subprograms = [],
  abstractSubprograms = [],
}) {
  const strtab = createStringTable();
  const debugAbbrev = buildDebugAbbrev();
  const lineBuilt = buildDebugLine({ directories, files, rows, textLength });
  const infoBuilt = buildDebugInfo({
    producer,
    compDir,
    entryName,
    textLength,
    subprograms,
    abstractSubprograms,
    strtab,
  });
  const debugStr = strtab.build();
  return {
    debugInfo: infoBuilt.buffer,
    relaDebugInfo: infoBuilt.relocs,
    debugAbbrev,
    debugLine: lineBuilt.buffer,
    relaDebugLine: lineBuilt.relocs,
    debugStr,
    lineRows: lineBuilt.rows,
  };
}

// ============================================================================
// ELF64 Relocatable Object Builder with DWARF v4 & Function Symbols
// ============================================================================
const SH = Object.freeze({
  NULL: 0,
  TEXT: 1,
  DEBUG_INFO: 2,
  RELA_DEBUG_INFO: 3,
  DEBUG_ABBREV: 4,
  DEBUG_LINE: 5,
  RELA_DEBUG_LINE: 6,
  DEBUG_STR: 7,
  NOTE_GNU_STACK: 8,
  SYMTAB: 9,
  STRTAB: 10,
  SHSTRTAB: 11,
});

const SH_COUNT = 12;

function alignUp(n, align) {
  if (align <= 1) return n;
  return Math.ceil(n / align) * align;
}

function buildElf64WithDwarf({ text, symbols = [], dwarf, maxText = MAX_TEXT_EXTENDED }) {
  if (!Buffer.isBuffer(text) || !text.length || text.length > maxText) {
    throw Error('Invalid text size for DWARF ELF64 object: ' + (text ? text.length : 0));
  }
  if (!dwarf || !Buffer.isBuffer(dwarf.debugInfo) || !Buffer.isBuffer(dwarf.debugAbbrev) ||
      !Buffer.isBuffer(dwarf.debugLine) || !Buffer.isBuffer(dwarf.debugStr)) {
    throw Error('Invalid DWARF sections passed to buildElf64WithDwarf');
  }

  // .shstrtab
  const shstr = createStringTable();
  shstr.add('');
  const shName = {
    text: shstr.add('.text'),
    debugInfo: shstr.add('.debug_info'),
    relaDebugInfo: shstr.add('.rela.debug_info'),
    debugAbbrev: shstr.add('.debug_abbrev'),
    debugLine: shstr.add('.debug_line'),
    relaDebugLine: shstr.add('.rela.debug_line'),
    debugStr: shstr.add('.debug_str'),
    noteStack: shstr.add('.note.GNU-stack'),
    symtab: shstr.add('.symtab'),
    strtab: shstr.add('.strtab'),
    shstrtab: shstr.add('.shstrtab'),
  };
  const shstrtabBuf = shstr.build();

  // .strtab and .symtab (all STB_LOCAL symbols MUST precede all STB_GLOBAL symbols!)
  const strtab = createStringTable();
  strtab.add('');

  // Symbol indices 0..4 are fixed:
  //   0: STN_UNDEF
  //   1: STT_SECTION (.text)
  //   2: STT_SECTION (.debug_abbrev)
  //   3: STT_SECTION (.debug_line)
  //   4: STT_SECTION (.debug_str)
  const symEntries = [
    { nameOff: 0, info: 0x00, other: 0, shndx: 0, value: 0n, size: 0n },
    { nameOff: 0, info: 0x03, other: 0, shndx: SH.TEXT, value: 0n, size: 0n },
    { nameOff: 0, info: 0x03, other: 0, shndx: SH.DEBUG_ABBREV, value: 0n, size: 0n },
    { nameOff: 0, info: 0x03, other: 0, shndx: SH.DEBUG_LINE, value: 0n, size: 0n },
    { nameOff: 0, info: 0x03, other: 0, shndx: SH.DEBUG_STR, value: 0n, size: 0n },
  ];
  const SEC_SYM_INDEX = {
    '.text': 1,
    '.debug_abbrev': 2,
    '.debug_line': 3,
    '.debug_str': 4,
  };

  const localFuncs = [];
  const globalFuncs = [];
  for (const sym of symbols) {
    if (!sym || !sym.name) continue;
    const entry = {
      nameOff: strtab.add(sym.name),
      info: ((sym.global ? 1 : 0) << 4) | 2, // STB_GLOBAL(1)/STB_LOCAL(0) | STT_FUNC(2)
      other: 0,
      shndx: SH.TEXT,
      value: BigInt(sym.value || 0),
      size: BigInt(sym.size || 0),
    };
    if (sym.global) globalFuncs.push(entry);
    else localFuncs.push(entry);
  }
  // Ensure public runelle_bytes symbol exists if caller omitted it.
  if (!symbols.some(s => s && s.global && s.name === SYMBOL_NAME)) {
    globalFuncs.push({
      nameOff: strtab.add(SYMBOL_NAME),
      info: 0x12, // STB_GLOBAL | STT_FUNC
      other: 0,
      shndx: SH.TEXT,
      value: 0n,
      size: BigInt(text.length),
    });
  }

  for (const s of localFuncs) symEntries.push(s);
  const firstGlobalSymIdx = symEntries.length;
  for (const s of globalFuncs) symEntries.push(s);

  const strtabBuf = strtab.build();
  const symtabBuf = Buffer.alloc(symEntries.length * 24);
  for (let i = 0; i < symEntries.length; i++) {
    const s = symEntries[i];
    const at = i * 24;
    symtabBuf.writeUInt32LE(s.nameOff, at);
    symtabBuf[at + 4] = s.info;
    symtabBuf[at + 5] = s.other;
    symtabBuf.writeUInt16LE(s.shndx, at + 6);
    symtabBuf.writeBigUInt64LE(s.value, at + 8);
    symtabBuf.writeBigUInt64LE(s.size, at + 16);
  }

  function encodeRela(relocs) {
    const buf = Buffer.alloc(relocs.length * 24);
    for (let i = 0; i < relocs.length; i++) {
      const r = relocs[i];
      const symIdx = SEC_SYM_INDEX[r.target];
      if (symIdx === undefined) throw Error('Unknown relocation target section: ' + r.target);
      const at = i * 24;
      buf.writeBigUInt64LE(BigInt(r.offset), at);
      buf.writeBigUInt64LE((BigInt(symIdx) << 32n) | BigInt(r.type), at + 8);
      buf.writeBigInt64LE(BigInt(r.addend || 0), at + 16);
    }
    return buf;
  }

  const relaInfoBuf = encodeRela(dwarf.relaDebugInfo || []);
  const relaLineBuf = encodeRela(dwarf.relaDebugLine || []);

  // Lay out payload sections after 64-byte ELF header, then 8-byte-aligned SHT.
  let cursor = 64;
  const place = (buf, align) => {
    cursor = alignUp(cursor, align);
    const off = cursor;
    cursor += buf.length;
    return off;
  };

  const offText = place(text, 16);
  const offDebugInfo = place(dwarf.debugInfo, 1);
  const offRelaInfo = place(relaInfoBuf, 8);
  const offDebugAbbrev = place(dwarf.debugAbbrev, 1);
  const offDebugLine = place(dwarf.debugLine, 1);
  const offRelaLine = place(relaLineBuf, 8);
  const offDebugStr = place(dwarf.debugStr, 1);
  const offNoteStack = cursor; // 0-byte .note.GNU-stack
  const offSymtab = place(symtabBuf, 8);
  const offStrtab = place(strtabBuf, 1);
  const offShstrtab = place(shstrtabBuf, 1);
  const shoff = alignUp(cursor, 8);
  const totalSize = shoff + SH_COUNT * 64;

  const obj = Buffer.alloc(totalSize);

  // ELF64 Header (64 bytes)
  obj.write('\x7fELF\x02\x01\x01', 0); // EI_MAG, ELFCLASS64, ELFDATA2LSB, EV_CURRENT
  obj.writeUInt16LE(1, 16);            // e_type = ET_REL
  obj.writeUInt16LE(62, 18);           // e_machine = EM_X86_64
  obj.writeUInt32LE(1, 20);            // e_version = EV_CURRENT
  obj.writeBigUInt64LE(BigInt(shoff), 40); // e_shoff
  obj.writeUInt16LE(64, 52);           // e_ehsize
  obj.writeUInt16LE(64, 58);           // e_shentsize
  obj.writeUInt16LE(SH_COUNT, 60);     // e_shnum
  obj.writeUInt16LE(SH.SHSTRTAB, 62);  // e_shstrndx

  // Copy section payloads
  text.copy(obj, offText);
  dwarf.debugInfo.copy(obj, offDebugInfo);
  relaInfoBuf.copy(obj, offRelaInfo);
  dwarf.debugAbbrev.copy(obj, offDebugAbbrev);
  dwarf.debugLine.copy(obj, offDebugLine);
  relaLineBuf.copy(obj, offRelaLine);
  dwarf.debugStr.copy(obj, offDebugStr);
  symtabBuf.copy(obj, offSymtab);
  strtabBuf.copy(obj, offStrtab);
  shstrtabBuf.copy(obj, offShstrtab);

  function writeShdr(idx, nameOff, type, flags, offset, size, linkIdx, info, align, entsize) {
    const p = shoff + idx * 64;
    obj.writeUInt32LE(nameOff, p);
    obj.writeUInt32LE(type, p + 4);
    obj.writeBigUInt64LE(BigInt(flags), p + 8);
    // sh_addr = 0 (p + 16)
    obj.writeBigUInt64LE(BigInt(offset), p + 24);
    obj.writeBigUInt64LE(BigInt(size), p + 32);
    obj.writeUInt32LE(linkIdx, p + 40);
    obj.writeUInt32LE(info, p + 44);
    obj.writeBigUInt64LE(BigInt(align), p + 48);
    obj.writeBigUInt64LE(BigInt(entsize), p + 56);
  }

  writeShdr(SH.TEXT, shName.text, 1, 6, offText, text.length, 0, 0, 16, 0);
  writeShdr(SH.DEBUG_INFO, shName.debugInfo, 1, 0, offDebugInfo, dwarf.debugInfo.length, 0, 0, 1, 0);
  writeShdr(SH.RELA_DEBUG_INFO, shName.relaDebugInfo, 4, 0x40, offRelaInfo, relaInfoBuf.length, SH.SYMTAB, SH.DEBUG_INFO, 8, 24);
  writeShdr(SH.DEBUG_ABBREV, shName.debugAbbrev, 1, 0, offDebugAbbrev, dwarf.debugAbbrev.length, 0, 0, 1, 0);
  writeShdr(SH.DEBUG_LINE, shName.debugLine, 1, 0, offDebugLine, dwarf.debugLine.length, 0, 0, 1, 0);
  writeShdr(SH.RELA_DEBUG_LINE, shName.relaDebugLine, 4, 0x40, offRelaLine, relaLineBuf.length, SH.SYMTAB, SH.DEBUG_LINE, 8, 24);
  writeShdr(SH.DEBUG_STR, shName.debugStr, 1, 0x30, offDebugStr, dwarf.debugStr.length, 0, 0, 1, 1);
  writeShdr(SH.NOTE_GNU_STACK, shName.noteStack, 1, 0, offNoteStack, 0, 0, 0, 1, 0);
  writeShdr(SH.SYMTAB, shName.symtab, 2, 0, offSymtab, symtabBuf.length, SH.STRTAB, firstGlobalSymIdx, 8, 24);
  writeShdr(SH.STRTAB, shName.strtab, 3, 0, offStrtab, strtabBuf.length, 0, 0, 1, 0);
  writeShdr(SH.SHSTRTAB, shName.shstrtab, 3, 0, offShstrtab, shstrtabBuf.length, 0, 0, 1, 0);

  return obj;
}

// ============================================================================
// Source Span Extractor (Standard + Spell dialects, Modules, Structs, Geis)
// ============================================================================
const SCALAR_OPS = new Map([
  ['add', ['Int', 'Int']],
  ['sub', ['Int', 'Int']],
  ['mul', ['Int', 'Int']],
  ['div', ['Int', 'Int']],
  ['lt', ['Int', 'Int']],
  ['eq', ['Int', 'Int']],
  ['not', ['Bool']],
]);
const BYTES_OPS = new Map([
  ['input', []],
  ['length', ['Bytes']],
  ['byte', ['Bytes', 'Int']],
]);

function normalizeFileTable(entrySource, libSources, fileOpts = {}) {
  const rawEntry = fileOpts.entryFile || 'entry.runelle';
  const absEntry = path.isAbsolute(rawEntry) ? path.normalize(rawEntry) : path.resolve(fileOpts.compDir || process.cwd(), rawEntry);
  const compDir = fileOpts.compDir ? path.resolve(fileOpts.compDir) : path.dirname(absEntry);

  const directories = [];
  const dirMap = new Map();
  function registerDir(absDir) {
    if (absDir === compDir) return 0;
    const rel = path.relative(compDir, absDir);
    const key = (!rel.startsWith('..') && !path.isAbsolute(rel) && rel.length > 0) ? rel : absDir;
    if (dirMap.has(key)) return dirMap.get(key);
    directories.push(key);
    const idx = directories.length; // 1-indexed
    dirMap.set(key, idx);
    return idx;
  }

  const files = [];
  const fileIndexByKey = new Map();
  function registerFile(rawPath) {
    const abs = path.isAbsolute(rawPath) ? path.normalize(rawPath) : path.resolve(compDir, rawPath);
    if (fileIndexByKey.has(abs)) return fileIndexByKey.get(abs);
    const dirIndex = registerDir(path.dirname(abs));
    const name = path.basename(abs);
    files.push({ name, dirIndex, fullPath: abs, mtime: 0, size: 0 });
    const idx = files.length; // 1-indexed
    fileIndexByKey.set(abs, idx);
    return idx;
  }

  const entryFileIndex = registerFile(absEntry);
  const entryName = files[entryFileIndex - 1].name;

  // Map each library's declared module/domain name -> { source, fileIndex, fullPath }.
  const libFiles = Array.isArray(fileOpts.libFiles) ? fileOpts.libFiles : [];
  const libByModuleName = new Map();
  for (let i = 0; i < libSources.length; i++) {
    const src = libSources[i];
    const unit = tokenizePure(src);
    const modName = unit.tokens[1]?.word || ('lib' + i);
    const rawLib = libFiles[i] || (modName + '.runelle');
    const fileIndex = registerFile(rawLib);
    libByModuleName.set(modName, { source: src, fileIndex, fullPath: files[fileIndex - 1].fullPath });
  }

  return { compDir, entryName, entryFileIndex, directories, files, libByModuleName };
}

function evalConstExpr(node) {
  switch (node.kind) {
    case 'const': return node.value;
    case 'not': return 1 - evalConstExpr(node.args[0]);
    case 'if': return evalConstExpr(node.args[0]) ? evalConstExpr(node.args[1]) : evalConstExpr(node.args[2]);
    case 'lt': return Number(evalConstExpr(node.args[0]) < evalConstExpr(node.args[1]));
    case 'eq': return Number(evalConstExpr(node.args[0]) === evalConstExpr(node.args[1]));
    case 'add': return (evalConstExpr(node.args[0]) + evalConstExpr(node.args[1])) | 0;
    case 'sub': return (evalConstExpr(node.args[0]) - evalConstExpr(node.args[1])) | 0;
    case 'mul': return Math.imul(evalConstExpr(node.args[0]), evalConstExpr(node.args[1])) | 0;
    case 'div': return Math.trunc(evalConstExpr(node.args[0]) / evalConstExpr(node.args[1])) | 0;
    default: return 0;
  }
}

function extractSourceMetadata(entrySource, libSources = [], fileOpts = {}) {
  const ft = normalizeFileTable(entrySource, libSources, fileOpts);

  function parseSpannedUnit(rawUnit, owner, resolve) {
    const unitText = owner === null ? entrySource : ft.libByModuleName.get(owner).source;
    const fileIndex = owner === null ? ft.entryFileIndex : ft.libByModuleName.get(owner).fileIndex;
    const tokens = [...positionedTokens(unitText, rawUnit.tokens)];
    let p = 0;
    const peek = () => tokens[p]?.word;
    const curStart = () => tokens[p]?.start || { line: 1, column: 1 };
    const spanAt = idx => {
      const s = tokens[idx]?.start || { line: 1, column: 1 };
      return { fileIndex, line: s.line, column: s.column };
    };
    const library = owner !== null;
    const themed = peek() === (library ? 'domain' : 'system');
    const aliases = new Map([
      ['art', 'fn'], ['form', 'struct'], ['element', 'enum'],
      ['access', 'import'], ['rune', 'const'], ['grant', 'impl'],
    ]);
    const keyword = () => (themed && aliases.get(peek())) || peek();
    const take = word => {
      if (peek() !== word) throw Error(`Source span parser expected '${word}', saw '${peek()}'`);
      p++;
    };

    const functions = new Map();
    const exposed = new Map();
    const constants = new Map();
    const data = new Map();

    // Unit header
    if (library) {
      p++; // module | domain
      p++; // name
    } else {
      p++; // program | system
      if (peek() === 'input' && tokens[p + 1]?.word === 'Bytes') p += 2;
    }

    // Imports / access
    while (keyword() === 'import') {
      const atLine = curStart().line;
      p++; // import | access
      const from = tokens[p++].word;
      take('.');
      const key = tokens[p++].word;
      functions.set(key, resolve(from, key, atLine));
    }

    // Helper: parse expression with exact per-node source spans
    function expr(params) {
      let base = primary(params);
      while (peek() === '.') {
        p++;
        const fieldIdx = p;
        const fieldName = tokens[p++].word;
        const def = data.get(base.type);
        const field = def.members.get(fieldName);
        base = {
          kind: 'field',
          type: field.type,
          index: field.index,
          args: [base],
          span: spanAt(fieldIdx),
        };
      }
      return base;
    }

    function list(read) {
      take('(');
      const items = [];
      if (peek() !== ')') {
        for (;;) {
          items.push(read());
          if (peek() !== ',') break;
          take(',');
        }
      }
      take(')');
      return items;
    }

    function primary(params) {
      const next = () => expr(params);
      const explicitCall = themed && peek() === 'invoke' &&
        /^[A-Za-z_]\w*$/.test(tokens[p + 1]?.word ?? '') &&
        ['(', '<'].includes(tokens[p + 2]?.word);
      if (explicitCall) p++;
      else if (themed && peek() === 'generate') p++;

      const tokIdx = p;
      const word = peek();
      const sp = spanAt(tokIdx);

      if (constants.has(word)) {
        p++;
        const c = constants.get(word);
        return { kind: 'const', type: c.type, value: c.value, span: sp };
      }
      if (word === 'true' || word === 'false') {
        p++;
        return { kind: 'const', type: 'Bool', value: Number(word === 'true'), span: sp };
      }
      if (word === '-' || /^\d+$/.test(word)) {
        if (word === '-') p++;
        const val = Number(tokens[p++].word) * (word === '-' ? -1 : 1);
        return { kind: 'const', type: 'Int', value: val | 0, span: sp };
      }
      if (!library && BYTES_OPS.has(word)) {
        p++;
        const args = list(next);
        return { kind: word, type: word === 'input' ? 'Bytes' : 'Int', args, span: sp };
      }
      if (data.has(word)) {
        p++;
        const args = list(next);
        return { kind: 'construct', type: word, args, span: sp };
      }
      if (word === 'if') {
        p++;
        const cond = next();
        take('{'); const yes = next(); take('}');
        take('else'); take('{'); const no = next(); take('}');
        return { kind: 'if', type: yes.type, args: [cond, yes, no], span: sp };
      }
      if (word === 'repeat') {
        p++;
        take('(');
        const count = next(); take(',');
        const seed = next(); take(',');
        const calleeName = tokens[p++].word;
        take(')');
        const fn = functions.get(calleeName);
        return { kind: 'repeat', type: seed.type, args: [count, seed], fn, span: sp };
      }
      p++; // op or identifier
      if (params.has(word) && peek() !== '(') {
        const b = params.get(word);
        return { kind: 'param', type: b.type, index: b.index, span: sp };
      }
      const fn = functions.get(word);
      const args = list(next);
      if (fn) {
        return { kind: 'call', type: fn.returnType, args, fn, span: sp };
      }
      const retType = ['lt', 'eq', 'not'].includes(word) ? 'Bool' : 'Int';
      return { kind: word, type: retType, args, span: sp };
    }

    // Constants / runes (two-pass for forward references)
    if (keyword() === 'const') {
      const pending = [];
      while (keyword() === 'const') {
        p++; // const | rune
        const name = tokens[p++].word;
        take(':');
        const ctype = tokens[p++].word;
        take('=');
        const start = p;
        while (peek() && peek() !== ';') p++;
        const end = p;
        take(';');
        const entry = { name, type: ctype, start, end, value: 0, done: false };
        constants.set(name, entry);
        pending.push(entry);
      }
      const resume = p;
      const evalOne = c => {
        if (c.done) return c.value;
        const saved = p;
        p = c.start;
        // Parse constant body (recursive lookup resolves referenced constants lazily)
        const parseConst = () => {
          const w = peek();
          if (constants.has(w)) {
            p++;
            const dep = constants.get(w);
            return { kind: 'const', type: dep.type, value: evalOne(dep) };
          }
          if (w === 'true' || w === 'false') { p++; return { kind: 'const', type: 'Bool', value: Number(w === 'true') }; }
          if (w === '-' || /^\d+$/.test(w)) {
            if (w === '-') p++;
            const v = Number(tokens[p++].word) * (w === '-' ? -1 : 1);
            return { kind: 'const', type: 'Int', value: v | 0 };
          }
          if (w === 'if') {
            p++;
            const cond = parseConst();
            take('{'); const yes = parseConst(); take('}');
            take('else'); take('{'); const no = parseConst(); take('}');
            return { kind: 'if', type: yes.type, args: [cond, yes, no] };
          }
          const op = tokens[p++].word;
          const args = list(parseConst);
          return { kind: op, args };
        };
        const tree = parseConst();
        c.value = evalConstExpr(tree);
        c.done = true;
        p = saved;
        return c.value;
      };
      for (const c of pending) evalOne(c);
      p = resume;
    }

    // Flat struct / form declarations
    while (keyword() === 'struct') {
      p++; // struct | form
      const name = tokens[p++].word;
      const members = new Map();
      const fields = [];
      list(() => {
        const fname = tokens[p++].word;
        take(':');
        const ftype = tokens[p++].word;
        members.set(fname, { index: members.size, type: ftype });
        fields.push({ name: fname, type: ftype });
      });
      data.set(name, { kind: 'struct', members, fields });
    }

    // Function / art declarations
    while (keyword() === 'fn' || (library && peek() === 'export')) {
      const visible = peek() === 'export';
      if (visible) p++;
      const kwIdx = p;
      p++; // fn | art
      const nameIdx = p;
      const name = tokens[p++].word;
      const declSpan = spanAt(nameIdx);
      const paramMap = new Map();
      const paramList = [];
      list(() => {
        const pidx = p;
        const pname = tokens[p++].word;
        take(':');
        const ptype = tokens[p++].word;
        const pspan = spanAt(pidx);
        paramMap.set(pname, { index: paramMap.size, type: ptype });
        paramList.push({ name: pname, type: ptype, span: pspan });
      });
      take('->');
      const returnType = tokens[p++].word;
      const preKw = themed ? 'geis' : 'requires';
      if (peek() === preKw || peek() === 'ensures') {
        const postMap = new Map(paramMap);
        postMap.set('result', { index: paramMap.size, type: returnType });
        for (const [ck, scope] of [[preKw, paramMap], ['ensures', postMap]]) {
          while (peek() === ck) {
            p++;
            expr(scope);
          }
        }
      }
      take('{');
      const retIdx = p;
      take('return');
      const body = expr(paramMap);
      take('}');

      const fnObj = {
        name,
        moduleName: owner,
        fileIndex,
        isExport: visible,
        isEntry: false,
        declSpan,
        kwSpan: spanAt(kwIdx),
        bodySpan: body.span || spanAt(retIdx),
        params: paramList,
        returnType,
        data,
        body,
      };
      functions.set(name, fnObj);
      if (visible) exposed.set(name, fnObj);
    }

    if (library) {
      return { functions, exposed };
    }
    const retIdx = p;
    take('return');
    const root = expr(new Map());
    return {
      functions,
      root,
      data,
      entrySpan: root.span || spanAt(retIdx),
      fileIndex,
    };
  }

  const entryUnit = link(entrySource, libSources, parseSpannedUnit);

  // Exact same deterministic DFS post-order walk as bytes-linker.js!
  const seen = new Set();
  const orderedFunctions = [];
  function walk(n) {
    if ((n.kind === 'call' || n.kind === 'repeat') && n.fn && !seen.has(n.fn)) {
      seen.add(n.fn);
      walk(n.fn.body);
      orderedFunctions.push(n.fn);
    }
    for (const arg of n.args || []) walk(arg);
  }
  walk(entryUnit.root);

  // Assign unique, clean ELF symbol / DWARF names (never colliding with C `main` or `runelle_bytes`).
  const usedNames = new Set([SYMBOL_NAME, 'main', 'runelle_entry']);
  const nameCounts = new Map();
  for (const fn of orderedFunctions) {
    nameCounts.set(fn.name, (nameCounts.get(fn.name) || 0) + 1);
  }
  for (const fn of orderedFunctions) {
    let sym = fn.name;
    if (nameCounts.get(fn.name) > 1 || usedNames.has(sym)) {
      sym = (fn.moduleName ? fn.moduleName + '__' : 'entry__') + fn.name;
      let k = 2;
      while (usedNames.has(sym)) sym = `${fn.moduleName || 'entry'}__${fn.name}_${k++}`;
    }
    usedNames.add(sym);
    fn.symbolName = sym;
  }

  const entryFrameMeta = {
    name: 'runelle_entry',
    symbolName: 'runelle_entry',
    moduleName: null,
    fileIndex: entryUnit.fileIndex,
    isExport: false,
    isEntry: true,
    declSpan: entryUnit.entrySpan,
    bodySpan: entryUnit.entrySpan,
    params: [],
    returnType: entryUnit.root.type,
    data: entryUnit.data,
    body: entryUnit.root,
  };

  return {
    compDir: ft.compDir,
    entryName: ft.entryName,
    entryFileIndex: ft.entryFileIndex,
    directories: ft.directories,
    files: ft.files,
    orderedFunctions,
    entryFrameMeta,
    allFrames: [...orderedFunctions, entryFrameMeta],
  };
}

// ============================================================================
// Source Span Attachment (Lockstep walk over scalar or struct-SROA plan)
// ============================================================================
function flattenParamsForFrame(fnMeta) {
  const flat = [];
  for (const p of fnMeta.params) {
    if (p.type === 'Int' || p.type === 'Bool') {
      flat.push({
        name: p.name,
        type: p.type,
        declFile: p.span.fileIndex,
        declLine: p.span.line,
        declColumn: p.span.column,
      });
    } else if (fnMeta.data && fnMeta.data.has(p.type)) {
      const def = fnMeta.data.get(p.type);
      for (const f of def.fields) {
        flat.push({
          name: `${p.name}_${f.name}`,
          type: f.type,
          declFile: p.span.fileIndex,
          declLine: p.span.line,
          declColumn: p.span.column,
        });
      }
    } else {
      flat.push({
        name: p.name,
        type: 'Int',
        declFile: p.span.fileIndex,
        declLine: p.span.line,
        declColumn: p.span.column,
      });
    }
  }
  return flat;
}

function attachSpansToBlock(block, astRoot, isSroa, fnData) {
  const steps = block.steps;
  let cursor = 0;

  function assignNext(span, expectedOp) {
    if (cursor < steps.length) {
      if (!expectedOp || steps[cursor].op === expectedOp) {
        steps[cursor].span = span;
        cursor++;
        return steps[cursor - 1];
      }
    }
    return null;
  }

  function walkNode(n) {
    if (!n) return;
    const sp = n.span;
    if (n.kind === 'const') {
      assignNext(sp, 'const');
      return;
    }
    if (n.kind === 'input') {
      assignNext(sp, 'input');
      return;
    }
    if (n.kind === 'param') {
      if (isSroa && n.type !== 'Int' && n.type !== 'Bool' && fnData && fnData.has(n.type)) {
        const count = fnData.get(n.type).fields.length;
        assignNext(sp, 'charge');
        for (let j = 0; j < count; j++) assignNext(sp, 'param');
      } else {
        assignNext(sp, 'param');
      }
      return;
    }
    if (isSroa && n.kind === 'construct') {
      assignNext(sp, 'charge');
      for (const arg of n.args || []) walkNode(arg);
      return;
    }
    if (isSroa && n.kind === 'field') {
      assignNext(sp, 'charge');
      const recv = n.args[0];
      if (recv.kind === 'param') {
        assignNext(sp, 'param');
      } else {
        walkNode(recv);
      }
      return;
    }

    // All remaining ops emit a pre-order `charge(1)` before evaluating children.
    assignNext(sp, 'charge');
    if (n.kind === 'if') {
      walkNode(n.args[0]);
      const ifStep = assignNext(sp, 'if');
      if (ifStep) {
        attachSpansToBlock(ifStep.yes, n.args[1], isSroa, fnData);
        attachSpansToBlock(ifStep.no, n.args[2], isSroa, fnData);
      }
      return;
    }
    for (const arg of n.args || []) walkNode(arg);
    assignNext(sp, n.kind);
  }

  walkNode(astRoot);

  // Fill any remaining unspanned steps (defensive fallback) with astRoot.span.
  const fallback = astRoot?.span;
  if (fallback) {
    for (const s of steps) {
      if (!s.span) s.span = fallback;
    }
  }
}

function attachSourceSpans(plan, entrySource, libSources = [], fileOpts = {}) {
  const sourceMeta = extractSourceMetadata(entrySource, libSources, fileOpts);
  if (sourceMeta.allFrames.length !== plan.frames.length) {
    throw Error(
      `Source metadata frame count (${sourceMeta.allFrames.length}) does not match plan (${plan.frames.length})`
    );
  }
  const isSroa = Boolean(plan.sroa);
  for (let i = 0; i < plan.frames.length; i++) {
    const frame = plan.frames[i];
    const fnMeta = sourceMeta.allFrames[i];
    frame.debug = {
      frameId: i,
      name: fnMeta.name,
      symbolName: fnMeta.symbolName,
      moduleName: fnMeta.moduleName,
      isEntry: fnMeta.isEntry,
      isExport: fnMeta.isExport,
      declFile: fnMeta.declSpan.fileIndex,
      declLine: fnMeta.declSpan.line,
      declColumn: fnMeta.declSpan.column,
      bodySpan: fnMeta.bodySpan,
      params: flattenParamsForFrame(fnMeta),
      returnType: fnMeta.returnType,
    };
    attachSpansToBlock(frame.body, fnMeta.body, isSroa, fnMeta.data);
  }
  return sourceMeta;
}

// ============================================================================
// Line & Frame Collector (shared between `linux-x64.js` and `linux-x64-opt-v3.js`)
// ============================================================================
function createLineCollector(sourceMeta, frames) {
  const rows = [];
  const frameRanges = new Map();
  let trampoline = null;

  function addRow(pcOffset, span, prologueEnd = false) {
    if (!span || !Number.isInteger(pcOffset) || pcOffset < 0) return;
    rows.push({
      pcOffset,
      fileIndex: span.fileIndex,
      line: span.line,
      column: span.column,
      prologueEnd: Boolean(prologueEnd),
    });
  }

  function startTrampoline(pcOffset) {
    const sp = sourceMeta.entryFrameMeta.bodySpan;
    trampoline = { startOff: pcOffset, prologueEndOff: pcOffset, endOff: pcOffset, inlinedEntry: false };
    addRow(pcOffset, sp, false);
  }

  function trampolinePrologueEnd(pcOffset, inlinedEntry = false) {
    const sp = sourceMeta.entryFrameMeta.bodySpan;
    if (!trampoline) trampoline = { startOff: 0, prologueEndOff: pcOffset, endOff: pcOffset, inlinedEntry };
    trampoline.prologueEndOff = pcOffset;
    trampoline.inlinedEntry = Boolean(inlinedEntry);
    addRow(pcOffset, sp, true);
  }

  function endTrampoline(pcOffset) {
    if (trampoline) trampoline.endOff = pcOffset;
  }

  function startFrame(frameId, pcOffset) {
    const meta = frames[frameId]?.debug;
    const entry = {
      frameId,
      startOff: pcOffset,
      prologueEndOff: pcOffset,
      endOff: pcOffset,
      paramLocations: null,
    };
    frameRanges.set(frameId, entry);
    if (meta) {
      addRow(pcOffset, { fileIndex: meta.declFile, line: meta.declLine, column: meta.declColumn }, false);
    }
  }

  function framePrologueEnd(frameId, pcOffset, paramLocations = null) {
    const entry = frameRanges.get(frameId);
    if (entry) {
      entry.prologueEndOff = pcOffset;
      if (paramLocations) entry.paramLocations = paramLocations;
    }
    const meta = frames[frameId]?.debug;
    if (meta) {
      addRow(pcOffset, meta.bodySpan, true);
    }
  }

  function recordStep(pcOffset, span) {
    addRow(pcOffset, span, false);
  }

  function endFrame(frameId, pcOffset) {
    const entry = frameRanges.get(frameId);
    if (entry) entry.endOff = pcOffset;
  }

  function buildDebugModel(textLength) {
    const symbols = [];
    const subprograms = [];
    const abstractSubprograms = [];
    const entryMeta = frames[frames.length - 1]?.debug;

    // Public entry symbol `runelle_bytes`
    const trampStart = trampoline ? trampoline.startOff : 0;
    const trampEnd = trampoline && trampoline.endOff > trampStart ? trampoline.endOff : textLength;
    symbols.push({
      name: SYMBOL_NAME,
      value: trampStart,
      size: trampEnd - trampStart,
      global: true,
    });
    subprograms.push({
      name: SYMBOL_NAME,
      declFile: entryMeta ? entryMeta.declFile : 1,
      declLine: entryMeta ? entryMeta.declLine : 1,
      declColumn: entryMeta ? entryMeta.declColumn : 1,
      returnType: entryMeta ? entryMeta.returnType : 'Int',
      external: true,
      lowPc: trampStart,
      highPc: trampEnd,
      params: [
        {
          name: 'fuel',
          type: 'Int',
          declFile: entryMeta ? entryMeta.declFile : 1,
          declLine: entryMeta ? entryMeta.declLine : 1,
          declColumn: entryMeta ? entryMeta.declColumn : 1,
          location: { kind: 'reg', reg: 'edi' },
        },
      ],
    });

    // Emitted internal Runelle functions (including `runelle_entry` when not inlined)
    for (let id = 0; id < frames.length; id++) {
      const range = frameRanges.get(id);
      const meta = frames[id]?.debug;
      if (!meta) continue;
      if (!range || range.endOff <= range.startOff) {
        // Function was inlined / eliminated by opt-v3; record abstract DIE for completeness.
        abstractSubprograms.push({
          id,
          name: meta.symbolName,
          declFile: meta.declFile,
          declLine: meta.declLine,
          declColumn: meta.declColumn,
          returnType: meta.returnType,
          params: meta.params,
        });
        continue;
      }

      symbols.push({
        name: meta.symbolName,
        value: range.startOff,
        size: range.endOff - range.startOff,
        global: false,
      });

      const params = meta.params.map((p, idx) => {
        let location;
        if (range.paramLocations && range.paramLocations[idx]) {
          location = range.paramLocations[idx];
        } else {
          // Base stack ABI: parameter `idx` is at [rbp + 16 + 8 * idx].
          location = { kind: 'fbreg', offset: 16 + 8 * idx };
        }
        return { ...p, location };
      });

      subprograms.push({
        name: meta.symbolName,
        declFile: meta.declFile,
        declLine: meta.declLine,
        declColumn: meta.declColumn,
        returnType: meta.returnType,
        external: false,
        lowPc: range.startOff,
        highPc: range.endOff,
        params,
      });
    }

    return {
      producer: PRODUCER,
      compDir: sourceMeta.compDir,
      entryName: sourceMeta.entryName,
      directories: sourceMeta.directories,
      files: sourceMeta.files,
      textLength,
      rows,
      symbols,
      subprograms,
      abstractSubprograms,
    };
  }

  return {
    startTrampoline,
    trampolinePrologueEnd,
    endTrampoline,
    startFrame,
    framePrologueEnd,
    recordStep,
    endFrame,
    addRow,
    buildDebugModel,
  };
}

// ============================================================================
// High-Level Compile Entry Point (supports `base` and `opt-v3`/`opt-v4`)
// ============================================================================
function compileLinuxModuleBytesWithDwarf(entrySource, libSources = [], options = {}) {
  const opt = options.opt || 'base';
  if (opt !== 'base' && opt !== 'v3') {
    throw Error(`DWARF --debug is supported for --opt base and --opt v3 (got: ${opt})`);
  }
  const profileOpt = options.profile !== undefined ? { profile: options.profile } : undefined;
  const limits = resolveLimits(profileOpt);
  const maxText = limits === EXTENDED_LIMITS ? MAX_TEXT_EXTENDED : MAX_TEXT;

  const plan = lowerModuleBytes(entrySource, libSources, profileOpt);
  const sourceMeta = attachSourceSpans(plan, entrySource, libSources, {
    entryFile: options.entryFile,
    libFiles: options.libFiles,
    compDir: options.compDir,
  });

  const collector = createLineCollector(sourceMeta, plan.frames);
  let encoded;
  if (opt === 'base') {
    encoded = encodeLinuxX64(plan.frames, profileOpt, collector);
  } else {
    const { encodeLinuxX64OptV3 } = require('./linux-x64-opt-v3');
    const v3Opts = { ...(options.optOpts || {}) };
    if (profileOpt) v3Opts.profile = profileOpt.profile;
    encoded = encodeLinuxX64OptV3(plan.frames, v3Opts, collector);
  }

  const debugModel = collector.buildDebugModel(encoded.text.length);
  const dwarf = buildDwarfSections(debugModel);
  const object = buildElf64WithDwarf({
    text: encoded.text,
    symbols: debugModel.symbols,
    dwarf,
    maxText,
  });

  return {
    type: encoded.type,
    text: encoded.text,
    codeEnd: encoded.codeEnd ?? encoded.text.length,
    object,
    plan,
    dwarf,
    symbols: debugModel.symbols,
    subprograms: debugModel.subprograms,
    files: sourceMeta.files,
    directories: sourceMeta.directories,
    compDir: sourceMeta.compDir,
    lineRows: dwarf.lineRows,
  };
}

module.exports = {
  DWARF_VERSION,
  PRODUCER,
  DW_TAG,
  DW_CHILDREN,
  DW_AT,
  DW_FORM,
  DW_ATE,
  DW_LANG,
  DW_INL,
  DW_LNS,
  DW_LNE,
  DW_OP,
  X64_DWARF_REG,
  R_X86_64_64,
  R_X86_64_32,
  ABBREV,
  encodeULEB128,
  encodeSLEB128,
  decodeULEB128,
  decodeSLEB128,
  createStringTable,
  buildDebugAbbrev,
  buildDebugLine,
  buildDebugInfo,
  buildDwarfSections,
  buildElf64WithDwarf,
  extractSourceMetadata,
  attachSourceSpans,
  createLineCollector,
  compileLinuxModuleBytesWithDwarf,
};
