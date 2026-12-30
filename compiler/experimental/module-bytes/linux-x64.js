'use strict';

// Direct Linux x64 ELF64 emitter for the module-bytes profile.
// Public SysV entry symbol: runelle_bytes(uint32_t fuel, const uint8_t *frame)
//   edi = initial fuel budget (0..10000)
//   rsi = immutable read-only pointer to owned 264-byte Version-1 snapshot frame
//   rax = signed i32 result (sign-extended) or positive fault code 0x80000000..0x80000003
//   rdx = remaining fuel (0..10000)
//
// Inside compiled frames, callee-saved r13 holds the immutable frame pointer.
// Outer trampoline saves/restores r13 unconditionally; helpers never modify r13
// and never write to [r13+...].
const { MAX_FUEL, MAX_REPEAT } = require('../../../ir/schema');
const { LIMITS, EXTENDED_LIMITS, resolveLimits, lowerModuleBytes } = require('./plan');

const SYMBOL_NAME = 'runelle_bytes';
const MAX_TEXT = 65536;
const MAX_TEXT_EXTENDED = 262144;

function frameSizeFor(slotsLength) {
  if (slotsLength <= 32) return 128;
  return Math.ceil((slotsLength * 4) / 16) * 16;
}

function encodeLinuxX64(frames, options, debugCollector = null) {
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

  // Emit ModRM + displacement for [rbp - 4*(slot+1)].
  // Uses signed 8-bit displacement for slots 0..31 (-4..-128) and
  // signed 32-bit displacement for slots 32..maxSlots-1 (-132..-1024).
  function access(opcode, modrm8, slot) {
    if (!Number.isInteger(slot) || slot < 0 || slot >= limits.maxSlots) {
      throw Error('Bad module bytes slot: ' + slot);
    }
    const disp = -4 * (slot + 1);
    emit(opcode);
    if (disp >= -128) {
      bytes.push(modrm8, disp & 255);
    } else {
      // Flip ModRM mod bits from 01 (disp8) to 10 (disp32): +0x40.
      bytes.push(modrm8 + 0x40);
      word(disp);
    }
  }
  const loadEax = slot => access('8b', 0x45, slot);
  const loadEcx = slot => access('8b', 0x4d, slot);
  const storeEax = slot => access('89', 0x45, slot);

  function block({ steps, result, results }, storeOuts = null, numParams = 0) {
    for (const s of steps) {
      if (debugCollector && s.span) debugCollector.recordStep(bytes.length, s.span);
      if (s.cost) {
        if (s.cost <= 127) { emit('83ef'); bytes.push(s.cost); }
        else { emit('81ef'); word(s.cost); }
        branch('0f82', 'limit'); // unsigned borrow before evaluation
      }
      if (s.op === 'charge') continue;
      if (s.op === 'const') { emit('b8'); word(s.value); }
      else if (s.op === 'input') { emit('b800000000'); } // canonical token (r13 holds frame)
      else if (s.op === 'length') { emit('418b4504'); } // mov eax, DWORD PTR [r13+4]
      else if (s.op === 'byte') {
        loadEax(s.right);
        emit('85c0'); branch('0f88', 'bounds');        // test eax, eax; js bounds
        emit('413b4504'); branch('0f8d', 'bounds');    // cmp eax, [r13+4]; jge bounds
        emit('410fb6440508');                          // movzx eax, BYTE PTR [r13+rax+8]
      } else if (s.op === 'param') {
        const disp = 16 + 8 * s.param;
        if (disp <= 127) {
          emit('8b45'); bytes.push(disp);
        } else {
          emit('8b85'); word(disp);
        }
      } else if (s.op === 'repeat' && s.outs) {
        const loop = Symbol(), exit = Symbol();
        const k = s.outs.length;
        const bufBytes = Math.ceil((k * 4) / 16) * 16;
        const argsBytes = Math.ceil((k + 2) / 2) * 16;
        const total = bufBytes + argsBytes;
        loadEcx(s.count);
        emit('81f9'); word(MAX_REPEAT); branch('0f87', 'badCount');
        emit('4881ec'); word(total);
        emit('4c8d9c24'); word(argsBytes); // lea r11, [rsp + argsBytes]
        emit('4c899c24'); word(8 * (k + 1)); // mov [rsp + 8*(k+1)], r11 (sret)
        for (let j = 0; j < k; j++) {
          loadEax(s.seeds[j]);
          emit('48898424'); word(8 * j); // mov [rsp + 8*j], rax
        }
        emit('48c78424'); word(8 * k); word(0); // index = 0
        mark(loop);
        loadEcx(s.count);
        emit('398c24'); word(8 * k); branch('0f83', exit); // cmp [rsp+8*k], ecx; jae exit
        branch('e8', s.callee); branch('0f82', 'fault_done');
        for (let j = 0; j < k; j++) {
          emit('8b8424'); word(argsBytes + 4 * j);
          emit('898424'); word(8 * j);
        }
        emit('ff8424'); word(8 * k); // inc DWORD PTR [rsp + 8*k]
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
        emit('6a0050'); // push 0 (index); push rax (acc)
        mark(loop);
        loadEcx(s.count);
        emit('394c2408'); branch('0f83', exit); // cmp [rsp+8], ecx; jae exit
        branch('e8', s.callee); branch('0f82', 'fault_done');
        emit('890424ff442408'); // mov [rsp], eax; inc DWORD PTR [rsp+8]
        branch('e9', loop);
        mark(exit);
        emit('584883c408'); // pop rax; add rsp, 8
      } else if (s.op === 'call' && s.outs) {
        const k = s.outs.length;
        const n = s.args.length;
        const bufBytes = Math.ceil((k * 4) / 16) * 16;
        emit('4883ec'); bytes.push(bufBytes);
        emit('4989e3'); // mov r11, rsp
        const pad = (n + 1) % 2;
        if (pad) emit('6a00');
        emit('4153'); // push r11 (sret at [rbp + 16 + 8*n])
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
  // Outer SysV trampoline: saves/restores callee-saved r13, binds read-only frame pointer.
  if (debugCollector) debugCollector.startTrampoline(bytes.length);
  emit('554889e54883ec10');    // push rbp; mov rbp, rsp; sub rsp, 16
  emit('4c896df8');            // mov QWORD PTR [rbp-8], r13
  emit('4989f5');              // mov r13, rsi
  if (debugCollector) debugCollector.trampolinePrologueEnd(bytes.length, false);
  emit('81ff'); word(MAX_FUEL); branch('0f87', 'outer_limit');
  branch('e8', entryId);
  branch('0f82', 'outer_done'); // fault returned with CF=1; rax already zero-extended
  emit('4898'); branch('e9', 'outer_done'); // cdqe (sign-extend i32 result)
  mark('outer_limit'); emit('31ff'); emit('b802000080');
  mark('outer_done');
  emit('89fa');                // mov edx, edi
  emit('4c8b6df8');            // mov r13, QWORD PTR [rbp-8]
  emit('c9c3');                // leave; ret
  if (debugCollector) debugCollector.endTrampoline(bytes.length);

  // Shared fault stubs for all internal frames (F0..F_entry).
  // Every internal frame unwinds via CF=1 without touching r13.
  mark('overflow'); emit('b800000080'); branch('e9', 'fault_done');
  mark('division'); emit('b801000080'); branch('e9', 'fault_done');
  mark('bounds');   emit('b803000080'); branch('e9', 'fault_done');
  mark('limit');    emit('31ff');
  mark('badCount'); emit('b802000080');
  mark('fault_done'); emit('f9c9c3'); // stc; leave; ret

  for (let id = 0; id < frames.length; id++) {
    const fsize = frameSizeFor(frames[id].slots.length);
    const isMultiRet = (frames[id].returnArity || 1) > 1;
    if (debugCollector) debugCollector.startFrame(id, bytes.length);
    mark(id);
    emit('554889e54881ec'); word(fsize); // push rbp; mov rbp, rsp; sub rsp, fsize
    if (debugCollector) debugCollector.framePrologueEnd(id, bytes.length);
    block(frames[id].body, isMultiRet ? 'sret' : null, frames[id].params.length);
    emit('f8c9c3'); // clc; leave; ret
    if (debugCollector) debugCollector.endFrame(id, bytes.length);
  }

  const text = Buffer.from(bytes);
  if (!text.length || text.length > maxText) throw Error('Invalid module bytes text size: ' + text.length);
  for (const [at, label] of fixups) {
    if (!labels.has(label)) throw Error('Missing module bytes label');
    text.writeInt32LE(labels.get(label) - at - 4, at);
  }
  return { type: frames[entryId].type, text };
}

function packElf(text, maxText = MAX_TEXT) {
  if (!text.length || text.length > maxText) throw Error('Invalid text size');
  const names = '\0.text\0.symtab\0.strtab\0.note.GNU-stack\0' + SYMBOL_NAME + '\0';
  const symbols = 64 + 5 * 64; // 384
  const strings = symbols + 2 * 24; // 432
  const start = Math.ceil((strings + names.length) / 16) * 16; // 496
  const object = Buffer.alloc(start + text.length);
  const half = (at, n) => object.writeUInt16LE(n, at);
  const word = (at, n) => object.writeUInt32LE(n, at);
  const wide = (at, n) => object.writeBigUInt64LE(BigInt(n), at);
  object.write('\x7fELF\x02\x01\x01', 0);
  half(16, 1); half(18, 62); word(20, 1); wide(40, 64);
  half(52, 64); half(58, 64); half(60, 5); half(62, 3);

  function section(i, name, type, flags, offset, size, align) {
    const p = 64 + i * 64;
    word(p, names.indexOf(name)); word(p + 4, type); wide(p + 8, flags);
    wide(p + 24, offset); wide(p + 32, size); wide(p + 48, align);
  }
  section(1, '.text', 1, 6, start, text.length, 16);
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

function compileLinuxModuleBytes(entry, libs, target, options) {
  if (target !== 'linux-x64' || (arguments.length !== 3 && arguments.length !== 4)) {
    throw Error('Unsupported module bytes target or options');
  }
  const limits = resolveLimits(options);
  const opt = limits === EXTENDED_LIMITS ? { profile: 'extended' } : undefined;
  const maxText = limits === EXTENDED_LIMITS ? MAX_TEXT_EXTENDED : MAX_TEXT;
  const plan = lowerModuleBytes(entry, libs, opt);
  const { type, text } = encodeLinuxX64(plan.frames, opt);
  return { type, text, object: packElf(text, maxText), plan };
}

module.exports = { SYMBOL_NAME, MAX_TEXT, MAX_TEXT_EXTENDED, frameSizeFor, encodeLinuxX64, packElf, compileLinuxModuleBytes };
