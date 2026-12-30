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

// GNU readelf parses ELF independently of BFD. Require objdump's BFD
// symbol and section tables to agree before trusting a file offset.
function unique(report, select, pattern) {
  const rows = report.split('\n').filter(line => select.test(line));
  assert.equal(rows.length, 1);
  const fields = pattern.exec(rows[0]);
  assert(fields);
  return fields;
}

function number(value, radix = 16) {
  const n = parseInt(value, radix);
  assert(Number.isSafeInteger(n));
  return n;
}

function linked(exe, info, dump, code) {
  assert(code.length > 0 && code.length <= 65536);
  const name = /\sexecute\s*$/;
  const symbol = unique(info, name,
    /^\s*\d+:\s+([0-9a-f]+)\s+(\d+)\s+FUNC\s+GLOBAL\s+DEFAULT\s+(\d+)\s+execute$/);
  const section = unique(info, /^\s*\[\s*\d+\]\s+\.text\s/,
    /^\s*\[\s*(\d+)\]\s+\.text\s+PROGBITS\s+([0-9a-f]+)\s+([0-9a-f]+)\s+([0-9a-f]+)\s+00\s+AX\s/);
  assert.equal(symbol[3], section[1]);
  assert.equal(number(symbol[2], 10), code.length);
  const address = number(symbol[1]);
  const base = number(section[2]), file = number(section[3]), size = number(section[4]);
  const delta = address - base;
  assert(delta >= 0 && delta <= size - code.length && file <= exe.length - size);

  const exported = unique(dump, name,
    /^([0-9a-f]+)\s+g\s+F\s+\.text\s+([0-9a-f]+)\s+execute$/);
  const text = unique(dump, /^\s*\d+\s+\.text\s/,
    /^\s*\d+\s+\.text\s+([0-9a-f]+)\s+([0-9a-f]+)\s+[0-9a-f]+\s+([0-9a-f]+)\s/);
  assert.equal(number(exported[1]), address);
  assert.equal(number(exported[2]), code.length);
  assert.equal(number(text[1]), size);
  assert.equal(number(text[2]), base);
  assert.equal(number(text[3]), file);
  const offset = file + delta;
  assert(exe.subarray(offset, offset + code.length).equals(code));
  return offset;
}

module.exports={validate,linked};
