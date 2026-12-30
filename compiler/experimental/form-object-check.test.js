'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {linked} = require('./form-object-check');

// In-memory reports only. Never launch any mutation.
test('ELF witnesses must agree on one global execute, exact bounds and every byte', () => {
  const section = '  [ 7] .text PROGBITS 00004000 000010 000020 00 AX 0 0 16';
  const symbol = '  21: 00004004 16 FUNC GLOBAL DEFAULT 7 execute';
  const text = '  6 .text 00000020 00004000 00004000 00000010 2**4';
  const exported = '00004004 g     F .text\t00000010 execute';
  const info = section+'\n'+symbol;
  const dump = text+'\n'+exported;
  const code = Buffer.from('0123456789abcdef');
  const exe = Buffer.alloc(48);
  code.copy(exe,20);
  assert.equal(linked(exe,info,dump,code),20);
  function reject(a,b,bytes=exe) {
    assert.throws(()=>linked(bytes,a,b,code),assert.AssertionError);
  }
  for (const bad of [section, symbol, info+'\n'+symbol, info+'\n'+section,
    info.replace('FUNC','OBJECT'), info.replace('GLOBAL','WEAK'), info.replace('DEFAULT','HIDDEN'),
    info.replace('7 execute','8 execute'), info.replace('AX','WA'), info.replace('PROGBITS','NOBITS'),
    info.replace('16 FUNC','15 FUNC'), info.replace('4004','4003'), info.replace('4004','ffffffffffffffff'),
    info.replace('000010','000011'), info.replace('000020','000021')]) reject(bad,dump);
  for (const bad of [text,exported,dump+'\n'+text,dump+'\n'+exported,
    dump.replace('g ','l '),dump.replace('F .text','F .data'),dump.replace('F .text','O .text'),
    dump.replace('4004','4005'),dump.replace('10 execute','11 execute'),
    dump.replace('4000','4001'),dump.replace('20 ','21 '),dump.replace('10 2**','11 2**')]) reject(info,bad);
  for (const address of ['3fff','4011']) {
    reject(info.replace('4004',address),dump.replace('4004',address));
  }
  reject(info,dump,exe.subarray(0,47));
  for (let i=20;i<36;i++) {
    const bad = Buffer.from(exe);
    bad[i] ^= 1;
    reject(info,dump,bad);
  }
});
