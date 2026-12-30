'use strict';

// Strict ELF64 structural validator and read-only r13 disassembly verifier
// for module-bytes objects (symbol runelle_bytes).
const assert = require('node:assert/strict');
const { SYMBOL_NAME, MAX_TEXT } = require('./linux-x64');

function validateElf(obj, code, maxText = MAX_TEXT) {
  const n = code.length;
  const names = '\0.text\0.symtab\0.strtab\0.note.GNU-stack\0' + SYMBOL_NAME + '\0';
  const start = Math.ceil((432 + names.length) / 16) * 16; // 496
  assert(n > 0 && n <= maxText && obj.length === start + n, 'Invalid ELF length');
  const words = Array.from({ length: 108 }, (_, i) => obj.readUInt32LE(4 * i));
  assert.deepEqual(words, [
    0x464c457f, 0x10102, 0, 0, 0x3e0001, 1, 0, 0, 0, 0, 64, 0, 0, 64, 64 << 16, 0x30005,
    ...Array(16).fill(0),
    1, 1, 6, 0, 0, 0, start, 0, n, 0, 0, 0, 16, 0, 0, 0,
    7, 2, 0, 0, 0, 0, 384, 0, 48, 0, 3, 1, 8, 0, 24, 0,
    15, 3, 0, 0, 0, 0, 432, 0, names.length, 0, 0, 0, 1, 0, 0, 0,
    23, 1, 0, 0, 0, 0, start, 0, 0, 0, 0, 0, 1, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 39, 0x10012, 0, 0, n, 0,
  ]);
  assert.equal(obj.toString('latin1', 432, 432 + names.length), names);
  assert(obj.subarray(432 + names.length, start).every(v => v === 0), 'Nonzero ELF padding');
  assert(obj.subarray(start).equals(code), 'Instruction or branch mismatch');
}

// Verify from objdump Intel disassembly that:
// 1. r13 is only saved to [rbp-0x8], loaded from rsi, and restored from [rbp-0x8].
// 2. Every memory reference involving r13 is a SOURCE operand (read-only).
// 3. Zero memory writes target [r13...].
function assertReadOnlyR13(disasm) {
  let saves = 0, loads = 0, restores = 0, frameReads = 0;
  for (const raw of disasm.split('\n')) {
    const m = raw.match(/^\s*[0-9a-f]+:\s+(?:[0-9a-f]{2}\s+)+\s+(.+)$/);
    if (!m) continue;
    const ins = m[1].trim();
    if (!ins.includes('r13')) continue;
    if (ins === 'mov    QWORD PTR [rbp-0x8],r13') { saves++; continue; }
    if (ins === 'mov    r13,rsi') { loads++; continue; }
    if (ins === 'mov    r13,QWORD PTR [rbp-0x8]') { restores++; continue; }
    // Any remaining instruction mentioning r13 must be a read-only frame access.
    assert.match(
      ins,
      /^(?:mov    eax,DWORD PTR \[r13\+0x4\]|cmp    eax,DWORD PTR \[r13\+0x4\]|movzx  eax,BYTE PTR \[r13\+rax\*1\+0x8\])$/,
      'Unexpected or mutating r13 instruction: ' + ins
    );
    frameReads++;
  }
  assert.equal(saves, 1, 'Expected exactly one r13 save');
  assert.equal(loads, 1, 'Expected exactly one r13 load from rsi');
  assert.equal(restores, 1, 'Expected exactly one r13 restore');
  return { saves, loads, restores, frameReads };
}

module.exports = { validateElf, assertReadOnlyR13 };
