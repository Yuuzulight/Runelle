'use strict';

// Native DWARF v4 object & binary inspection bridge for Runelle's debugger.
// Pure-add module under tools/debugger/ with zero external npm dependencies.
//
// Exports:
//   - inspectDwarfObject(target, options)
//   - resolveNativeAddress(target, address, options)
//   - runGdbBatchSummary(binaryPath, options)

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  DW_TAG,
  DW_AT,
  DW_FORM,
  DW_LNS,
  DW_LNE,
  R_X86_64_64,
  R_X86_64_32,
  decodeULEB128,
  decodeSLEB128,
} = require('../../compiler/experimental/module-bytes/dwarf-x64');

const ELF_TYPES = { 1: 'REL', 2: 'EXEC', 3: 'DYN', 4: 'CORE' };
const SYM_BINDS = { 0: 'LOCAL', 1: 'GLOBAL', 2: 'WEAK' };
const SYM_TYPES = { 0: 'NOTYPE', 1: 'OBJECT', 2: 'FUNC', 3: 'SECTION', 4: 'FILE' };

function readCString(buf, offset) {
  if (offset < 0 || offset >= buf.length) return '';
  let end = offset;
  while (end < buf.length && buf[end] !== 0) end++;
  return buf.toString('utf8', offset, end);
}

function parseElf64(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 64) {
    throw Error('Not a valid ELF64 binary (too short)');
  }
  if (buf[0] !== 0x7f || buf[1] !== 0x45 || buf[2] !== 0x4c || buf[3] !== 0x46) {
    throw Error('Invalid ELF magic');
  }
  if (buf[4] !== 2 || buf[5] !== 1) {
    throw Error('Expected 64-bit little-endian ELF');
  }
  const eType = buf.readUInt16LE(16);
  const eMachine = buf.readUInt16LE(18);
  const ePhoff = Number(buf.readBigUInt64LE(32));
  const eShoff = Number(buf.readBigUInt64LE(40));
  const ePhentsize = buf.readUInt16LE(54);
  const ePhnum = buf.readUInt16LE(56);
  const eShentsize = buf.readUInt16LE(58);
  const eShnum = buf.readUInt16LE(60);
  const eShstrndx = buf.readUInt16LE(62);

  // Program headers (for PT_GNU_STACK on linked executables)
  const programHeaders = [];
  for (let i = 0; i < ePhnum; i++) {
    const p = ePhoff + i * ePhentsize;
    if (p + 56 > buf.length) break;
    programHeaders.push({
      type: buf.readUInt32LE(p),
      flags: buf.readUInt32LE(p + 4),
      offset: Number(buf.readBigUInt64LE(p + 8)),
      vaddr: Number(buf.readBigUInt64LE(p + 16)),
      filesz: Number(buf.readBigUInt64LE(p + 32)),
      memsz: Number(buf.readBigUInt64LE(p + 40)),
    });
  }

  // Section headers
  const rawSections = [];
  for (let i = 0; i < eShnum; i++) {
    const p = eShoff + i * eShentsize;
    if (p + 64 > buf.length) throw Error('Truncated ELF64 section header table');
    rawSections.push({
      index: i,
      nameOff: buf.readUInt32LE(p),
      type: buf.readUInt32LE(p + 4),
      flags: Number(buf.readBigUInt64LE(p + 8)),
      addr: Number(buf.readBigUInt64LE(p + 16)),
      offset: Number(buf.readBigUInt64LE(p + 24)),
      size: Number(buf.readBigUInt64LE(p + 32)),
      link: buf.readUInt32LE(p + 40),
      info: buf.readUInt32LE(p + 44),
      align: Number(buf.readBigUInt64LE(p + 48)),
      entsize: Number(buf.readBigUInt64LE(p + 56)),
    });
  }

  const shstr = rawSections[eShstrndx];
  const shstrBuf = shstr ? buf.subarray(shstr.offset, shstr.offset + shstr.size) : Buffer.alloc(0);
  const sections = rawSections.map(s => ({
    ...s,
    name: readCString(shstrBuf, s.nameOff),
  }));
  const sectionByName = new Map(sections.map(s => [s.name, s]));
  const sectionData = sec => (sec && sec.type !== 8 ? buf.subarray(sec.offset, sec.offset + sec.size) : Buffer.alloc(0));

  // Parse .symtab
  const symtabSec = sectionByName.get('.symtab');
  const symbols = [];
  if (symtabSec && symtabSec.entsize >= 24) {
    const strSec = sections[symtabSec.link];
    const strBuf = sectionData(strSec);
    const symBuf = sectionData(symtabSec);
    const count = Math.floor(symBuf.length / symtabSec.entsize);
    for (let i = 0; i < count; i++) {
      const at = i * symtabSec.entsize;
      const nameOff = symBuf.readUInt32LE(at);
      const info = symBuf[at + 4];
      const shndx = symBuf.readUInt16LE(at + 6);
      const value = Number(symBuf.readBigUInt64LE(at + 8));
      const size = Number(symBuf.readBigUInt64LE(at + 16));
      const bindCode = info >> 4;
      const typeCode = info & 0x0f;
      symbols.push({
        index: i,
        name: readCString(strBuf, nameOff),
        bind: SYM_BINDS[bindCode] || String(bindCode),
        type: SYM_TYPES[typeCode] || String(typeCode),
        shndx,
        value,
        size,
        isFunc: typeCode === 2,
        isGlobal: bindCode === 1,
        isLocal: bindCode === 0,
      });
    }
  }

  function parseRelaSection(secName) {
    const sec = sectionByName.get(secName);
    if (!sec || sec.type !== 4 || sec.entsize < 24) return [];
    const data = sectionData(sec);
    const out = [];
    const count = Math.floor(data.length / sec.entsize);
    for (let i = 0; i < count; i++) {
      const at = i * sec.entsize;
      const offset = Number(data.readBigUInt64LE(at));
      const rInfo = data.readBigUInt64LE(at + 8);
      const addend = Number(data.readBigInt64LE(at + 16));
      out.push({
        offset,
        symIndex: Number(rInfo >> 32n),
        type: Number(rInfo & 0xffffffffn),
        addend,
      });
    }
    return out;
  }

  // Non-executable stack check: PT_GNU_STACK (0x6474e551) RW (flags=6, no X bit=1) or .note.GNU-stack flags=0.
  const ptGnuStack = programHeaders.find(ph => ph.type === 0x6474e551);
  const noteGnuStack = sectionByName.get('.note.GNU-stack');
  const hasNonExecStack = ptGnuStack
    ? (ptGnuStack.flags & 1) === 0
    : Boolean(noteGnuStack && (noteGnuStack.flags & 4) === 0);

  return {
    elfType: ELF_TYPES[eType] || String(eType),
    machine: eMachine,
    sections,
    sectionByName,
    sectionData,
    symbols,
    parseRelaSection,
    hasNonExecStack,
  };
}

function applySectionRelocs(rawBuf, relocs) {
  if (!relocs || relocs.length === 0) return rawBuf;
  const patched = Buffer.from(rawBuf);
  for (const r of relocs) {
    if (r.type === R_X86_64_64 && r.offset + 8 <= patched.length) {
      patched.writeBigInt64LE(BigInt(r.addend), r.offset);
    } else if (r.type === R_X86_64_32 && r.offset + 4 <= patched.length) {
      patched.writeUInt32LE(r.addend >>> 0, r.offset);
    }
  }
  return patched;
}

function parseAbbrevTable(abbrevBuf, tableOffset) {
  const table = new Map();
  let pos = tableOffset;
  while (pos < abbrevBuf.length) {
    const codeDec = decodeULEB128(abbrevBuf, pos);
    pos = codeDec.nextOffset;
    if (codeDec.value === 0) break;
    const tagDec = decodeULEB128(abbrevBuf, pos);
    pos = tagDec.nextOffset;
    const hasChildren = abbrevBuf[pos++] !== 0;
    const attrs = [];
    for (;;) {
      const aDec = decodeULEB128(abbrevBuf, pos);
      pos = aDec.nextOffset;
      const fDec = decodeULEB128(abbrevBuf, pos);
      pos = fDec.nextOffset;
      if (aDec.value === 0 && fDec.value === 0) break;
      attrs.push({ attr: aDec.value, form: fDec.value });
    }
    table.set(codeDec.value, { code: codeDec.value, tag: tagDec.value, hasChildren, attrs });
  }
  return table;
}

function skipOrReadForm(buf, pos, form, addrSize, debugStrBuf, cuStart) {
  switch (form) {
    case DW_FORM.addr: {
      const val = addrSize === 8 ? Number(buf.readBigUInt64LE(pos)) : buf.readUInt32LE(pos);
      return { value: val, nextPos: pos + addrSize };
    }
    case 0x03: { // DW_FORM_block2
      const len = buf.readUInt16LE(pos);
      return { value: buf.subarray(pos + 2, pos + 2 + len), nextPos: pos + 2 + len };
    }
    case 0x04: { // DW_FORM_block4
      const len = buf.readUInt32LE(pos);
      return { value: buf.subarray(pos + 4, pos + 4 + len), nextPos: pos + 4 + len };
    }
    case DW_FORM.data2:
      return { value: buf.readUInt16LE(pos), nextPos: pos + 2 };
    case DW_FORM.data4:
    case DW_FORM.sec_offset:
    case 0x10: // DW_FORM_ref_addr (32-bit DWARF)
      return { value: buf.readUInt32LE(pos), nextPos: pos + 4 };
    case 0x07: // DW_FORM_data8
    case 0x14: // DW_FORM_ref8
    case 0x20: // DW_FORM_ref_sig8
      return { value: Number(buf.readBigUInt64LE(pos)), nextPos: pos + 8 };
    case DW_FORM.string: {
      const s = readCString(buf, pos);
      return { value: s, nextPos: pos + Buffer.byteLength(s, 'utf8') + 1 };
    }
    case 0x09: // DW_FORM_block
    case DW_FORM.exprloc: {
      const lenDec = decodeULEB128(buf, pos);
      const start = lenDec.nextOffset;
      return { value: buf.subarray(start, start + lenDec.value), nextPos: start + lenDec.value };
    }
    case 0x0a: { // DW_FORM_block1
      const len = buf[pos];
      return { value: buf.subarray(pos + 1, pos + 1 + len), nextPos: pos + 1 + len };
    }
    case DW_FORM.data1:
    case DW_FORM.flag:
    case 0x11: // DW_FORM_ref1
      return { value: buf[pos], nextPos: pos + 1 };
    case 0x0d: { // DW_FORM_sdata
      const d = decodeSLEB128(buf, pos);
      return { value: d.value, nextPos: d.nextOffset };
    }
    case DW_FORM.strp:
    case 0x1f: { // DW_FORM_line_strp
      const off = buf.readUInt32LE(pos);
      return { value: readCString(debugStrBuf, off), nextPos: pos + 4 };
    }
    case DW_FORM.udata:
    case 0x15: { // DW_FORM_ref_udata
      const d = decodeULEB128(buf, pos);
      return { value: d.value, nextPos: d.nextOffset };
    }
    case 0x12: // DW_FORM_ref2
      return { value: cuStart + buf.readUInt16LE(pos), nextPos: pos + 2 };
    case DW_FORM.ref4:
      return { value: cuStart + buf.readUInt32LE(pos), nextPos: pos + 4 };
    case DW_FORM.flag_present:
      return { value: true, nextPos: pos };
    case 0x16: { // DW_FORM_indirect
      const fDec = decodeULEB128(buf, pos);
      return skipOrReadForm(buf, fDec.nextOffset, fDec.value, addrSize, debugStrBuf, cuStart);
    }
    case 0x21: // DW_FORM_implicit_const (DWARF v5)
      return { value: 0, nextPos: pos };
    default:
      throw Error('Unsupported DWARF form: 0x' + form.toString(16));
  }
}

function parseDebugInfo(infoBuf, abbrevBuf, debugStrBuf) {
  const units = [];
  let pos = 0;
  while (pos + 11 <= infoBuf.length) {
    const cuStart = pos;
    const unitLen = infoBuf.readUInt32LE(pos);
    if (unitLen === 0 || unitLen === 0xffffffff) break;
    const cuEnd = cuStart + 4 + unitLen;
    if (cuEnd > infoBuf.length) break;
    const version = infoBuf.readUInt16LE(pos + 4);
    if (version !== 4) {
      // Skip non-v4 CUs (e.g. GCC DWARF v5 CUs from a linked C driver).
      pos = cuEnd;
      continue;
    }
    const abbrevOff = infoBuf.readUInt32LE(pos + 6);
    const addrSize = infoBuf[pos + 10];
    const abbrevs = parseAbbrevTable(abbrevBuf, abbrevOff);

    const cu = {
      version,
      addressSize: addrSize,
      offset: cuStart,
      producer: null,
      name: null,
      compDir: null,
      lowPc: null,
      highPc: null,
      stmtList: null,
      baseTypes: [],
      subprograms: [],
    };
    const baseTypeByOff = new Map();
    const stack = [];
    let curSubprogram = null;
    let p = pos + 11;

    while (p < cuEnd) {
      const dieOff = p;
      const codeDec = decodeULEB128(infoBuf, p);
      p = codeDec.nextOffset;
      if (codeDec.value === 0) {
        const closed = stack.pop();
        if (closed && closed.tag === DW_TAG.subprogram) curSubprogram = null;
        continue;
      }
      const abbrev = abbrevs.get(codeDec.value);
      if (!abbrev) break;

      const attrs = new Map();
      const forms = new Map();
      for (const a of abbrev.attrs) {
        const r = skipOrReadForm(infoBuf, p, a.form, addrSize, debugStrBuf, cuStart);
        attrs.set(a.attr, r.value);
        forms.set(a.attr, a.form);
        p = r.nextPos;
      }

      if (abbrev.tag === DW_TAG.compile_unit) {
        cu.producer = attrs.get(DW_AT.producer) ?? null;
        cu.name = attrs.get(DW_AT.name) ?? null;
        cu.compDir = attrs.get(DW_AT.comp_dir) ?? null;
        cu.lowPc = attrs.get(DW_AT.low_pc) ?? null;
        const hp = attrs.get(DW_AT.high_pc);
        if (hp !== undefined) {
          cu.highPc = forms.get(DW_AT.high_pc) === DW_FORM.addr ? hp : (cu.lowPc ?? 0) + hp;
        }
        cu.stmtList = attrs.get(DW_AT.stmt_list) ?? null;
      } else if (abbrev.tag === DW_TAG.base_type) {
        const bt = {
          offset: dieOff,
          name: attrs.get(DW_AT.name) || 'Int',
          encoding: attrs.get(DW_AT.encoding) ?? null,
          byteSize: attrs.get(DW_AT.byte_size) ?? null,
        };
        cu.baseTypes.push(bt);
        baseTypeByOff.set(dieOff, bt.name);
      } else if (abbrev.tag === DW_TAG.subprogram) {
        const lowPc = attrs.get(DW_AT.low_pc) ?? null;
        const rawHp = attrs.get(DW_AT.high_pc);
        const highPc = rawHp !== undefined
          ? (forms.get(DW_AT.high_pc) === DW_FORM.addr ? rawHp : (lowPc ?? 0) + rawHp)
          : null;
        const sp = {
          name: attrs.get(DW_AT.name) || '',
          declFile: attrs.get(DW_AT.decl_file) ?? null,
          declLine: attrs.get(DW_AT.decl_line) ?? null,
          declColumn: attrs.get(DW_AT.decl_column) ?? null,
          returnType: baseTypeByOff.get(attrs.get(DW_AT.type)) || null,
          external: Boolean(attrs.get(DW_AT.external)),
          inline: attrs.get(DW_AT.inline) ?? null,
          lowPc,
          highPc,
          params: [],
        };
        cu.subprograms.push(sp);
        if (abbrev.hasChildren) curSubprogram = sp;
      } else if (abbrev.tag === DW_TAG.formal_parameter && curSubprogram) {
        curSubprogram.params.push({
          name: attrs.get(DW_AT.name) || '',
          declFile: attrs.get(DW_AT.decl_file) ?? null,
          declLine: attrs.get(DW_AT.decl_line) ?? null,
          declColumn: attrs.get(DW_AT.decl_column) ?? null,
          type: baseTypeByOff.get(attrs.get(DW_AT.type)) || null,
          hasLocation: attrs.has(DW_AT.location),
        });
      }

      if (abbrev.hasChildren) stack.push({ tag: abbrev.tag });
    }

    units.push(cu);
    pos = cuEnd;
  }
  return units;
}

function parseDebugLine(lineBuf, compDir = '') {
  const tables = [];
  let pos = 0;
  while (pos + 10 <= lineBuf.length) {
    const start = pos;
    const unitLen = lineBuf.readUInt32LE(pos);
    if (unitLen === 0 || unitLen === 0xffffffff) break;
    const unitEnd = start + 4 + unitLen;
    if (unitEnd > lineBuf.length) break;
    const version = lineBuf.readUInt16LE(pos + 4);
    if (version !== 4) {
      pos = unitEnd;
      continue;
    }
    const headerLen = lineBuf.readUInt32LE(pos + 6);
    const progStart = pos + 10 + headerLen;
    const minInstrLen = lineBuf[pos + 10];
    const maxOpsPerInstr = lineBuf[pos + 11];
    const defaultIsStmt = lineBuf[pos + 12] !== 0;
    const lineBase = lineBuf.readInt8(pos + 13);
    const lineRange = lineBuf[pos + 14];
    const opcodeBase = lineBuf[pos + 15];
    const stdLengths = [];
    for (let i = 0; i < opcodeBase - 1; i++) {
      stdLengths.push(lineBuf[pos + 16 + i]);
    }
    let hp = pos + 16 + (opcodeBase - 1);

    const directories = [];
    while (hp < progStart && lineBuf[hp] !== 0) {
      const d = readCString(lineBuf, hp);
      directories.push(d);
      hp += Buffer.byteLength(d, 'utf8') + 1;
    }
    if (hp < progStart) hp++; // trailing 0

    const files = [];
    while (hp < progStart && lineBuf[hp] !== 0) {
      const name = readCString(lineBuf, hp);
      hp += Buffer.byteLength(name, 'utf8') + 1;
      const dirDec = decodeULEB128(lineBuf, hp); hp = dirDec.nextOffset;
      const mtimeDec = decodeULEB128(lineBuf, hp); hp = mtimeDec.nextOffset;
      const sizeDec = decodeULEB128(lineBuf, hp); hp = sizeDec.nextOffset;
      const dirStr = dirDec.value === 0 ? compDir : (directories[dirDec.value - 1] || '');
      const resolved = dirStr ? (path.isAbsolute(dirStr) ? path.join(dirStr, name) : path.join(compDir, dirStr, name)) : name;
      files.push({ index: files.length + 1, name, dirIndex: dirDec.value, path: resolved });
    }

    // Execute DWARF v4 line-number state machine
    const rows = [];
    let address = 0;
    let file = 1;
    let line = 1;
    let column = 0;
    let isStmt = defaultIsStmt;
    let prologueEnd = false;
    let p = progStart;

    while (p < unitEnd) {
      const op = lineBuf[p++];
      if (op === 0) {
        const lenDec = decodeULEB128(lineBuf, p);
        p = lenDec.nextOffset;
        const extEnd = p + lenDec.value;
        const subOp = lineBuf[p++];
        if (subOp === DW_LNE.end_sequence) {
          rows.push({
            address,
            fileIndex: file,
            file: files[file - 1]?.path || files[file - 1]?.name || '',
            line,
            column,
            isStmt,
            prologueEnd,
            endSequence: true,
          });
          address = 0;
          file = 1;
          line = 1;
          column = 0;
          isStmt = defaultIsStmt;
          prologueEnd = false;
        } else if (subOp === DW_LNE.set_address) {
          const addrLen = extEnd - p;
          address = addrLen === 8 ? Number(lineBuf.readBigUInt64LE(p)) : lineBuf.readUInt32LE(p);
        }
        p = extEnd;
      } else if (op < opcodeBase) {
        if (op === DW_LNS.copy) {
          rows.push({
            address,
            fileIndex: file,
            file: files[file - 1]?.path || files[file - 1]?.name || '',
            line,
            column,
            isStmt,
            prologueEnd,
            endSequence: false,
          });
          prologueEnd = false;
        } else if (op === DW_LNS.advance_pc) {
          const d = decodeULEB128(lineBuf, p); p = d.nextOffset;
          address += d.value * minInstrLen;
        } else if (op === DW_LNS.advance_line) {
          const d = decodeSLEB128(lineBuf, p); p = d.nextOffset;
          line += d.value;
        } else if (op === DW_LNS.set_file) {
          const d = decodeULEB128(lineBuf, p); p = d.nextOffset;
          file = d.value;
        } else if (op === DW_LNS.set_column) {
          const d = decodeULEB128(lineBuf, p); p = d.nextOffset;
          column = d.value;
        } else if (op === DW_LNS.negate_stmt) {
          isStmt = !isStmt;
        } else if (op === DW_LNS.const_add_pc) {
          address += Math.floor((255 - opcodeBase) / lineRange) * minInstrLen;
        } else if (op === DW_LNS.fixed_advance_pc) {
          address += lineBuf.readUInt16LE(p); p += 2;
        } else if (op === DW_LNS.set_prologue_end) {
          prologueEnd = true;
        } else {
          const nOperands = stdLengths[op - 1] || 0;
          for (let k = 0; k < nOperands; k++) {
            p = decodeULEB128(lineBuf, p).nextOffset;
          }
        }
      } else {
        const adj = op - opcodeBase;
        address += Math.floor(adj / lineRange) * minInstrLen;
        line += lineBase + (adj % lineRange);
        rows.push({
          address,
          fileIndex: file,
          file: files[file - 1]?.path || files[file - 1]?.name || '',
          line,
          column,
          isStmt,
          prologueEnd,
          endSequence: false,
        });
        prologueEnd = false;
      }
    }

    tables.push({
      offset: start,
      version,
      minInstrLen,
      maxOpsPerInstr,
      directories,
      files,
      rows,
    });
    pos = unitEnd;
  }
  return tables;
}

// ============================================================================
// Public API 1: inspectDwarfObject(target, options)
// ============================================================================
function inspectDwarfObject(target, options = {}) {
  const isPath = typeof target === 'string';
  const buf = isPath ? fs.readFileSync(target) : target;
  const elf = parseElf64(buf);

  const infoSec = elf.sectionByName.get('.debug_info');
  const abbrevSec = elf.sectionByName.get('.debug_abbrev');
  const lineSec = elf.sectionByName.get('.debug_line');
  const strSec = elf.sectionByName.get('.debug_str');
  const relaInfo = elf.parseRelaSection('.rela.debug_info');
  const relaLine = elf.parseRelaSection('.rela.debug_line');

  const hasDwarf = Boolean(infoSec && abbrevSec && lineSec && strSec);
  let compileUnits = [];
  let lineTables = [];
  let files = [];
  let lineTable = [];

  if (hasDwarf) {
    const rawInfo = elf.sectionData(infoSec);
    const rawLine = elf.sectionData(lineSec);
    const abbrevBuf = elf.sectionData(abbrevSec);
    const strBuf = elf.sectionData(strSec);

    const patchedInfo = elf.elfType === 'REL' ? applySectionRelocs(rawInfo, relaInfo) : rawInfo;
    const patchedLine = elf.elfType === 'REL' ? applySectionRelocs(rawLine, relaLine) : rawLine;

    compileUnits = parseDebugInfo(patchedInfo, abbrevBuf, strBuf);
    const runelleCu = compileUnits.find(u => u.producer && u.producer.includes('Runelle')) || compileUnits[0];
    const primaryCompDir = runelleCu?.compDir || '';
    lineTables = parseDebugLine(patchedLine, primaryCompDir);
    if (lineTables.length > 0) {
      const matched = (runelleCu && runelleCu.stmtList !== null)
        ? lineTables.find(t => t.offset === runelleCu.stmtList) || lineTables[0]
        : lineTables[0];
      files = matched.files;
      lineTable = matched.rows;
    }
  }

  let readelf = null;
  if (isPath && options.verifyWithReadelf !== false) {
    const res = spawnSync('readelf', ['--debug-dump=info,abbrev,line', target], {
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    });
    if (!res.error) {
      const stderr = (res.stderr || '').trim();
      const warnings = stderr ? stderr.split('\n').filter(Boolean) : [];
      readelf = {
        ok: res.status === 0 && warnings.length === 0,
        status: res.status,
        warnings,
        stderr,
      };
    }
  }

  return {
    path: isPath ? path.resolve(target) : null,
    elfType: elf.elfType,
    machine: elf.machine,
    hasDwarf,
    dwarfVersion: compileUnits[0]?.version ?? (hasDwarf ? 4 : null),
    hasNonExecStack: elf.hasNonExecStack,
    sections: elf.sections.map(s => ({ name: s.name, type: s.type, flags: s.flags, size: s.size })),
    symbols: elf.symbols.filter(s => s.isFunc),
    allSymbolsCount: elf.symbols.length,
    relocations: {
      debugInfo: relaInfo.length,
      debugLine: relaLine.length,
    },
    compileUnits,
    files,
    lineTables,
    lineTable,
    readelf,
  };
}

// ============================================================================
// Public API 2: resolveNativeAddress(target, address, options)
// ============================================================================
function normalizeAddress(addr) {
  if (typeof addr === 'bigint') return { num: Number(addr), hex: '0x' + addr.toString(16) };
  if (typeof addr === 'number') return { num: addr, hex: '0x' + addr.toString(16) };
  if (typeof addr === 'string') {
    const cleaned = addr.trim();
    const num = cleaned.startsWith('0x') || cleaned.startsWith('0X')
      ? parseInt(cleaned, 16)
      : parseInt(cleaned, 16);
    if (!Number.isFinite(num) || num < 0) throw Error('Invalid address: ' + addr);
    return { num, hex: '0x' + num.toString(16) };
  }
  throw Error('Invalid address: ' + String(addr));
}

function resolveFromInspected(info, addrObj) {
  const pc = addrObj.num;
  let funcName = null;
  for (const cu of info.compileUnits || []) {
    for (const sp of cu.subprograms || []) {
      if (sp.lowPc !== null && sp.highPc !== null && pc >= sp.lowPc && pc < sp.highPc) {
        funcName = sp.name;
      }
    }
  }
  if (!funcName) {
    for (const sym of info.symbols || []) {
      if (pc >= sym.value && pc < sym.value + sym.size) {
        funcName = sym.name;
      }
    }
  }

  let bestRow = null;
  for (const tbl of info.lineTables || [{ rows: info.lineTable || [] }]) {
    const rows = tbl.rows || [];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (r.endSequence) continue;
      const next = rows[i + 1];
      const endAddr = next ? next.address : Infinity;
      if (pc >= r.address && pc < endAddr) {
        bestRow = r;
      }
    }
  }
  const file = bestRow ? bestRow.file : null;
  const line = bestRow ? bestRow.line : null;
  return {
    address: addrObj.hex,
    function: funcName,
    file,
    basename: file ? path.basename(file) : null,
    line,
    column: bestRow ? bestRow.column : null,
    source: 'dwarf-js',
    raw: `${funcName || '??'} at ${file || '??'}:${line ?? 0}`,
    frames: [{ function: funcName, file, line }],
  };
}

function resolveNativeAddress(target, address, options = {}) {
  const addrObj = normalizeAddress(address);

  if (typeof target === 'string' && options.useTool !== false) {
    const res = spawnSync('addr2line', ['-e', target, '-f', '-p', '-i', addrObj.hex], {
      encoding: 'utf8',
      timeout: options.timeoutMs || 10000,
    });
    if (!res.error && res.status === 0) {
      const raw = res.stdout.trim();
      const lines = raw.split('\n').map(l => l.trim()).filter(Boolean);
      const frames = [];
      for (const l of lines) {
        const cleaned = l.replace(/^\(inlined by\)\s+/, '');
        const m = /^(.+?)\s+at\s+(.+):(\d+)(?:\s+\(discriminator\s+\d+\))?$/.exec(cleaned);
        if (m) {
          frames.push({
            function: m[1],
            file: m[2],
            basename: path.basename(m[2]),
            line: Number(m[3]),
          });
        }
      }
      if (frames.length > 0 && frames[0].function !== '??' && frames[0].line > 0) {
        const top = frames[0];
        return {
          address: addrObj.hex,
          function: top.function,
          file: top.file,
          basename: top.basename,
          line: top.line,
          source: 'addr2line',
          raw,
          frames,
        };
      }
    }
    // Fallback to pure-JS DWARF resolver (e.g. unlinked .o file).
    const info = inspectDwarfObject(target, { verifyWithReadelf: false });
    return resolveFromInspected(info, addrObj);
  }

  const info = (typeof target === 'string' || Buffer.isBuffer(target))
    ? inspectDwarfObject(target, { verifyWithReadelf: false })
    : target;
  return resolveFromInspected(info, addrObj);
}

// ============================================================================
// Public API 3: runGdbBatchSummary(binaryPath, options)
// ============================================================================
function escapeGdbArg(s) {
  const str = String(s);
  if (/^[A-Za-z0-9_./:=+-]+$/.test(str)) return str;
  return "'" + str.replace(/'/g, "'\\''") + "'";
}

function parseBacktrace(btText) {
  const frames = [];
  for (const rawLine of btText.split('\n')) {
    const line = rawLine.trim();
    if (!line.startsWith('#')) continue;
    // Matches both:
    //   #0  step_byte (state=1, b=116) at /path/json.runelle:139
    //   #1  0x000055555555b9b6 in step (state=1, i=0) at json_entry.runelle:6
    //   #4  0x00005555555551fa in main ()
    const m = /^#(\d+)\s+(?:0x[0-9a-fA-F]+\s+in\s+)?([^\s(]+)\s*\(([^)]*)\)(?:\s+at\s+(.+):(\d+))?/.exec(line);
    if (m) {
      frames.push({
        index: Number(m[1]),
        function: m[2],
        args: m[3].trim(),
        file: m[4] || null,
        basename: m[4] ? path.basename(m[4]) : null,
        line: m[5] ? Number(m[5]) : null,
        raw: line,
      });
    }
  }
  return frames;
}

function runGdbBatchSummary(binaryPath, options = {}) {
  const absBin = path.resolve(binaryPath);
  const breakpoints = Array.isArray(options.breakpoints) ? options.breakpoints : [];
  const runArgs = Array.isArray(options.args) ? options.args : [];
  const maxHits = Number.isInteger(options.maxHits) && options.maxHits > 0
    ? options.maxHits
    : Math.max(breakpoints.length, 1);
  const timeoutMs = options.timeoutMs || 15000;

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-gdb-batch-'));
  try {
    const scriptPath = path.join(tmp, 'session.gdb');
    const lines = [
      'set pagination off',
      'set confirm off',
      'set debuginfod enabled off',
      'set print frame-arguments all',
    ];
    for (const bp of breakpoints) {
      lines.push(`break ${bp}`);
    }
    if (runArgs.length > 0) {
      lines.push('set args ' + runArgs.map(escapeGdbArg).join(' '));
    }
    lines.push('set $rn_hits = 0');
    lines.push('run');
    lines.push(`while $_isvoid($_thread) == 0 && $rn_hits < ${maxHits}`);
    lines.push('  printf "===RN_STOP_BEGIN %d===\\n", $rn_hits');
    lines.push('  bt');
    lines.push('  printf "===RN_ARGS_BEGIN===\\n"');
    lines.push('  info args');
    lines.push('  printf "===RN_STOP_END===\\n"');
    lines.push('  set $rn_hits = $rn_hits + 1');
    lines.push(`  if $rn_hits >= ${maxHits}`);
    lines.push('    delete breakpoints');
    lines.push('  end');
    lines.push('  continue');
    lines.push('end');
    fs.writeFileSync(scriptPath, lines.join('\n') + '\n');

    const res = spawnSync('gdb', ['--batch', '-nx', '-x', scriptPath, absBin], {
      encoding: 'utf8',
      timeout: timeoutMs,
      maxBuffer: 16 * 1024 * 1024,
    });
    if (res.error) throw res.error;

    const stdout = res.stdout || '';
    const stderr = res.stderr || '';

    // Parse breakpoint definitions
    const breakpointsSet = [];
    for (const m of stdout.matchAll(/^Breakpoint\s+(\d+)\s+at\s+(0x[0-9a-fA-F]+):\s+file\s+(.+),\s+line\s+(\d+)\./gm)) {
      breakpointsSet.push({
        id: Number(m[1]),
        address: m[2],
        file: m[3],
        basename: path.basename(m[3]),
        line: Number(m[4]),
      });
    }

    // Parse captured stops
    const hits = [];
    const stopRe = /===RN_STOP_BEGIN\s+(\d+)===\n([\s\S]*?)===RN_ARGS_BEGIN===\n([\s\S]*?)===RN_STOP_END===/g;
    for (const m of stdout.matchAll(stopRe)) {
      const backtrace = parseBacktrace(m[2]);
      const top = backtrace[0] || null;
      hits.push({
        hitIndex: Number(m[1]),
        function: top ? top.function : null,
        file: top ? top.file : null,
        basename: top ? top.basename : null,
        line: top ? top.line : null,
        backtrace,
        argsText: m[3].trim(),
      });
    }

    // Parse exit status & program stdout lines (e.g. `true (remaining=9619)` right before `[Inferior 1 ... exited ...]`)
    let exitedNormally = false;
    let exitCode = null;
    if (/\[Inferior \d+ \(process \d+\) exited normally\]/.test(stdout)) {
      exitedNormally = true;
      exitCode = 0;
    } else {
      const exMatch = /\[Inferior \d+ \(process \d+\) exited with code (\d+)\]/.exec(stdout);
      if (exMatch) {
        exitCode = parseInt(exMatch[1], 8); // GDB prints inferior exit code in octal!
      }
    }

    // Extract program output emitted after final ===RN_STOP_END=== and before [Inferior ... exited ...]
    let programOutput = '';
    const lastEnd = stdout.lastIndexOf('===RN_STOP_END===');
    const tail = lastEnd >= 0 ? stdout.slice(lastEnd + '===RN_STOP_END==='.length) : stdout;
    const infIdx = tail.indexOf('[Inferior ');
    if (infIdx >= 0) {
      programOutput = tail
        .slice(0, infIdx)
        .split('\n')
        .filter(l => l.trim() && !l.startsWith('Continuing.'))
        .join('\n')
        .trim();
    }

    return {
      ok: res.status === 0 && exitedNormally,
      gdbStatus: res.status,
      exitedNormally,
      exitCode,
      breakpointsSet,
      hits,
      programOutput,
      rawStdout: stdout,
      rawStderr: stderr,
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports = {
  inspectDwarfObject,
  resolveNativeAddress,
  runGdbBatchSummary,
};
