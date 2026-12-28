'use strict';

const { types } = require('node:util');

// COFF x64 constants (Microsoft PE/COFF specification).
const IMAGE_FILE_MACHINE_AMD64 = 0x8664;
const COFF_HEADER_SIZE = 20;
const COFF_SECTION_HEADER_SIZE = 40;
const COFF_RELOC_SIZE = 10;
const COFF_SYMBOL_SIZE = 18;
const COFF_MAX_SECTIONS = 65279;
const IMAGE_SCN_CNT_UNINITIALIZED_DATA = 0x00000080;
const IMAGE_SCN_LNK_NRELOC_OVFL = 0x01000000;
const COFF_MAX_AMD64_RELOC_TYPE = 0x0011;
const IMAGE_REL_AMD64_ABSOLUTE = 0x0000;
const IMAGE_REL_AMD64_ADDR64 = 0x0001;
const IMAGE_REL_AMD64_SECTION = 0x000a;
const IMAGE_REL_AMD64_SECREL7 = 0x000c;
const IMAGE_REL_AMD64_SREL32 = 0x000e;
const IMAGE_REL_AMD64_PAIR = 0x000f;
const IMAGE_REL_AMD64_SSPAN32 = 0x0010;

function coffAmd64RelocWidth(rType) {
  if (rType === IMAGE_REL_AMD64_ABSOLUTE) return 0;
  if (rType === IMAGE_REL_AMD64_ADDR64) return 8;
  if (rType === IMAGE_REL_AMD64_SECTION) return 2;
  if (rType === IMAGE_REL_AMD64_SECREL7) return 1;
  return 4;
}

// Mach-O arm64 constants (<mach-o/loader.h>, <mach-o/nlist.h>, <mach-o/arm64/reloc.h>).
const MH_MAGIC_64 = 0xfeedfacf;
const CPU_TYPE_ARM64 = 0x0100000c;
const MH_OBJECT = 0x00000001;
const MACH_HEADER_64_SIZE = 32;
const LC_SYMTAB = 0x00000002;
const LC_DYSYMTAB = 0x0000000b;
const LC_SEGMENT_64 = 0x00000019;
const LC_SEGMENT_64_HEADER_SIZE = 72;
const MACH_SECTION_64_SIZE = 80;
const LC_SYMTAB_SIZE = 24;
const LC_DYSYMTAB_SIZE = 80;
const NLIST_64_SIZE = 16;
const MACH_RELOC_SIZE = 8;
const S_ZEROFILL = 0x01;
const S_GB_ZEROFILL = 0x0c;
const S_THREAD_LOCAL_ZEROFILL = 0x12;
const ARM64_RELOC_UNSIGNED = 0;
const ARM64_RELOC_SUBTRACTOR = 1;
const ARM64_RELOC_BRANCH26 = 2;
const ARM64_RELOC_PAGE21 = 3;
const ARM64_RELOC_PAGEOFF12 = 4;
const ARM64_RELOC_ADDEND = 10;
const ARM64_RELOC_AUTHENTICATED_POINTER = 11;
const ARM64_ADDEND_TARGETS = new Set([
  ARM64_RELOC_BRANCH26,
  ARM64_RELOC_PAGE21,
  ARM64_RELOC_PAGEOFF12,
]);
const N_STAB = 0xe0;
const N_TYPE = 0x0e;
const N_SECT = 0x0e;

class PrelinkValidationError extends Error {
  constructor(code, message, format) {
    super(message ? `${code}: ${message}` : code);
    this.name = 'PrelinkValidationError';
    this.code = code;
    this.format = format;
  }
}

function fail(format, code, message) {
  throw new PrelinkValidationError(code, message, format);
}

function asBuffer(input, format) {
  if (!types.isUint8Array(input))
    fail(format, 'InvalidInput', 'object input must be a Buffer or Uint8Array');
  if (types.isSharedArrayBuffer(input.buffer))
    fail(format, 'InvalidInput', 'SharedArrayBuffer input is not allowed');
  return Buffer.isBuffer(input) ? input : Buffer.from(input.buffer, input.byteOffset, input.byteLength);
}

function checkNoOverlaps(regions, format) {
  const sorted = regions
    .filter(r => r.end > r.start)
    .sort((a, b) => (a.start - b.start) || (a.end - b.end));
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    if (curr.start < prev.end) {
      fail(
        format,
        'OverlappingRegion',
        `${curr.label} [${curr.start}, ${curr.end}) overlaps ${prev.label} [${prev.start}, ${prev.end})`
      );
    }
  }
}

function readCStringInRange(buf, start, end, format, label) {
  if (start < 0 || start >= end || end > buf.byteLength)
    fail(format, 'InvalidStringTableOffset', `${label} offset ${start} out of bounds`);
  let cursor = start;
  while (cursor < end && buf[cursor] !== 0) cursor++;
  if (cursor >= end)
    fail(format, 'UnterminatedStringTable', `${label} at offset ${start} is not NUL-terminated`);
  return buf.subarray(start, cursor).toString('utf8');
}

function readFixedAscii(buf, start, length) {
  let end = start;
  const limit = start + length;
  while (end < limit && buf[end] !== 0) end++;
  return buf.subarray(start, end).toString('latin1');
}

function validateCoffX64(input) {
  const format = 'coff-x64';
  const buf = asBuffer(input, format);
  if (buf.byteLength < COFF_HEADER_SIZE)
    fail(format, 'TruncatedHeader', `expected at least ${COFF_HEADER_SIZE} bytes, got ${buf.byteLength}`);

  const machine = buf.readUInt16LE(0);
  if (machine !== IMAGE_FILE_MACHINE_AMD64)
    fail(format, 'InvalidMachine', `expected AMD64 0x8664, got 0x${machine.toString(16)}`);

  const numberOfSections = buf.readUInt16LE(2);
  if (numberOfSections === 0 || numberOfSections > COFF_MAX_SECTIONS)
    fail(format, 'InvalidSectionCount', `section count ${numberOfSections} out of valid range 1..${COFF_MAX_SECTIONS}`);

  const timeDateStamp = buf.readUInt32LE(4);
  const pointerToSymbolTable = buf.readUInt32LE(8);
  const numberOfSymbols = buf.readUInt32LE(12);
  const sizeOfOptionalHeader = buf.readUInt16LE(16);
  const characteristics = buf.readUInt16LE(18);

  if (sizeOfOptionalHeader !== 0)
    fail(format, 'UnexpectedOptionalHeader', `COFF object must have SizeOfOptionalHeader=0, got ${sizeOfOptionalHeader}`);

  const sectionTableStart = COFF_HEADER_SIZE + sizeOfOptionalHeader;
  const sectionTableEnd = sectionTableStart + numberOfSections * COFF_SECTION_HEADER_SIZE;
  if (sectionTableEnd > buf.byteLength)
    fail(format, 'TruncatedSectionTable', `section headers end at ${sectionTableEnd}, file size is ${buf.byteLength}`);

  const regions = [{ start: 0, end: sectionTableEnd, label: 'coff-headers' }];

  // Validate symbol table and string table first so relocations and /N section
  // names can validate references against them.
  let stringTableOffset = 0;
  let stringTableSize = 0;
  let stringTableEnd = 0;
  const validPrimarySymbols = new Set();
  const symbols = [];

  if (numberOfSymbols > 0 && pointerToSymbolTable === 0)
    fail(format, 'InvalidSymbolTable', 'NumberOfSymbols > 0 with PointerToSymbolTable == 0');

  if (pointerToSymbolTable > 0) {
    if (pointerToSymbolTable < sectionTableEnd)
      fail(format, 'OverlappingRegion', `symbol table at ${pointerToSymbolTable} overlaps headers ending at ${sectionTableEnd}`);
    const symTableSize = numberOfSymbols * COFF_SYMBOL_SIZE;
    const symTableEnd = pointerToSymbolTable + symTableSize;
    if (symTableEnd > buf.byteLength)
      fail(format, 'TruncatedSymbolTable', `symbol table ends at ${symTableEnd}, file size is ${buf.byteLength}`);

    stringTableOffset = symTableEnd;
    if (stringTableOffset + 4 > buf.byteLength)
      fail(format, 'TruncatedStringTable', `missing 4-byte string table length at ${stringTableOffset}`);

    stringTableSize = buf.readUInt32LE(stringTableOffset);
    if (stringTableSize < 4)
      fail(format, 'InvalidStringTable', `string table size ${stringTableSize} < 4`);
    stringTableEnd = stringTableOffset + stringTableSize;
    if (stringTableEnd > buf.byteLength)
      fail(format, 'TruncatedStringTable', `string table ends at ${stringTableEnd}, file size is ${buf.byteLength}`);
    if (stringTableSize > 4 && buf[stringTableEnd - 1] !== 0)
      fail(format, 'UnterminatedStringTable', 'COFF string table does not end with NUL byte');

    regions.push({ start: pointerToSymbolTable, end: stringTableEnd, label: 'symtab+strtab' });

    for (let idx = 0; idx < numberOfSymbols;) {
      validPrimarySymbols.add(idx);
      const symOff = pointerToSymbolTable + idx * COFF_SYMBOL_SIZE;
      const zeroes = buf.readUInt32LE(symOff);
      let symName;
      if (zeroes === 0) {
        const strOff = buf.readUInt32LE(symOff + 4);
        if (strOff < 4 || strOff >= stringTableSize)
          fail(format, 'InvalidStringTableOffset', `symbol ${idx} string offset ${strOff} outside 4..${stringTableSize - 1}`);
        symName = readCStringInRange(buf, stringTableOffset + strOff, stringTableEnd, format, `symbol[${idx}]`);
      } else {
        symName = readFixedAscii(buf, symOff, 8);
      }
      const value = buf.readUInt32LE(symOff + 8);
      const rawSectionNumber = buf.readUInt16LE(symOff + 12);
      const sectionNumber = rawSectionNumber === 0xffff ? -1
        : rawSectionNumber === 0xfffe ? -2
        : rawSectionNumber;
      const symType = buf.readUInt16LE(symOff + 14);
      const storageClass = buf[symOff + 16];
      const auxCount = buf[symOff + 17];

      if (sectionNumber < -2 || sectionNumber > numberOfSections)
        fail(format, 'InvalidSymbolSection', `symbol ${idx} (${symName}) references invalid section ${sectionNumber}`);
      if (idx + 1 + auxCount > numberOfSymbols)
        fail(format, 'InvalidAuxSymbolCount', `symbol ${idx} (${symName}) auxCount=${auxCount} exceeds NumberOfSymbols=${numberOfSymbols}`);

      symbols.push({
        index: idx,
        name: symName,
        value,
        sectionNumber,
        type: symType,
        storageClass,
        auxCount,
      });
      idx += 1 + auxCount;
    }
  }

  // Validate section headers, raw data, alignment, and relocation tables.
  const sections = [];
  let totalRelocations = 0;

  for (let i = 0; i < numberOfSections; i++) {
    const off = sectionTableStart + i * COFF_SECTION_HEADER_SIZE;
    let name = readFixedAscii(buf, off, 8);
    if (name.startsWith('/')) {
      const dec = name.slice(1);
      if (!/^\d+$/.test(dec))
        fail(format, 'InvalidStringTableOffset', `section ${i} has malformed long name "${name}"`);
      const strOff = Number(dec);
      if (pointerToSymbolTable === 0 || strOff < 4 || strOff >= stringTableSize)
        fail(format, 'InvalidStringTableOffset', `section ${i} long name offset ${strOff} out of string table bounds`);
      name = readCStringInRange(buf, stringTableOffset + strOff, stringTableEnd, format, `section[${i}]`);
    }

    const virtualSize = buf.readUInt32LE(off + 8);
    const virtualAddress = buf.readUInt32LE(off + 12);
    const sizeOfRawData = buf.readUInt32LE(off + 16);
    const pointerToRawData = buf.readUInt32LE(off + 20);
    const pointerToRelocations = buf.readUInt32LE(off + 24);
    const pointerToLinenumbers = buf.readUInt32LE(off + 28);
    const numberOfRelocations = buf.readUInt16LE(off + 32);
    const numberOfLinenumbers = buf.readUInt16LE(off + 34);
    const secChars = buf.readUInt32LE(off + 36);

    const alignNibble = (secChars >>> 20) & 0x0f;
    if (alignNibble === 0x0f)
      fail(format, 'InvalidAlignment', `section ${i} (${name}) has reserved alignment code 0x0f`);
    const alignment = alignNibble === 0 ? 1 : (1 << (alignNibble - 1));

    const isBss = (secChars & IMAGE_SCN_CNT_UNINITIALIZED_DATA) !== 0 && pointerToRawData === 0;
    if (pointerToRawData === 0) {
      if (sizeOfRawData > 0 && !isBss)
        fail(format, 'SectionOutOfBounds', `section ${i} (${name}) has SizeOfRawData=${sizeOfRawData} with PointerToRawData=0`);
    } else {
      if (pointerToRawData < sectionTableEnd)
        fail(format, 'SectionOutOfBounds', `section ${i} (${name}) raw offset ${pointerToRawData} precedes section table end ${sectionTableEnd}`);
      if (pointerToRawData + sizeOfRawData > buf.byteLength)
        fail(format, 'SectionOutOfBounds', `section ${i} (${name}) raw range [${pointerToRawData}, ${pointerToRawData + sizeOfRawData}) exceeds file size ${buf.byteLength}`);
      if (sizeOfRawData > 0)
        regions.push({ start: pointerToRawData, end: pointerToRawData + sizeOfRawData, label: `section[${i}]:${name}` });
    }

    if (numberOfLinenumbers > 0 && pointerToLinenumbers === 0)
      fail(format, 'InvalidSectionHeader', `section ${i} (${name}) has line numbers without pointer`);

    const hasRelocOvfl = (secChars & IMAGE_SCN_LNK_NRELOC_OVFL) !== 0;
    if (hasRelocOvfl && numberOfRelocations !== 0xffff)
      fail(format, 'RelocationOutOfBounds', `section ${i} (${name}) sets IMAGE_SCN_LNK_NRELOC_OVFL with NumberOfRelocations=${numberOfRelocations} != 0xffff`);

    let relocCount = numberOfRelocations;
    let firstRelocIdx = 0;
    if (numberOfRelocations === 0) {
      if (pointerToRelocations !== 0)
        fail(format, 'RelocationOutOfBounds', `section ${i} (${name}) has PointerToRelocations=${pointerToRelocations} with NumberOfRelocations=0`);
    } else {
      if (pointerToRelocations === 0 || pointerToRelocations < sectionTableEnd)
        fail(format, 'RelocationOutOfBounds', `section ${i} (${name}) invalid PointerToRelocations=${pointerToRelocations}`);
      if (hasRelocOvfl) {
        if (pointerToRelocations + COFF_RELOC_SIZE > buf.byteLength)
          fail(format, 'RelocationOutOfBounds', `section ${i} (${name}) truncated extended relocation header`);
        relocCount = buf.readUInt32LE(pointerToRelocations);
        const ovflSymIdx = buf.readUInt32LE(pointerToRelocations + 4);
        const ovflType = buf.readUInt16LE(pointerToRelocations + 8);
        if (relocCount < 0x10000 || ovflSymIdx !== 0 || ovflType !== IMAGE_REL_AMD64_ABSOLUTE)
          fail(format, 'RelocationOutOfBounds', `section ${i} (${name}) invalid extended relocation header (count=${relocCount}, sym=${ovflSymIdx}, type=0x${ovflType.toString(16)})`);
        firstRelocIdx = 1;
      }
      const relocBytes = relocCount * COFF_RELOC_SIZE;
      const relocEnd = pointerToRelocations + relocBytes;
      if (relocEnd > buf.byteLength)
        fail(format, 'RelocationOutOfBounds', `section ${i} (${name}) relocations end at ${relocEnd}, file size is ${buf.byteLength}`);
      regions.push({ start: pointerToRelocations, end: relocEnd, label: `relocs[${i}]:${name}` });

      let prevRelocType = -1;
      for (let r = firstRelocIdx; r < relocCount; r++) {
        const rOff = pointerToRelocations + r * COFF_RELOC_SIZE;
        const rAddr = buf.readUInt32LE(rOff);
        const rSymIdx = buf.readUInt32LE(rOff + 4);
        const rType = buf.readUInt16LE(rOff + 8);
        if (rSymIdx >= numberOfSymbols || !validPrimarySymbols.has(rSymIdx))
          fail(format, 'InvalidRelocationSymbol', `section ${i} (${name}) reloc ${r} targets invalid symbol index ${rSymIdx}`);
        if (rType > COFF_MAX_AMD64_RELOC_TYPE)
          fail(format, 'InvalidRelocationType', `section ${i} (${name}) reloc ${r} has invalid AMD64 type 0x${rType.toString(16)}`);
        if (rType === IMAGE_REL_AMD64_PAIR &&
            prevRelocType !== IMAGE_REL_AMD64_SREL32 &&
            prevRelocType !== IMAGE_REL_AMD64_SSPAN32)
          fail(format, 'InvalidRelocationType', `section ${i} (${name}) reloc ${r} orphaned IMAGE_REL_AMD64_PAIR`);
        const relocWidth = coffAmd64RelocWidth(rType);
        if (relocWidth > 0 && (pointerToRawData === 0 || rAddr + relocWidth > sizeOfRawData))
          fail(format, 'RelocationOutOfBounds', `section ${i} (${name}) reloc ${r} range [${rAddr}, ${rAddr + relocWidth}) exceeds SizeOfRawData ${sizeOfRawData}`);
        prevRelocType = rType;
      }
      totalRelocations += relocCount - firstRelocIdx;
    }

    sections.push({
      index: i + 1,
      name,
      virtualSize,
      virtualAddress,
      sizeOfRawData,
      pointerToRawData,
      pointerToRelocations,
      numberOfRelocations: relocCount - firstRelocIdx,
      characteristics: secChars,
      alignment,
    });
  }

  checkNoOverlaps(regions, format);

  return {
    ok: true,
    format,
    machine,
    timeDateStamp,
    characteristics,
    sizeOfOptionalHeader,
    fileSize: buf.byteLength,
    sections,
    symbols,
    totalRelocations,
    stringTableSize,
  };
}

function validateMachoArm64(input) {
  const format = 'macho-arm64';
  const buf = asBuffer(input, format);
  if (buf.byteLength < MACH_HEADER_64_SIZE)
    fail(format, 'TruncatedHeader', `expected at least ${MACH_HEADER_64_SIZE} bytes, got ${buf.byteLength}`);

  const magic = buf.readUInt32LE(0);
  if (magic !== MH_MAGIC_64)
    fail(format, 'InvalidMagic', `expected MH_MAGIC_64 (0xfeedfacf), got 0x${magic.toString(16)}`);

  const cputype = buf.readUInt32LE(4);
  if (cputype !== CPU_TYPE_ARM64)
    fail(format, 'InvalidCpuType', `expected CPU_TYPE_ARM64 (0x0100000c), got 0x${cputype.toString(16)}`);

  const cpusubtype = buf.readUInt32LE(8);
  const filetype = buf.readUInt32LE(12);
  if (filetype !== MH_OBJECT)
    fail(format, 'InvalidFileType', `expected MH_OBJECT (1), got ${filetype}`);

  const ncmds = buf.readUInt32LE(16);
  const sizeofcmds = buf.readUInt32LE(20);
  const flags = buf.readUInt32LE(24);
  const cmdsEnd = MACH_HEADER_64_SIZE + sizeofcmds;
  if (cmdsEnd > buf.byteLength)
    fail(format, 'TruncatedLoadCommands', `load commands end at ${cmdsEnd}, file size is ${buf.byteLength}`);

  const regions = [{ start: 0, end: cmdsEnd, label: 'macho-headers' }];
  const sections = [];
  const relocatableSections = [];
  const pendingRelocs = [];
  let symtab = null;
  let dysymtab = null;
  let firstSegVmaddr = null;

  let pos = MACH_HEADER_64_SIZE;
  let sumCmdSize = 0;

  for (let c = 0; c < ncmds; c++) {
    if (pos + 8 > cmdsEnd)
      fail(format, 'LoadCommandBounds', `load command ${c} header exceeds sizeofcmds`);
    const cmd = buf.readUInt32LE(pos);
    const cmdsize = buf.readUInt32LE(pos + 4);
    if (cmdsize < 8 || (cmdsize % 8) !== 0)
      fail(format, 'InvalidLoadCommandSize', `load command ${c} has invalid cmdsize=${cmdsize}`);
    if (pos + cmdsize > cmdsEnd)
      fail(format, 'LoadCommandBounds', `load command ${c} extends to ${pos + cmdsize} > ${cmdsEnd}`);

    if (cmd === LC_SEGMENT_64) {
      if (cmdsize < LC_SEGMENT_64_HEADER_SIZE)
        fail(format, 'InvalidLoadCommandSize', `LC_SEGMENT_64 cmdsize ${cmdsize} < ${LC_SEGMENT_64_HEADER_SIZE}`);
      const segname = readFixedAscii(buf, pos + 8, 16);
      const vmaddr = buf.readBigUInt64LE(pos + 24);
      const vmsize = buf.readBigUInt64LE(pos + 32);
      const fileoff = buf.readBigUInt64LE(pos + 40);
      const filesize = buf.readBigUInt64LE(pos + 48);
      const nsects = buf.readUInt32LE(pos + 64);

      const expectedCmdSize = LC_SEGMENT_64_HEADER_SIZE + nsects * MACH_SECTION_64_SIZE;
      if (cmdsize !== expectedCmdSize)
        fail(format, 'InvalidLoadCommandSize', `LC_SEGMENT_64 cmdsize ${cmdsize} != expected ${expectedCmdSize}`);

      const fileSizeBig = BigInt(buf.byteLength);
      if (fileoff > fileSizeBig || filesize > fileSizeBig || fileoff + filesize > fileSizeBig)
        fail(format, 'SegmentOutOfBounds', `LC_SEGMENT_64 (${segname}) file range exceeds file size`);
      if (filesize > 0n && fileoff < BigInt(cmdsEnd))
        fail(format, 'OverlappingRegion', `LC_SEGMENT_64 (${segname}) fileoff ${fileoff} overlaps headers ending at ${cmdsEnd}`);
      if (filesize > vmsize)
        fail(format, 'SegmentOutOfBounds', `LC_SEGMENT_64 (${segname}) filesize ${filesize} > vmsize ${vmsize}`);
      if (firstSegVmaddr === null || vmaddr < firstSegVmaddr) firstSegVmaddr = vmaddr;

      for (let s = 0; s < nsects; s++) {
        const sOff = pos + LC_SEGMENT_64_HEADER_SIZE + s * MACH_SECTION_64_SIZE;
        const sectname = readFixedAscii(buf, sOff, 16);
        const sSegname = readFixedAscii(buf, sOff + 16, 16);
        const addr = buf.readBigUInt64LE(sOff + 32);
        const size = buf.readBigUInt64LE(sOff + 40);
        const offset = buf.readUInt32LE(sOff + 48);
        const align = buf.readUInt32LE(sOff + 52);
        const reloff = buf.readUInt32LE(sOff + 56);
        const nreloc = buf.readUInt32LE(sOff + 60);
        const sflags = buf.readUInt32LE(sOff + 64);

        if (align > 30)
          fail(format, 'InvalidAlignment', `section ${sSegname},${sectname} align power ${align} > 30`);
        const alignBytes = 1n << BigInt(align);
        if ((addr % alignBytes) !== 0n)
          fail(format, 'InvalidAlignment', `section ${sSegname},${sectname} addr 0x${addr.toString(16)} not aligned to 2^${align}`);

        const sectType = sflags & 0xff;
        const isZerofill = sectType === S_ZEROFILL || sectType === S_GB_ZEROFILL || sectType === S_THREAD_LOCAL_ZEROFILL;
        if (!isZerofill && size > 0n) {
          const offBig = BigInt(offset);
          if (offset < cmdsEnd || offBig + size > fileSizeBig)
            fail(format, 'SectionOutOfBounds', `section ${sSegname},${sectname} [${offset}, ${offBig + size}) out of file bounds`);
          if (offBig < fileoff || offBig + size > fileoff + filesize)
            fail(format, 'SectionOutOfBounds', `section ${sSegname},${sectname} outside parent segment [${fileoff}, ${fileoff + filesize})`);
          if (addr < vmaddr || (offBig - fileoff) !== (addr - vmaddr))
            fail(format, 'SectionOutOfBounds', `section ${sSegname},${sectname} offset delta does not match addr delta`);
          const minFileAlign = align <= 3 ? (1 << align) : 8;
          if ((offset % minFileAlign) !== 0)
            fail(format, 'InvalidAlignment', `section ${sSegname},${sectname} offset ${offset} not aligned to ${minFileAlign}`);
          regions.push({
            start: offset,
            end: offset + Number(size),
            label: `section:${sSegname},${sectname}`,
          });
          relocatableSections.push({
            label: `${sSegname},${sectname}`,
            addr,
            end: addr + size,
            size,
          });
        }

        if (nreloc > 0) {
          if (isZerofill)
            fail(format, 'RelocationOutOfBounds', `zerofill section ${sSegname},${sectname} cannot carry relocations`);
          const relBytes = nreloc * MACH_RELOC_SIZE;
          if (reloff < cmdsEnd || reloff + relBytes > buf.byteLength)
            fail(format, 'RelocationOutOfBounds', `section ${sSegname},${sectname} relocations out of bounds`);
          regions.push({
            start: reloff,
            end: reloff + relBytes,
            label: `relocs:${sSegname},${sectname}`,
          });
          pendingRelocs.push({ label: `${sSegname},${sectname}`, reloff, nreloc, size });
        } else if (reloff !== 0) {
          fail(format, 'RelocationOutOfBounds', `section ${sSegname},${sectname} has reloff=${reloff} with nreloc=0`);
        }

        sections.push({
          index: sections.length + 1,
          sectname,
          segname: sSegname,
          addr,
          size,
          offset,
          align,
          reloff,
          nreloc,
          flags: sflags,
        });
      }
    } else if (cmd === LC_SYMTAB) {
      if (symtab !== null)
        fail(format, 'DuplicateLoadCommand', 'multiple LC_SYMTAB commands in one object');
      if (cmdsize !== LC_SYMTAB_SIZE)
        fail(format, 'InvalidLoadCommandSize', `LC_SYMTAB cmdsize ${cmdsize} != ${LC_SYMTAB_SIZE}`);

      const symoff = buf.readUInt32LE(pos + 8);
      const nsyms = buf.readUInt32LE(pos + 12);
      const stroff = buf.readUInt32LE(pos + 16);
      const strsize = buf.readUInt32LE(pos + 20);

      if (nsyms > 0) {
        const symBytes = nsyms * NLIST_64_SIZE;
        if (symoff < cmdsEnd || symoff + symBytes > buf.byteLength)
          fail(format, 'TruncatedSymbolTable', `LC_SYMTAB symbols [${symoff}, ${symoff + symBytes}) out of bounds`);
        regions.push({ start: symoff, end: symoff + symBytes, label: 'symtab' });
      }
      if (strsize > 0) {
        if (stroff < cmdsEnd || stroff + strsize > buf.byteLength)
          fail(format, 'TruncatedStringTable', `LC_SYMTAB strings [${stroff}, ${stroff + strsize}) out of bounds`);
        if (buf[stroff + strsize - 1] !== 0)
          fail(format, 'UnterminatedStringTable', 'Mach-O string table does not end with NUL byte');
        regions.push({ start: stroff, end: stroff + strsize, label: 'strtab' });
      }
      symtab = { symoff, nsyms, stroff, strsize, symbols: [] };
    } else if (cmd === LC_DYSYMTAB) {
      if (dysymtab !== null)
        fail(format, 'DuplicateLoadCommand', 'multiple LC_DYSYMTAB commands in one object');
      if (cmdsize !== LC_DYSYMTAB_SIZE)
        fail(format, 'InvalidLoadCommandSize', `LC_DYSYMTAB cmdsize ${cmdsize} != ${LC_DYSYMTAB_SIZE}`);
      dysymtab = {
        ilocalsym: buf.readUInt32LE(pos + 8),
        nlocalsym: buf.readUInt32LE(pos + 12),
        iextdefsym: buf.readUInt32LE(pos + 16),
        nextdefsym: buf.readUInt32LE(pos + 20),
        iundefsym: buf.readUInt32LE(pos + 24),
        nundefsym: buf.readUInt32LE(pos + 28),
        indirectsymoff: buf.readUInt32LE(pos + 56),
        nindirectsyms: buf.readUInt32LE(pos + 60),
        extreloff: buf.readUInt32LE(pos + 64),
        nextrel: buf.readUInt32LE(pos + 68),
        locreloff: buf.readUInt32LE(pos + 72),
        nlocrel: buf.readUInt32LE(pos + 76),
      };
    }

    pos += cmdsize;
    sumCmdSize += cmdsize;
  }

  if (sumCmdSize !== sizeofcmds)
    fail(format, 'SizeOfCmdsMismatch', `sum of cmdsize (${sumCmdSize}) != header sizeofcmds (${sizeofcmds})`);

  if (dysymtab !== null) {
    if (symtab === null)
      fail(format, 'MissingSymbolTable', 'LC_DYSYMTAB requires LC_SYMTAB');
    if ((dysymtab.nlocalsym > 0 && dysymtab.ilocalsym + dysymtab.nlocalsym > symtab.nsyms) ||
        (dysymtab.nextdefsym > 0 && dysymtab.iextdefsym + dysymtab.nextdefsym > symtab.nsyms) ||
        (dysymtab.nundefsym > 0 && dysymtab.iundefsym + dysymtab.nundefsym > symtab.nsyms))
      fail(format, 'TruncatedSymbolTable', 'LC_DYSYMTAB symbol range exceeds LC_SYMTAB nsyms');
    if (dysymtab.nindirectsyms > 0) {
      const end = dysymtab.indirectsymoff + dysymtab.nindirectsyms * 4;
      if (dysymtab.indirectsymoff < cmdsEnd || end > buf.byteLength)
        fail(format, 'TruncatedSymbolTable', 'LC_DYSYMTAB indirect symbol table out of bounds');
      regions.push({ start: dysymtab.indirectsymoff, end, label: 'dysymtab:indirectsyms' });
    }
    if (dysymtab.nextrel > 0) {
      const end = dysymtab.extreloff + dysymtab.nextrel * MACH_RELOC_SIZE;
      if (dysymtab.extreloff < cmdsEnd || end > buf.byteLength)
        fail(format, 'RelocationOutOfBounds', 'LC_DYSYMTAB external relocations out of bounds');
      regions.push({ start: dysymtab.extreloff, end, label: 'dysymtab:extrel' });
      pendingRelocs.push({
        label: 'dysymtab:extrel',
        reloff: dysymtab.extreloff,
        nreloc: dysymtab.nextrel,
        isDysymtab: true,
      });
    }
    if (dysymtab.nlocrel > 0) {
      const end = dysymtab.locreloff + dysymtab.nlocrel * MACH_RELOC_SIZE;
      if (dysymtab.locreloff < cmdsEnd || end > buf.byteLength)
        fail(format, 'RelocationOutOfBounds', 'LC_DYSYMTAB local relocations out of bounds');
      regions.push({ start: dysymtab.locreloff, end, label: 'dysymtab:locrel' });
      pendingRelocs.push({
        label: 'dysymtab:locrel',
        reloff: dysymtab.locreloff,
        nreloc: dysymtab.nlocrel,
        isDysymtab: true,
      });
    }
  }

  checkNoOverlaps(regions, format);

  // Validate symbol table entries against section count and string table.
  if (symtab !== null && symtab.nsyms > 0) {
    for (let i = 0; i < symtab.nsyms; i++) {
      const eOff = symtab.symoff + i * NLIST_64_SIZE;
      const nStrx = buf.readUInt32LE(eOff);
      const nType = buf[eOff + 4];
      const nSect = buf[eOff + 5];
      const nDesc = buf.readUInt16LE(eOff + 6);
      const nValue = buf.readBigUInt64LE(eOff + 8);

      let name = '';
      if (nStrx !== 0) {
        if (nStrx >= symtab.strsize)
          fail(format, 'InvalidStringTableOffset', `symbol ${i} n_strx=${nStrx} >= strsize=${symtab.strsize}`);
        name = readCStringInRange(buf, symtab.stroff + nStrx, symtab.stroff + symtab.strsize, format, `symbol[${i}]`);
      }
      if ((nType & N_STAB) === 0 && (nType & N_TYPE) === N_SECT) {
        if (nSect === 0 || nSect > sections.length)
          fail(format, 'InvalidSymbolSection', `symbol ${i} (${name}) references invalid section ${nSect}`);
      }
      symtab.symbols.push({ index: i, name, type: nType, sect: nSect, desc: nDesc, value: nValue });
    }
  }

  // Validate section relocation widths, types, pairing, and symbol/section references.
  for (const rel of pendingRelocs) {
    for (let r = 0; r < rel.nreloc; r++) {
      const rOff = rel.reloff + r * MACH_RELOC_SIZE;
      const rAddr = buf.readInt32LE(rOff);
      const word = buf.readUInt32LE(rOff + 4);
      const rSymNum = word & 0x00ffffff;
      const rPcrel = (word >>> 24) & 1;
      const rLength = (word >>> 25) & 0x03;
      const rExtern = (word >>> 27) & 1;
      const rType = (word >>> 28) & 0x0f;
      const relocWidth = 1 << rLength;

      if (rType > ARM64_RELOC_AUTHENTICATED_POINTER)
        fail(format, 'InvalidRelocationType', `${rel.label} reloc ${r} has reserved ARM64 type ${rType}`);
      if (rType === ARM64_RELOC_BRANCH26 && rLength !== 2)
        fail(format, 'InvalidRelocationType', `${rel.label} reloc ${r} ARM64_RELOC_BRANCH26 requires r_length=2 (4 bytes), got ${rLength}`);
      if (rel.isDysymtab) {
        if (rAddr < 0 || firstSegVmaddr === null)
          fail(format, 'RelocationOutOfBounds', `${rel.label} reloc ${r} offset ${rAddr} outside section bounds`);
        const relStart = firstSegVmaddr + BigInt(rAddr);
        const relEnd = relStart + BigInt(relocWidth);
        const enclosing = relocatableSections.find(s => relStart >= s.addr && relEnd <= s.end);
        if (!enclosing)
          fail(format, 'RelocationOutOfBounds', `${rel.label} reloc ${r} range [${rAddr}, ${BigInt(rAddr) + BigInt(relocWidth)}) outside any non-zerofill section`);
      } else if (rAddr < 0 || BigInt(rAddr) + BigInt(relocWidth) > rel.size)
        fail(format, 'RelocationOutOfBounds', `${rel.label} reloc ${r} range [${rAddr}, ${BigInt(rAddr) + BigInt(relocWidth)}) outside section size ${rel.size}`);
      if (rType === ARM64_RELOC_BRANCH26 && (rAddr & 3) !== 0)
        fail(format, 'InvalidAlignment', `${rel.label} reloc ${r} ARM64_RELOC_BRANCH26 offset ${rAddr} is not 4-byte aligned`);

      if (rType === ARM64_RELOC_ADDEND) {
        if (rExtern !== 0 || rPcrel !== 0 || rLength !== 2)
          fail(format, 'InvalidRelocationType', `${rel.label} reloc ${r} malformed ARM64_RELOC_ADDEND`);
        if (r + 1 >= rel.nreloc)
          fail(format, 'InvalidRelocationType', `${rel.label} reloc ${r} orphaned ARM64_RELOC_ADDEND at end of table`);
        const nextOff = rel.reloff + (r + 1) * MACH_RELOC_SIZE;
        const nextAddr = buf.readInt32LE(nextOff);
        const nextWord = buf.readUInt32LE(nextOff + 4);
        const nextType = (nextWord >>> 28) & 0x0f;
        if (nextAddr !== rAddr || !ARM64_ADDEND_TARGETS.has(nextType))
          fail(format, 'InvalidRelocationType', `${rel.label} reloc ${r} orphaned ARM64_RELOC_ADDEND not paired with BRANCH26/PAGE21/PAGEOFF12`);
      } else if (rType === ARM64_RELOC_SUBTRACTOR) {
        if (r + 1 >= rel.nreloc)
          fail(format, 'InvalidRelocationType', `${rel.label} reloc ${r} orphaned ARM64_RELOC_SUBTRACTOR at end of table`);
        const nextOff = rel.reloff + (r + 1) * MACH_RELOC_SIZE;
        const nextAddr = buf.readInt32LE(nextOff);
        const nextWord = buf.readUInt32LE(nextOff + 4);
        const nextLength = (nextWord >>> 25) & 0x03;
        const nextType = (nextWord >>> 28) & 0x0f;
        if (nextAddr !== rAddr || nextLength !== rLength || nextType !== ARM64_RELOC_UNSIGNED)
          fail(format, 'InvalidRelocationType', `${rel.label} reloc ${r} orphaned ARM64_RELOC_SUBTRACTOR not paired with ARM64_RELOC_UNSIGNED`);
      }

      if (rExtern === 1) {
        if (!symtab)
          fail(format, 'MissingSymbolTable', `${rel.label} reloc ${r} requires LC_SYMTAB`);
        if (rSymNum >= symtab.nsyms)
          fail(format, 'InvalidRelocationSymbol', `${rel.label} reloc ${r} targets invalid symbol ${rSymNum}`);
      } else if (rType !== ARM64_RELOC_ADDEND) {
        if (rSymNum === 0 || rSymNum > sections.length)
          fail(format, 'InvalidRelocationSymbol', `${rel.label} reloc ${r} targets invalid section ${rSymNum}`);
      }
    }
  }

  return {
    ok: true,
    format,
    magic,
    cputype,
    cpusubtype,
    filetype,
    ncmds,
    sizeofcmds,
    flags,
    fileSize: buf.byteLength,
    sections,
    symtab,
  };
}

function validateObject(input) {
  const buf = asBuffer(input, 'auto');
  if (buf.byteLength >= 4 && buf.readUInt32LE(0) === MH_MAGIC_64)
    return validateMachoArm64(buf);
  if (buf.byteLength >= 2 && buf.readUInt16LE(0) === IMAGE_FILE_MACHINE_AMD64)
    return validateCoffX64(buf);
  fail('auto', 'UnknownObjectFormat', 'buffer is neither a COFF x64 nor a Mach-O 64-bit object');
}

function wrapCheck(fn) {
  return function checked(input) {
    try {
      return fn(input);
    } catch (err) {
      if (err instanceof PrelinkValidationError)
        return { ok: false, format: err.format, code: err.code, message: err.message };
      throw err;
    }
  };
}

module.exports = {
  IMAGE_FILE_MACHINE_AMD64,
  MH_MAGIC_64,
  CPU_TYPE_ARM64,
  MH_OBJECT,
  LC_SEGMENT_64,
  LC_SYMTAB,
  LC_DYSYMTAB,
  PrelinkValidationError,
  validateCoffX64,
  validateMachoArm64,
  validateObject,
  checkCoffX64: wrapCheck(validateCoffX64),
  checkMachoArm64: wrapCheck(validateMachoArm64),
  checkObject: wrapCheck(validateObject),
};
