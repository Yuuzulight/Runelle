'use strict';

// Direct Windows x64 (MS x64 ABI) PE/COFF .obj emitter for module-bytes.
//
// Public MSVC C prototype (16-byte struct returned via hidden first pointer arg):
//   typedef struct { int64_t result; uint64_t remaining; } observation;
//   observation runelle_bytes(uint32_t fuel, const uint8_t *frame);
//
// MS x64 ABI mapping at entry:
//   rcx = hidden sret pointer (observation *out)
//   edx = initial fuel budget (0..10000)
//   r8  = immutable read-only pointer to owned 264-byte Version-1 snapshot frame
//   rax = returns sret pointer (rcx)
//   [out+0] = signed i64 result (sign-extended i32) or fault code 0x80000000..0x80000003
//   [out+8] = remaining fuel (0..10000)
//
// Callee-saved register contract:
//   Saves and restores rbp, rdi, and r13 unconditionally.
//   Never modifies rbx, rsi, r12, r14, or r15.
//   Reserves 32-byte MS x64 shadow space below local saves with 16-byte stack alignment.
//   Inside compiled frames, r13 holds the immutable frame pointer (read-only).
//
// Note: Windows MSVC linking and hardware execution require a Windows x64 host;
// on Linux x64, generated PE/COFF .obj files are verified structurally and with
// GNU binutils objdump (pe-x86-64).
const { MAX_FUEL, MAX_REPEAT } = require('../../../ir/schema');
const { EXTENDED_LIMITS, resolveLimits, lowerModuleBytes } = require('./plan');
const { SYMBOL_NAME, MAX_TEXT, MAX_TEXT_EXTENDED, frameSizeFor } = require('./linux-x64');

const IMAGE_FILE_MACHINE_AMD64 = 0x8664;
const IMAGE_SCN_CNT_CODE = 0x00000020;
const IMAGE_SCN_ALIGN_16BYTES = 0x00500000;
const IMAGE_SCN_MEM_EXECUTE = 0x20000000;
const IMAGE_SCN_MEM_READ = 0x40000000;
const IMAGE_SYM_CLASS_EXTERNAL = 2;
const IMAGE_SYM_CLASS_STATIC = 3;
const IMAGE_SYM_DTYPE_FUNCTION = 0x20;
const TEXT_CHARACTERISTICS =
  IMAGE_SCN_CNT_CODE | IMAGE_SCN_ALIGN_16BYTES | IMAGE_SCN_MEM_EXECUTE | IMAGE_SCN_MEM_READ;

function encodeWin64X64(frames, options) {
  const limits = resolveLimits(options);
  const maxText = limits === EXTENDED_LIMITS ? MAX_TEXT_EXTENDED : MAX_TEXT;
  const bytes = [], fixups = [], labels = new Map();
  const emit = hex => bytes.push(...Buffer.from(hex, 'hex'));
  const word = n => bytes.push(n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255);
  function branch(op, name) {
    emit(op);
    fixups.push([bytes.length, name]);
    word(0);
  }
  const mark = name => labels.set(name, bytes.length);

  function access(opcode, modrm8, slot) {
    if (!Number.isInteger(slot) || slot < 0 || slot >= limits.maxSlots) {
      throw Error('Bad module bytes slot: ' + slot);
    }
    const disp = -4 * (slot + 1);
    emit(opcode);
    if (disp >= -128) {
      bytes.push(modrm8, disp & 255);
    } else {
      bytes.push(modrm8 + 0x40);
      word(disp);
    }
  }
  const loadEax = slot => access('8b', 0x45, slot);
  const loadEcx = slot => access('8b', 0x4d, slot);
  const storeEax = slot => access('89', 0x45, slot);

  function block({ steps, result, results }, storeOuts = null, numParams = 0) {
    for (const s of steps) {
      if (s.cost) {
        if (s.cost <= 127) { emit('83ef'); bytes.push(s.cost); }
        else { emit('81ef'); word(s.cost); }
        branch('0f82', 'limit');
      }
      if (s.op === 'charge') continue;
      if (s.op === 'const') { emit('b8'); word(s.value); }
      else if (s.op === 'input') { emit('b800000000'); }
      else if (s.op === 'length') { emit('418b4504'); }
      else if (s.op === 'byte') {
        loadEax(s.right);
        emit('85c0'); branch('0f88', 'bounds');
        emit('413b4504'); branch('0f8d', 'bounds');
        emit('410fb6440508');
      } else if (s.op === 'param') {
        const disp = 16 + 8 * s.param;
        if (disp <= 127) { emit('8b45'); bytes.push(disp); }
        else { emit('8b85'); word(disp); }
      } else if (s.op === 'repeat' && s.outs) {
        const loop = Symbol(), exit = Symbol();
        const k = s.outs.length;
        const bufBytes = Math.ceil((k * 4) / 16) * 16;
        const argsBytes = Math.ceil((k + 2) / 2) * 16;
        const total = bufBytes + argsBytes;
        loadEcx(s.count);
        emit('81f9'); word(MAX_REPEAT); branch('0f87', 'badCount');
        emit('4881ec'); word(total);
        emit('4c8d9c24'); word(argsBytes);
        emit('4c899c24'); word(8 * (k + 1));
        for (let j = 0; j < k; j++) {
          loadEax(s.seeds[j]);
          emit('48898424'); word(8 * j);
        }
        emit('48c78424'); word(8 * k); word(0);
        mark(loop);
        loadEcx(s.count);
        emit('398c24'); word(8 * k); branch('0f83', exit);
        branch('e8', s.callee); branch('0f82', 'fault_done');
        for (let j = 0; j < k; j++) {
          emit('8b8424'); word(argsBytes + 4 * j);
          emit('898424'); word(8 * j);
        }
        emit('ff8424'); word(8 * k);
        branch('e9', loop);
        mark(exit);
        for (let j = 0; j < k; j++) {
          emit('8b8424'); word(8 * j);
          storeEax(s.outs[j]);
        }
        emit('4881c4'); word(total);
        continue;
      } else if (s.op === 'repeat') {
        const loop = Symbol(), exit = Symbol();
        loadEcx(s.count);
        emit('81f9'); word(MAX_REPEAT); branch('0f87', 'badCount');
        loadEax(s.seed);
        emit('6a0050');
        mark(loop);
        loadEcx(s.count);
        emit('394c2408'); branch('0f83', exit);
        branch('e8', s.callee); branch('0f82', 'fault_done');
        emit('890424ff442408');
        branch('e9', loop);
        mark(exit);
        emit('584883c408');
      } else if (s.op === 'call' && s.outs) {
        const k = s.outs.length;
        const n = s.args.length;
        const bufBytes = Math.ceil((k * 4) / 16) * 16;
        emit('4883ec'); bytes.push(bufBytes);
        emit('4989e3');
        const pad = (n + 1) % 2;
        if (pad) emit('6a00');
        emit('4153');
        for (let i = n - 1; i >= 0; i--) { loadEax(s.args[i]); emit('50'); }
        branch('e8', s.callee);
        branch('0f82', 'fault_done');
        const pop = 8 * (n + 1 + pad);
        if (pop <= 127) { emit('4883c4'); bytes.push(pop); }
        else { emit('4881c4'); word(pop); }
        for (let j = 0; j < k; j++) {
          emit('8b4424'); bytes.push(4 * j);
          storeEax(s.outs[j]);
        }
        emit('4883c4'); bytes.push(bufBytes);
        continue;
      } else if (s.op === 'call') {
        const n = s.args.length;
        if (n % 2) emit('6a00');
        for (let i = n - 1; i >= 0; i--) { loadEax(s.args[i]); emit('50'); }
        branch('e8', s.callee);
        branch('0f82', 'fault_done');
        if (n) {
          const pop = 8 * (n + (n % 2));
          if (pop <= 127) { emit('4883c4'); bytes.push(pop); }
          else { emit('4881c4'); word(pop); }
        }
      } else if (s.op === 'if' && s.outs) {
        const alt = Symbol(), end = Symbol();
        loadEax(s.left);
        emit('85c0'); branch('0f84', alt);
        block(s.yes, s.outs); branch('e9', end);
        mark(alt); block(s.no, s.outs); mark(end);
        continue;
      } else {
        loadEax(s.left);
        if (s.op === 'if') {
          const alt = Symbol(), end = Symbol();
          emit('85c0'); branch('0f84', alt);
          block(s.yes); branch('e9', end);
          mark(alt); block(s.no); mark(end);
        } else if (s.op === 'not') {
          emit('83f001');
        } else if (s.op !== 'copy') {
          loadEcx(s.right);
          if (s.op === 'div') {
            const safe = Symbol();
            emit('85c9'); branch('0f84', 'division');
            emit('83f9ff'); branch('0f85', safe);
            emit('3d00000080'); branch('0f84', 'overflow');
            mark(safe); emit('99f7f9');
          } else if (s.op === 'lt' || s.op === 'eq') {
            emit('39c8');
            emit(s.op === 'lt' ? '0f9cc0' : '0f94c0');
            emit('0fb6c0');
          } else {
            emit({ add: '01c8', sub: '29c8', mul: '0fafc1' }[s.op]);
            branch('0f80', 'overflow');
          }
        }
      }
      storeEax(s.out);
    }
    if (storeOuts === null) {
      loadEax(result);
    } else if (Array.isArray(storeOuts)) {
      for (let j = 0; j < storeOuts.length; j++) {
        loadEax(results[j]);
        storeEax(storeOuts[j]);
      }
    } else if (storeOuts === 'sret') {
      const disp = 16 + 8 * numParams;
      if (disp <= 127) { emit('4c8b5d'); bytes.push(disp); }
      else { emit('4c8b9d'); word(disp); }
      for (let j = 0; j < results.length; j++) {
        loadEax(results[j]);
        emit('418943'); bytes.push(4 * j);
      }
    }
  }

  const entryId = frames.length - 1;
  // MS x64 outer trampoline:
  //   [rbp-8]  = saved r13
  //   [rbp-16] = saved rdi
  //   [rbp-24] = saved rcx (hidden sret pointer)
  //   [rsp+0..31] = 32-byte shadow space (total frame = 64 bytes, 16-byte aligned)
  emit('554889e54883ec40');    // push rbp; mov rbp, rsp; sub rsp, 64
  emit('4c896df8');            // mov QWORD PTR [rbp-8], r13
  emit('48897df0');            // mov QWORD PTR [rbp-16], rdi
  emit('48894de8');            // mov QWORD PTR [rbp-24], rcx
  emit('89d7');                // mov edi, edx       (fuel)
  emit('4d89c5');              // mov r13, r8        (read-only frame pointer)
  emit('81ff'); word(MAX_FUEL); branch('0f87', 'outer_limit');
  branch('e8', entryId);
  branch('0f82', 'outer_done');
  emit('4898'); branch('e9', 'outer_done'); // cdqe
  mark('outer_limit'); emit('31ff'); emit('b802000080');
  mark('outer_done');
  emit('488b4de8');            // mov rcx, QWORD PTR [rbp-24]
  emit('488901');              // mov QWORD PTR [rcx], rax
  emit('89fa');                // mov edx, edi       (zero-extends into rdx)
  emit('48895108');            // mov QWORD PTR [rcx+8], rdx
  emit('4889c8');              // mov rax, rcx       (return sret pointer)
  emit('488b7df0');            // mov rdi, QWORD PTR [rbp-16]
  emit('4c8b6df8');            // mov r13, QWORD PTR [rbp-8]
  emit('c9c3');                // leave; ret

  // Shared fault stubs (identical internal unwinding via CF=1).
  mark('overflow'); emit('b800000080'); branch('e9', 'fault_done');
  mark('division'); emit('b801000080'); branch('e9', 'fault_done');
  mark('bounds');   emit('b803000080'); branch('e9', 'fault_done');
  mark('limit');    emit('31ff');
  mark('badCount'); emit('b802000080');
  mark('fault_done'); emit('f9c9c3'); // stc; leave; ret

  for (let id = 0; id < frames.length; id++) {
    const fsize = frameSizeFor(frames[id].slots.length);
    const isMultiRet = (frames[id].returnArity || 1) > 1;
    mark(id);
    emit('554889e54881ec'); word(fsize);
    block(frames[id].body, isMultiRet ? 'sret' : null, frames[id].params.length);
    emit('f8c9c3'); // clc; leave; ret
  }

  const text = Buffer.from(bytes);
  if (!text.length || text.length > maxText) throw Error('Invalid win64 text size: ' + text.length);
  for (const [at, label] of fixups) {
    if (!labels.has(label)) throw Error('Missing win64 label');
    text.writeInt32LE(labels.get(label) - at - 4, at);
  }
  return { type: frames[entryId].type, text };
}

function packCoff(text, maxText = MAX_TEXT) {
  if (!text.length || text.length > maxText) throw Error('Invalid COFF text size');
  const rawOffset = 20 + 40; // COFF header (20) + 1 section header (40)
  const textEnd = rawOffset + text.length;
  const symOffset = Math.ceil(textEnd / 4) * 4;
  const strBuf = Buffer.from(SYMBOL_NAME + '\0', 'ascii');
  const strTableSize = 4 + strBuf.length;
  const totalSize = symOffset + 2 * 18 + strTableSize;
  const obj = Buffer.alloc(totalSize);

  // COFF File Header (20 bytes)
  obj.writeUInt16LE(IMAGE_FILE_MACHINE_AMD64, 0); // Machine = AMD64
  obj.writeUInt16LE(1, 2);                        // NumberOfSections = 1 (.text)
  obj.writeUInt32LE(0, 4);                        // TimeDateStamp = 0 (deterministic)
  obj.writeUInt32LE(symOffset, 8);                // PointerToSymbolTable
  obj.writeUInt32LE(2, 12);                       // NumberOfSymbols
  obj.writeUInt16LE(0, 16);                       // SizeOfOptionalHeader
  obj.writeUInt16LE(0, 18);                       // Characteristics

  // Section Header #1: .text (40 bytes)
  obj.write('.text', 20, 'ascii');
  obj.writeUInt32LE(text.length, 20 + 16);        // SizeOfRawData
  obj.writeUInt32LE(rawOffset, 20 + 20);          // PointerToRawData
  obj.writeUInt32LE(0, 20 + 24);                  // PointerToRelocations = 0
  obj.writeUInt16LE(0, 20 + 32);                  // NumberOfRelocations = 0
  obj.writeUInt32LE(TEXT_CHARACTERISTICS, 20 + 36);

  // Raw .text section
  text.copy(obj, rawOffset);

  // Symbol 0: .text (static section symbol)
  obj.write('.text', symOffset, 'ascii');
  obj.writeUInt32LE(0, symOffset + 8);            // Value
  obj.writeInt16LE(1, symOffset + 12);            // SectionNumber (1-based)
  obj.writeUInt16LE(0, symOffset + 14);           // Type
  obj.writeUInt8(IMAGE_SYM_CLASS_STATIC, symOffset + 16);
  obj.writeUInt8(0, symOffset + 17);              // NumberOfAuxSymbols

  // Symbol 1: runelle_bytes (external function, long name in string table at offset 4)
  const sym1 = symOffset + 18;
  obj.writeUInt32LE(0, sym1);                     // zeroes
  obj.writeUInt32LE(4, sym1 + 4);                 // offset in string table
  obj.writeUInt32LE(0, sym1 + 8);                 // Value = 0
  obj.writeInt16LE(1, sym1 + 12);                 // SectionNumber = 1 (.text)
  obj.writeUInt16LE(IMAGE_SYM_DTYPE_FUNCTION, sym1 + 14);
  obj.writeUInt8(IMAGE_SYM_CLASS_EXTERNAL, sym1 + 16);
  obj.writeUInt8(0, sym1 + 17);                   // NumberOfAuxSymbols

  // String table
  const strAt = symOffset + 2 * 18;
  obj.writeUInt32LE(strTableSize, strAt);
  strBuf.copy(obj, strAt + 4);

  return obj;
}

function validateCoff(obj, expectedText, maxText = MAX_TEXT) {
  if (!Buffer.isBuffer(obj) || obj.length < 20 + 40 + 36 + 4) {
    throw Error('COFF object too small');
  }
  if (obj.readUInt16LE(0) !== IMAGE_FILE_MACHINE_AMD64) throw Error('Bad COFF machine type');
  if (obj.readUInt16LE(2) !== 1) throw Error('Expected 1 COFF section');
  const symOffset = obj.readUInt32LE(8);
  const symCount = obj.readUInt32LE(12);
  if (symCount !== 2) throw Error('Expected 2 COFF symbols');
  if (obj.readUInt16LE(16) !== 0) throw Error('Unexpected COFF optional header');
  const secName = obj.toString('ascii', 20, 28).replace(/\0+$/, '');
  if (secName !== '.text') throw Error('Expected .text section');
  const rawSize = obj.readUInt32LE(20 + 16);
  const rawPtr = obj.readUInt32LE(20 + 20);
  const relPtr = obj.readUInt32LE(20 + 24);
  const relCount = obj.readUInt16LE(20 + 32);
  const chars = obj.readUInt32LE(20 + 36);
  if (relPtr !== 0 || relCount !== 0) throw Error('COFF must have zero relocations');
  if (chars !== TEXT_CHARACTERISTICS) throw Error('Unexpected .text characteristics');
  if (rawPtr !== 60 || rawSize <= 0 || rawSize > maxText) throw Error('Invalid .text raw bounds');
  if (expectedText && !obj.subarray(rawPtr, rawPtr + rawSize).equals(expectedText)) {
    throw Error('COFF .text mismatch');
  }
  const sym1 = symOffset + 18;
  if (obj.readUInt32LE(sym1) !== 0 || obj.readUInt32LE(sym1 + 4) !== 4) {
    throw Error('Bad exported symbol string offset');
  }
  if (obj.readInt16LE(sym1 + 12) !== 1 || obj.readUInt16LE(sym1 + 14) !== IMAGE_SYM_DTYPE_FUNCTION || obj.readUInt8(sym1 + 16) !== IMAGE_SYM_CLASS_EXTERNAL) {
    throw Error('Bad exported symbol metadata');
  }
  const strAt = symOffset + 2 * 18;
  const strLen = obj.readUInt32LE(strAt);
  if (strAt + strLen !== obj.length) throw Error('Trailing COFF bytes');
  const symName = obj.toString('ascii', strAt + 4, strAt + strLen - 1);
  if (symName !== SYMBOL_NAME) throw Error('Bad exported symbol name: ' + symName);
  return { machine: IMAGE_FILE_MACHINE_AMD64, sections: 1, relocations: 0, textSize: rawSize, symbol: symName };
}

function assertReadOnlyR13Win64(disasm) {
  let saves = 0, loads = 0, restores = 0, frameReads = 0;
  let rdiSaves = 0, rdiRestores = 0, rcxSaves = 0, rcxRestores = 0, shadowAlloc = 0;
  for (const raw of disasm.split('\n')) {
    const m = raw.match(/^\s*[0-9a-f]+:\s+((?:[0-9a-f]{2}\s+)+)\s+(.+)$/);
    if (!m) continue;
    const hex = m[1].trim().replace(/\s+/g, ' ');
    const ins = m[2].trim();
    if (ins === 'sub    rsp,0x40' && hex === '48 83 ec 40') { shadowAlloc++; continue; }
    if (ins === 'mov    QWORD PTR [rbp-0x10],rdi') { rdiSaves++; continue; }
    if (ins === 'mov    rdi,QWORD PTR [rbp-0x10]') { rdiRestores++; continue; }
    if (ins === 'mov    QWORD PTR [rbp-0x18],rcx') { rcxSaves++; continue; }
    if (ins === 'mov    rcx,QWORD PTR [rbp-0x18]') { rcxRestores++; continue; }
    if (/\b(?:rbx|rsi|r12|r14|r15)\b/.test(ins)) {
      throw Error('Clobbered MS x64 callee-saved register: ' + ins);
    }
    if (!ins.includes('r13')) continue;
    if (ins === 'mov    QWORD PTR [rbp-0x8],r13') { saves++; continue; }
    if (ins === 'mov    r13,r8') { loads++; continue; }
    if (ins === 'mov    r13,QWORD PTR [rbp-0x8]') { restores++; continue; }
    if (!/^(?:mov    eax,DWORD PTR \[r13\+0x4\]|cmp    eax,DWORD PTR \[r13\+0x4\]|movzx  eax,BYTE PTR \[r13\+rax\*1\+0x8\])$/.test(ins)) {
      throw Error('Unexpected or mutating r13 instruction: ' + ins);
    }
    frameReads++;
  }
  if (shadowAlloc !== 1) throw Error('Expected 64-byte trampoline frame (32B shadow space)');
  if (saves !== 1 || loads !== 1 || restores !== 1) throw Error('Expected balanced r13 save/load/restore');
  if (rdiSaves !== 1 || rdiRestores !== 1) throw Error('Expected balanced rdi save/restore');
  if (rcxSaves !== 1 || rcxRestores !== 1) throw Error('Expected balanced sret rcx save/restore');
  return { saves, loads, restores, rdiSaves, rdiRestores, rcxSaves, rcxRestores, shadowAlloc, frameReads };
}

function compileWin64ModuleBytes(entry, libs, target, options) {
  if (target !== 'win64-coff' && target !== 'windows-x64') {
    throw Error('Unsupported Win64 target: ' + String(target));
  }
  if (arguments.length !== 3 && arguments.length !== 4) {
    throw Error('Unsupported Win64 options');
  }
  const limits = resolveLimits(options);
  const opt = limits === EXTENDED_LIMITS ? { profile: 'extended' } : undefined;
  const maxText = limits === EXTENDED_LIMITS ? MAX_TEXT_EXTENDED : MAX_TEXT;
  const plan = lowerModuleBytes(entry, libs, opt);
  const { type, text } = encodeWin64X64(plan.frames, opt);
  const object = packCoff(text, maxText);
  validateCoff(object, text, maxText);
  return { type, text, object, plan };
}

module.exports = {
  IMAGE_FILE_MACHINE_AMD64,
  TEXT_CHARACTERISTICS,
  encodeWin64X64,
  packCoff,
  validateCoff,
  assertReadOnlyR13Win64,
  compileWin64ModuleBytes,
};
