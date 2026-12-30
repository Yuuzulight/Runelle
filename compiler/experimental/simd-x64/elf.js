'use strict';

// Minimal zero-relocation ELF64 relocatable object packer for x86-64.
// Sections:
//   0: SHT_NULL
//   1: .text           (SHT_PROGBITS, SHF_ALLOC | SHF_EXECINSTR, align 16)
//   2: .symtab         (SHT_SYMTAB, 1 local NULL + N global STT_FUNC symbols)
//   3: .strtab         (SHT_STRTAB, shared as e_shstrndx)
//   4: .note.GNU-stack (SHT_PROGBITS, flags 0 => non-executable stack)

const MAX_TEXT = 65536;

function alignUp(value, alignment) {
  return Math.ceil(value / alignment) * alignment;
}

function packElfMulti(text, symbols) {
  if (!Buffer.isBuffer(text) || text.length === 0 || text.length > MAX_TEXT) {
    throw new Error(`Invalid .text size: ${text ? text.length : 'missing'}`);
  }
  if (!Array.isArray(symbols) || symbols.length === 0) {
    throw new Error('At least one exported symbol is required');
  }

  const seen = new Set();
  for (const sym of symbols) {
    if (!sym || typeof sym.name !== 'string' || !sym.name.length) {
      throw new Error('Invalid symbol name');
    }
    if (seen.has(sym.name)) {
      throw new Error(`Duplicate symbol name: ${sym.name}`);
    }
    seen.add(sym.name);
    if (!Number.isInteger(sym.offset) || sym.offset < 0 || sym.offset > text.length) {
      throw new Error(`Invalid symbol offset for ${sym.name}: ${sym.offset}`);
    }
    if (!Number.isInteger(sym.size) || sym.size < 0 || sym.offset + sym.size > text.length) {
      throw new Error(`Invalid symbol size for ${sym.name}: ${sym.size}`);
    }
  }

  const sectionNames = ['\0', '.text\0', '.symtab\0', '.strtab\0', '.note.GNU-stack\0'];
  let strtab = sectionNames.join('');
  const nameOffsets = new Map();
  for (const s of ['.text', '.symtab', '.strtab', '.note.GNU-stack']) {
    nameOffsets.set(s, strtab.indexOf(s));
  }
  for (const sym of symbols) {
    nameOffsets.set(`sym:${sym.name}`, strtab.length);
    strtab += sym.name + '\0';
  }
  const strBuf = Buffer.from(strtab, 'latin1');

  const numSections = 5;
  const numSyms = 1 + symbols.length;
  const symtabSize = numSyms * 24;
  const symtabOffset = 64 + numSections * 64; // 384
  const strtabOffset = symtabOffset + symtabSize;
  const textOffset = alignUp(strtabOffset + strBuf.length, 16);
  const obj = Buffer.alloc(textOffset + text.length);

  const half = (at, n) => obj.writeUInt16LE(n, at);
  const word = (at, n) => obj.writeUInt32LE(n, at);
  const wide = (at, n) => obj.writeBigUInt64LE(BigInt(n), at);

  // ELF64 header
  obj.write('\x7fELF\x02\x01\x01', 0, 'latin1'); // EI_MAG, ELFCLASS64, ELFDATA2LSB, EV_CURRENT
  half(16, 1);           // ET_REL
  half(18, 62);          // EM_X86_64
  word(20, 1);           // EV_CURRENT
  wide(40, 64);          // e_shoff
  half(52, 64);          // e_ehsize
  half(58, 64);          // e_shentsize
  half(60, numSections); // e_shnum
  half(62, 3);           // e_shstrndx = .strtab

  function writeSection(index, name, type, flags, offset, size, link, info, align, entsize) {
    const p = 64 + index * 64;
    word(p + 0, nameOffsets.get(name));
    word(p + 4, type);
    wide(p + 8, flags);
    wide(p + 24, offset);
    wide(p + 32, size);
    word(p + 40, link);
    word(p + 44, info);
    wide(p + 48, align);
    wide(p + 56, entsize);
  }

  // Section 0 is already all zeroes (SHT_NULL).
  writeSection(1, '.text', 1, 6, textOffset, text.length, 0, 0, 16, 0);
  writeSection(2, '.symtab', 2, 0, symtabOffset, symtabSize, 3, 1, 8, 24);
  writeSection(3, '.strtab', 3, 0, strtabOffset, strBuf.length, 0, 0, 1, 0);
  writeSection(4, '.note.GNU-stack', 1, 0, textOffset, 0, 0, 0, 1, 0);

  // Symbol 0 is STN_UNDEF (zeroed).
  for (let i = 0; i < symbols.length; i++) {
    const sym = symbols[i];
    const p = symtabOffset + (i + 1) * 24;
    word(p + 0, nameOffsets.get(`sym:${sym.name}`));
    obj[p + 4] = 0x12; // STB_GLOBAL | STT_FUNC
    obj[p + 5] = 0;    // STV_DEFAULT
    half(p + 6, 1);    // SHN_TEXT (.text section index)
    wide(p + 8, sym.offset);
    wide(p + 16, sym.size);
  }

  strBuf.copy(obj, strtabOffset);
  text.copy(obj, textOffset);
  return obj;
}

function packElf(text, symbolName) {
  return packElfMulti(text, [{ name: symbolName, offset: 0, size: text.length }]);
}

module.exports = { MAX_TEXT, alignUp, packElf, packElfMulti };
