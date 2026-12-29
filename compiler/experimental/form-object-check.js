'use strict';
const assert=require('node:assert/strict');
function validate(obj,code) {
  const n = code.length;
  assert(n > 0 && n <= 65536 && obj.length === 480+n);
  const words = Array.from({ length:108 },(_,i) => obj.readUInt32LE(4*i));
  assert.deepEqual(words,[
    0x464c457f,0x10102,0,0,0x3e0001,1,0,0,0,0,64,0,0,64,64<<16,0x30005,
    ...Array(16).fill(0),
    1,1,6,0,0,0,480,0,n,0,0,0,16,0,0,0,
    7,2,0,0,0,0,384,0,48,0,3,1,8,0,24,0,
    15,3,0,0,0,0,432,0,47,0,0,0,1,0,0,0,
    23,1,0,0,0,0,480,0,0,0,0,0,1,0,0,0,
    0,0,0,0,0,0,39,0x10012,0,0,n,0,
  ]);
  assert.equal(obj.toString('latin1',432,480),'\0.text\0.symtab\0.strtab\0.note.GNU-stack\0execute\0\0');
  assert(obj.subarray(480).equals(code),'instruction or branch mismatch');
}
function linked(exe,symbols,sections,code) {
  const rows=symbols.split('\n').filter(line=>line.endsWith(' execute'));
  assert.equal(rows.length,1);
  const sym=rows[0].match(/^([0-9a-f]+) ([0-9a-f]+) T execute$/);
  const section=sections.match(/^\s*\d+ \.text\s+(\w+)\s+(\w+)\s+\w+\s+(\w+)/m);
  assert(sym && section && parseInt(sym[2],16)===code.length);
  const delta=parseInt(sym[1],16)-parseInt(section[2],16);
  assert(delta>=0 && delta+code.length<=parseInt(section[1],16));
  const offset=parseInt(section[3],16)+delta;
  assert(exe.subarray(offset,offset+code.length).equals(code));
  return offset;
}

module.exports={validate,linked};
