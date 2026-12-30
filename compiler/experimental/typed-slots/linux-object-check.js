'use strict';
const assert=require('node:assert/strict');

// Decode every field as little-endian words, including zero padding and
// high halves. No extra sections, symbols, data, relocations or trailing bytes.
function validate(obj,code) {
  const n = code.length;
  assert(n > 0 && n <= 65536 && obj.length === 496+n);
  const words = Array.from({ length:108 },(_,i) => obj.readUInt32LE(4*i));
  assert.deepEqual(words,[
    0x464c457f,0x10102,0,0,0x3e0001,1,0,0,0,0,64,0,0,64,64<<16,0x30005,
    ...Array(16).fill(0),
    1,1,6,0,0,0,496,0,n,0,0,0,16,0,0,0,
    7,2,0,0,0,0,384,0,48,0,3,1,8,0,24,0,
    15,3,0,0,0,0,432,0,53,0,0,0,1,0,0,0,
    23,1,0,0,0,0,496,0,0,0,0,0,1,0,0,0,
    0,0,0,0,0,0,39,0x10012,0,0,n,0,
  ]);
  assert.equal(obj.toString('latin1',432,485),'\0.text\0.symtab\0.strtab\0.note.GNU-stack\0runelle_slots\0');
  assert(obj.subarray(485,496).every(v=>v===0));
  assert(obj.subarray(496).equals(code),'instruction or branch mismatch');
}

module.exports={validate};
