'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  IMAGE_FILE_MACHINE_AMD64,
  MH_MAGIC_64,
  CPU_TYPE_ARM64,
  MH_OBJECT,
  LC_SEGMENT_64,
  LC_SYMTAB,
  PrelinkValidationError,
  validateCoffX64,
  validateMachoArm64,
  validateObject,
  checkCoffX64,
  checkMachoArm64,
} = require('./bootstrap/prelink-validate');

function reject(code, action) {
  assert.throws(action, err => err instanceof PrelinkValidationError && err.code === code,
    `expected PrelinkValidationError(${code})`);
}

// Faithful interpreter for the bootstrap system dialect (matching bootstrap/seed.js)
// used to run bootstrap/pack.runelle directly on real seed.js x64 blobs offline.
function runBootstrapPack(packSource, inputBytes) {
  const tokens = packSource.match(/[a-z]+|Int|[0-9]+|[^ \t\r\n]/g);
  let i = 0;
  const take = t => {
    if (tokens[i++] !== t) throw new Error(`expected ${t} near ${tokens.slice(i - 3, i + 3).join(' ')}`);
  };
  const arts = new Map();
  function parseExpr() {
    const t = tokens[i++];
    if (/^\d+$/.test(t)) return { op: 'const', v: Number(t) | 0 };
    if (t === '-') return { op: 'const', v: (-Number(tokens[i++])) | 0 };
    take('(');
    const args = [];
    if (tokens[i] !== ')') {
      args.push(parseExpr());
      while (tokens[i] === ',') { i++; args.push(parseExpr()); }
    }
    take(')');
    return { op: 'call', name: t, args };
  }
  function parseBlock(outer) {
    take('{');
    const stmts = [];
    while (tokens[i] !== '}' && tokens[i] !== 'return') {
      const t = tokens[i];
      if (t === 'if' || t === 'while') {
        i++;
        const cond = parseExpr();
        const yes = parseBlock(false);
        let no = null;
        if (t === 'if') { take('else'); no = parseBlock(false); }
        stmts.push({ op: t, cond, yes, no });
      } else {
        stmts.push({ op: 'expr', expr: parseExpr() });
      }
    }
    let ret = null;
    if (outer) { take('return'); ret = parseExpr(); }
    take('}');
    return { stmts, ret };
  }
  take('system');
  while (i < tokens.length) {
    take('art');
    const name = tokens[i++];
    for (const t of ['(', ')', '-', '>', 'Int']) take(t);
    arts.set(name, parseBlock(true));
  }

  const cells = new Int32Array(1048576);
  let readPos = 0;
  const out = [];
  let aborted = null;
  function evalExpr(node) {
    if (node.op === 'const') return node.v;
    const { name, args } = node;
    if (arts.has(name)) return evalBlock(arts.get(name));
    if (name === 'read') return readPos < inputBytes.length ? inputBytes[readPos++] : -1;
    const a = evalExpr(args[0]);
    if (name === 'get') return cells[a >>> 0];
    if (name === 'write') { out.push(a & 0xff); return 0; }
    if (name === 'abort') { aborted = a || 1; throw { abort: aborted }; }
    const b = evalExpr(args[1]);
    if (name === 'put') { cells[a >>> 0] = b | 0; return 0; }
    if (name === 'add') return (a + b) | 0;
    if (name === 'sub') return (a - b) | 0;
    if (name === 'mul') return Math.imul(a, b) | 0;
    if (name === 'band') return (a & b) | 0;
    if (name === 'shr') return (a >>> (b & 31)) | 0;
    if (name === 'eq') return a === b ? 1 : 0;
    if (name === 'lt') return a < b ? 1 : 0;
    throw new Error(`unknown op ${name}`);
  }
  function evalBlock(blk) {
    for (const s of blk.stmts) {
      if (s.op === 'expr') evalExpr(s.expr);
      else if (s.op === 'if') evalBlock(evalExpr(s.cond) !== 0 ? s.yes : s.no);
      else if (s.op === 'while') while (evalExpr(s.cond) !== 0) evalBlock(s.yes);
    }
    return blk.ret ? evalExpr(blk.ret) : 0;
  }
  try {
    const status = evalBlock(arts.get('main'));
    return { status, output: Buffer.from(out) };
  } catch (e) {
    if (e && typeof e.abort === 'number') return { status: e.abort, output: Buffer.from(out) };
    throw e;
  }
}

// Build a valid minimal COFF x64 fixture with configurable sections, relocs, symbols, and strings.
function buildCoffFixture({
  rawText = Buffer.from([0x48, 0x31, 0xc0, 0xc3]), // xor rax, rax; ret
  relocs = [{ virtualAddress: 0, symbolIndex: 0, type: 0x04 }],
  longSymbol = true,
  withAuxSymbol = true,
} = {}) {
  const numSections = 1;
  const headerAndSects = 20 + numSections * 40; // 60 (4-byte aligned)
  const rawOff = headerAndSects;
  const rawPadded = Math.ceil(rawText.length / 4) * 4;
  const relocOff = relocs.length > 0 ? rawOff + rawPadded : 0;
  const relocBytes = relocs.length * 10;
  const symOff = rawOff + rawPadded + relocBytes;

  const strEntries = longSymbol ? Buffer.from('runelle_long_entry_symbol\0', 'ascii') : Buffer.alloc(0);
  const strTableSize = 4 + strEntries.length;
  const numSymbols = (withAuxSymbol ? 2 : 1) + (longSymbol ? 1 : 0);
  const symBytes = numSymbols * 18;
  const totalSize = symOff + symBytes + strTableSize;
  const buf = Buffer.alloc(totalSize);

  // COFF File Header.
  buf.writeUInt16LE(IMAGE_FILE_MACHINE_AMD64, 0);
  buf.writeUInt16LE(numSections, 2);
  buf.writeUInt32LE(0, 4);
  buf.writeUInt32LE(symOff, 8);
  buf.writeUInt32LE(numSymbols, 12);
  buf.writeUInt16LE(0, 16); // SizeOfOptionalHeader = 0
  buf.writeUInt16LE(0, 18);

  // Section 1: .text
  buf.write('.text', 20, 'ascii');
  buf.writeUInt32LE(rawText.length, 36);
  buf.writeUInt32LE(rawOff, 40);
  buf.writeUInt32LE(relocOff, 44);
  buf.writeUInt16LE(relocs.length, 52);
  buf.writeUInt32LE(0x60500020, 56);
  rawText.copy(buf, rawOff);

  for (let i = 0; i < relocs.length; i++) {
    const r = relocs[i];
    const p = relocOff + i * 10;
    buf.writeUInt32LE(r.virtualAddress, p);
    buf.writeUInt32LE(r.symbolIndex, p + 4);
    buf.writeUInt16LE(r.type, p + 8);
  }

  // Symbol 0: .text section symbol (optionally with 1 auxiliary symbol record).
  let sCursor = symOff;
  buf.write('.text', sCursor, 'ascii');
  buf.writeUInt32LE(0, sCursor + 8);
  buf.writeInt16LE(1, sCursor + 12);
  buf.writeUInt16LE(0, sCursor + 14);
  buf[sCursor + 16] = 3; // IMAGE_SYM_CLASS_STATIC
  buf[sCursor + 17] = withAuxSymbol ? 1 : 0;
  sCursor += 18;
  if (withAuxSymbol) {
    buf.writeUInt32LE(rawText.length, sCursor);
    sCursor += 18;
  }
  if (longSymbol) {
    buf.writeUInt32LE(0, sCursor);
    buf.writeUInt32LE(4, sCursor + 4);
    buf.writeUInt32LE(0, sCursor + 8);
    buf.writeInt16LE(1, sCursor + 12);
    buf.writeUInt16LE(0x20, sCursor + 14);
    buf[sCursor + 16] = 2; // IMAGE_SYM_CLASS_EXTERNAL
    buf[sCursor + 17] = 0;
    sCursor += 18;
  }

  buf.writeUInt32LE(strTableSize, symOff + symBytes);
  strEntries.copy(buf, symOff + symBytes + 4);
  return { buf, rawOff, relocOff, symOff, strOff: symOff + symBytes, numSymbols };
}

// Build a valid minimal Mach-O arm64 MH_OBJECT fixture.
function buildMachoArm64Fixture() {
  const segCmdSize = 72 + 2 * 80; // 232 (8-byte aligned)
  const symCmdSize = 24;
  const sizeofcmds = segCmdSize + symCmdSize; // 256
  const fileoff = 32 + sizeofcmds; // 288 (8-byte aligned)

  const textBytes = Buffer.from([0x20, 0x00, 0x80, 0xd2, 0xc0, 0x03, 0x5f, 0xd6]); // mov x0,#1; ret
  const constBytes = Buffer.from([0x2a, 0x00, 0x00, 0x00]);
  const filesize = textBytes.length + constBytes.length; // 12

  const symoff = fileoff + filesize; // 300
  const nsyms = 1;
  const symBytes = nsyms * 16; // 16
  const stroff = symoff + symBytes; // 316
  const strBuf = Buffer.from('\0_entry\0', 'ascii'); // 8 bytes
  const totalSize = stroff + strBuf.length;
  const buf = Buffer.alloc(totalSize);

  // mach_header_64
  buf.writeUInt32LE(MH_MAGIC_64, 0);
  buf.writeUInt32LE(CPU_TYPE_ARM64, 4);
  buf.writeUInt32LE(0, 8);
  buf.writeUInt32LE(MH_OBJECT, 12);
  buf.writeUInt32LE(2, 16); // ncmds
  buf.writeUInt32LE(sizeofcmds, 20);
  buf.writeUInt32LE(0x2000, 24);
  buf.writeUInt32LE(0, 28);

  // LC_SEGMENT_64
  let pos = 32;
  buf.writeUInt32LE(LC_SEGMENT_64, pos);
  buf.writeUInt32LE(segCmdSize, pos + 4);
  buf.writeBigUInt64LE(0n, pos + 24); // vmaddr
  buf.writeBigUInt64LE(BigInt(filesize), pos + 32); // vmsize
  buf.writeBigUInt64LE(BigInt(fileoff), pos + 40);
  buf.writeBigUInt64LE(BigInt(filesize), pos + 48);
  buf.writeUInt32LE(7, pos + 56);
  buf.writeUInt32LE(7, pos + 60);
  buf.writeUInt32LE(2, pos + 64); // nsects
  buf.writeUInt32LE(0, pos + 68);

  // Section 1: __TEXT,__text
  const s1 = pos + 72;
  buf.write('__text', s1, 'ascii');
  buf.write('__TEXT', s1 + 16, 'ascii');
  buf.writeBigUInt64LE(0n, s1 + 32);
  buf.writeBigUInt64LE(BigInt(textBytes.length), s1 + 40);
  buf.writeUInt32LE(fileoff, s1 + 48);
  buf.writeUInt32LE(2, s1 + 52); // align 2^2 = 4
  buf.writeUInt32LE(0, s1 + 56);
  buf.writeUInt32LE(0, s1 + 60);
  buf.writeUInt32LE(0x80000400, s1 + 64);

  // Section 2: __TEXT,__const
  const s2 = s1 + 80;
  buf.write('__const', s2, 'ascii');
  buf.write('__TEXT', s2 + 16, 'ascii');
  buf.writeBigUInt64LE(BigInt(textBytes.length), s2 + 32);
  buf.writeBigUInt64LE(BigInt(constBytes.length), s2 + 40);
  buf.writeUInt32LE(fileoff + textBytes.length, s2 + 48);
  buf.writeUInt32LE(2, s2 + 52); // align 2^2 = 4

  // LC_SYMTAB
  pos += segCmdSize;
  buf.writeUInt32LE(LC_SYMTAB, pos);
  buf.writeUInt32LE(symCmdSize, pos + 4);
  buf.writeUInt32LE(symoff, pos + 8);
  buf.writeUInt32LE(nsyms, pos + 12);
  buf.writeUInt32LE(stroff, pos + 16);
  buf.writeUInt32LE(strBuf.length, pos + 20);

  textBytes.copy(buf, fileoff);
  constBytes.copy(buf, fileoff + textBytes.length);

  // nlist_64: _entry in section 1
  buf.writeUInt32LE(1, symoff); // n_strx
  buf[symoff + 4] = 0x0f; // N_SECT | N_EXT
  buf[symoff + 5] = 1; // n_sect
  buf.writeUInt16LE(0, symoff + 6);
  buf.writeBigUInt64LE(0n, symoff + 8);

  strBuf.copy(buf, stroff);
  return { buf, s1, s2, symCmdPos: 32 + segCmdSize, symoff, stroff, strLen: strBuf.length, fileoff };
}

test('validates real bootstrap/seed.js blobs packed through bootstrap/pack.runelle', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-prelink-coff-'));
  try {
    const packSource = fs.readFileSync('bootstrap/pack.runelle', 'latin1');
    for (const [srcFile, binName] of [
      ['bootstrap/compiler.runelle', 'stage1.bin'],
      ['bootstrap/pack.runelle', 'pack.bin'],
    ]) {
      const binPath = path.join(tmp, binName);
      execFileSync(process.execPath, ['bootstrap/seed.js', srcFile, binPath], { stdio: 'pipe' });
      const blob = fs.readFileSync(binPath);
      assert.ok(blob.length > 0);

      const packed = runBootstrapPack(packSource, blob);
      assert.equal(packed.status, 0);
      assert.equal(packed.output.length, blob.length + 82);

      const objPath = path.join(tmp, binName.replace('.bin', '.obj'));
      fs.writeFileSync(objPath, packed.output);

      const result = validateObject(fs.readFileSync(objPath));
      assert.equal(result.ok, true);
      assert.equal(result.format, 'coff-x64');
      assert.equal(result.machine, IMAGE_FILE_MACHINE_AMD64);
      assert.equal(result.sections.length, 1);
      assert.equal(result.sections[0].name, '.text');
      assert.equal(result.sections[0].sizeOfRawData, blob.length);
      assert.equal(result.sections[0].pointerToRawData, 60);
      assert.equal(result.sections[0].alignment, 16);
      assert.equal(result.symbols.length, 1);
      assert.equal(result.symbols[0].name, 'blobcode');
      assert.equal(result.symbols[0].sectionNumber, 1);
      assert.equal(result.stringTableSize, 4);
    }

    // Verify pack.runelle empty input rejection (exit 4, 0 output bytes) and binary bytes (NUL, CR, LF, 0x1a, 0xff).
    const empty = runBootstrapPack(packSource, Buffer.alloc(0));
    assert.equal(empty.status, 4);
    assert.equal(empty.output.length, 0);

    const tricky = Buffer.from([0x00, 0x0a, 0x0d, 0x1a, 0xff, 0xc3]);
    const packedTricky = runBootstrapPack(packSource, tricky);
    assert.equal(packedTricky.status, 0);
    assert.equal(validateCoffX64(packedTricky.output).sections[0].sizeOfRawData, tricky.length);
    assert.deepEqual(packedTricky.output.subarray(60, 60 + tricky.length), tricky);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('COFF x64 positive fixture with relocations, aux symbols, and long string names plus corrupt negatives', () => {
  const { buf, relocOff, symOff, strOff } = buildCoffFixture();
  const valid = validateCoffX64(buf);
  assert.equal(valid.ok, true);
  assert.equal(valid.symbols.length, 2);
  assert.equal(valid.symbols[0].auxCount, 1);
  assert.equal(valid.symbols[1].name, 'runelle_long_entry_symbol');
  assert.equal(valid.totalRelocations, 1);

  // Truncated header.
  reject('TruncatedHeader', () => validateCoffX64(buf.subarray(0, 19)));

  // Wrong machine (i386 0x014c).
  const wrongMachine = Buffer.from(buf);
  wrongMachine.writeUInt16LE(0x014c, 0);
  reject('InvalidMachine', () => validateCoffX64(wrongMachine));

  // Non-zero optional header on relocatable object.
  const withOpt = Buffer.from(buf);
  withOpt.writeUInt16LE(240, 16);
  reject('UnexpectedOptionalHeader', () => validateCoffX64(withOpt));

  // Zero sections.
  const zeroSec = Buffer.from(buf);
  zeroSec.writeUInt16LE(0, 2);
  reject('InvalidSectionCount', () => validateCoffX64(zeroSec));

  // Truncated section table.
  const truncSec = Buffer.from(buf);
  truncSec.writeUInt16LE(50, 2);
  reject('TruncatedSectionTable', () => validateCoffX64(truncSec));

  // Overlapping section & relocation region (point relocs into .text raw data).
  const overlap = Buffer.from(buf);
  overlap.writeUInt32LE(60, 44);
  reject('OverlappingRegion', () => validateCoffX64(overlap));

  // Unaligned PointerToRawData (61 is not 4-byte aligned).
  const unaligned = Buffer.from(buf);
  unaligned.writeUInt32LE(61, 40);
  reject('InvalidAlignment', () => validateCoffX64(unaligned));

  // Invalid alignment code 0x0f in section characteristics.
  const badAlignBits = Buffer.from(buf);
  badAlignBits.writeUInt32LE(0x60f00020, 56);
  reject('InvalidAlignment', () => validateCoffX64(badAlignBits));

  // Out-of-bounds relocation table.
  const oobReloc = Buffer.from(buf);
  oobReloc.writeUInt16LE(500, 52);
  reject('RelocationOutOfBounds', () => validateCoffX64(oobReloc));

  // Relocation targeting out-of-range symbol index.
  const badRelocSym = Buffer.from(buf);
  badRelocSym.writeUInt32LE(99, relocOff + 4);
  reject('InvalidRelocationSymbol', () => validateCoffX64(badRelocSym));

  // Relocation targeting auxiliary symbol slot (index 1 is aux of symbol 0).
  const auxRelocSym = Buffer.from(buf);
  auxRelocSym.writeUInt32LE(1, relocOff + 4);
  reject('InvalidRelocationSymbol', () => validateCoffX64(auxRelocSym));

  // Bad auxiliary symbol count overflowing NumberOfSymbols.
  const badAux = Buffer.from(buf);
  badAux[symOff + 17] = 5;
  reject('InvalidAuxSymbolCount', () => validateCoffX64(badAux));

  // Broken string table: size < 4.
  const badStrSmall = Buffer.from(buf);
  badStrSmall.writeUInt32LE(2, strOff);
  reject('InvalidStringTable', () => validateCoffX64(badStrSmall));

  // Broken string table: extends past EOF.
  const badStrOob = Buffer.from(buf);
  badStrOob.writeUInt32LE(9999, strOff);
  reject('TruncatedStringTable', () => validateCoffX64(badStrOob));

  // Broken string table: missing trailing NUL terminator.
  const badStrNul = Buffer.from(buf);
  badStrNul[badStrNul.length - 1] = 0x41;
  reject('UnterminatedStringTable', () => validateCoffX64(badStrNul));

  // Overlapping two COFF sections (.text and .rdata pointing into the same raw bytes).
  const twoSec = Buffer.alloc(20 + 2 * 40 + 8 + 18 + 4);
  twoSec.writeUInt16LE(IMAGE_FILE_MACHINE_AMD64, 0);
  twoSec.writeUInt16LE(2, 2);
  twoSec.writeUInt32LE(108, 8);
  twoSec.writeUInt32LE(1, 12);
  twoSec.write('.text', 20, 'ascii');
  twoSec.writeUInt32LE(8, 36);
  twoSec.writeUInt32LE(100, 40);
  twoSec.writeUInt32LE(0x60500020, 56);
  twoSec.write('.rdata', 60, 'ascii');
  twoSec.writeUInt32LE(4, 76);
  twoSec.writeUInt32LE(104, 80); // overlaps [100, 108)
  twoSec.writeUInt32LE(0x40300040, 96);
  twoSec.write('blobcode', 108, 'ascii');
  twoSec.writeInt16LE(1, 120);
  twoSec.writeUInt16LE(0x20, 122);
  twoSec[124] = 2;
  twoSec.writeUInt32LE(4, 126);
  reject('OverlappingRegion', () => validateCoffX64(twoSec));

  // Non-throwing checkCoffX64 wrapper.
  const res = checkCoffX64(wrongMachine);
  assert.equal(res.ok, false);
  assert.equal(res.code, 'InvalidMachine');
});

test('Mach-O arm64 positive and corrupt negative fixture validation', () => {
  const { buf, s2, symCmdPos, symoff, stroff } = buildMachoArm64Fixture();
  const valid = validateObject(buf);
  assert.equal(valid.ok, true);
  assert.equal(valid.format, 'macho-arm64');
  assert.equal(valid.sections.length, 2);
  assert.equal(valid.symtab.symbols.length, 1);
  assert.equal(valid.symtab.symbols[0].name, '_entry');

  // Truncated header.
  reject('TruncatedHeader', () => validateMachoArm64(buf.subarray(0, 31)));

  // Wrong magic (32-bit MH_MAGIC 0xfeedface).
  const badMagic = Buffer.from(buf);
  badMagic.writeUInt32LE(0xfeedface, 0);
  reject('InvalidMagic', () => validateMachoArm64(badMagic));

  // Wrong CPU type (x86_64 0x01000007).
  const badCpu = Buffer.from(buf);
  badCpu.writeUInt32LE(0x01000007, 4);
  reject('InvalidCpuType', () => validateMachoArm64(badCpu));

  // Bad sizeofcmds: extends into segment fileoff -> OverlappingRegion.
  const badSizeOfCmds = Buffer.from(buf);
  badSizeOfCmds.writeUInt32LE(badSizeOfCmds.readUInt32LE(20) + 8, 20);
  reject('OverlappingRegion', () => validateMachoArm64(badSizeOfCmds));

  // Bad sizeofcmds extending past EOF -> TruncatedLoadCommands.
  const oobCmds = Buffer.from(buf);
  oobCmds.writeUInt32LE(buf.length + 16, 20);
  reject('TruncatedLoadCommands', () => validateMachoArm64(oobCmds));

  // Exact sum mismatch: ncmds=1 with sizeofcmds=256, sum(232) != 256 -> SizeOfCmdsMismatch.
  const sumMismatch = Buffer.from(buf);
  sumMismatch.writeUInt32LE(1, 16);
  reject('SizeOfCmdsMismatch', () => validateMachoArm64(sumMismatch));

  // Load command cmdsize exceeding sizeofcmds -> LoadCommandBounds.
  const badCmdSize = Buffer.from(buf);
  badCmdSize.writeUInt32LE(32, symCmdPos + 4);
  reject('LoadCommandBounds', () => validateMachoArm64(badCmdSize));

  // Overlapping sections: point section 2 offset onto section 1 offset (and matching addr=0).
  const overlapSec = Buffer.from(buf);
  overlapSec.writeBigUInt64LE(0n, s2 + 32);
  overlapSec.writeUInt32LE(overlapSec.readUInt32LE(s2 - 80 + 48), s2 + 48);
  reject('OverlappingRegion', () => validateMachoArm64(overlapSec));

  // Misaligned section addr (addr=1 with align 2^2=4).
  const badAlign = Buffer.from(buf);
  badAlign.writeBigUInt64LE(1n, s2 + 32);
  reject('InvalidAlignment', () => validateMachoArm64(badAlign));

  // Out-of-bounds LC_SYMTAB symbol table.
  const badSym = Buffer.from(buf);
  badSym.writeUInt32LE(100, symCmdPos + 12);
  reject('TruncatedSymbolTable', () => validateMachoArm64(badSym));

  // Out-of-bounds LC_SYMTAB string table.
  const badStr = Buffer.from(buf);
  badStr.writeUInt32LE(999, symCmdPos + 20);
  reject('TruncatedStringTable', () => validateMachoArm64(badStr));

  // Unterminated LC_SYMTAB string table.
  const badStrNul = Buffer.from(buf);
  badStrNul[badStrNul.length - 1] = 0x58;
  reject('UnterminatedStringTable', () => validateMachoArm64(badStrNul));

  // Symbol with out-of-range n_strx.
  const badStrx = Buffer.from(buf);
  badStrx.writeUInt32LE(99, symoff);
  reject('InvalidStringTableOffset', () => validateMachoArm64(badStrx));

  // Symbol referencing invalid section number.
  const badSect = Buffer.from(buf);
  badSect[symoff + 5] = 9;
  reject('InvalidSymbolSection', () => validateMachoArm64(badSect));

  // Non-throwing checkMachoArm64 wrapper.
  const res = checkMachoArm64(badCpu);
  assert.equal(res.ok, false);
  assert.equal(res.code, 'InvalidCpuType');
});

test('validates real clang-compiled Darwin arm64 Mach-O object in temp dir', { skip: !(process.platform === 'darwin' && process.arch === 'arm64') }, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-prelink-macho-'));
  try {
    const cPath = path.join(tmp, 'unit.c');
    const oPath = path.join(tmp, 'unit.o');
    fs.writeFileSync(cPath, [
      '#include <stdint.h>',
      'static const int32_t k_vals[4] = { 10, 20, 30, 40 };',
      'int32_t add_val(int32_t i, int32_t x) { return k_vals[i & 3] + x; }',
      'int32_t run_entry(int32_t a) { return add_val(a, 5); }',
      '',
    ].join('\n'));
    execFileSync('clang', ['-c', '-arch', 'arm64', '-O2', cPath, '-o', oPath], { stdio: 'pipe' });
    const objBytes = fs.readFileSync(oPath);
    const res = validateObject(objBytes);
    assert.equal(res.ok, true);
    assert.equal(res.format, 'macho-arm64');
    assert.equal(res.cputype, CPU_TYPE_ARM64);
    assert.ok(res.sections.length >= 2);
    assert.ok(res.symtab && res.symtab.nsyms >= 2);
    assert.ok(res.symtab.symbols.some(s => s.name === '_run_entry'));
    assert.ok(res.symtab.symbols.some(s => s.name === '_add_val'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
