'use strict';
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const fs = require('node:fs');
const {join} = require('node:path');
const {assembly} = require('../typed-slots/linux-assembly');
const {validate} = require('../typed-slots/linux-object-check');
const {compileModule16} = require('../typed-slots/source');
const {compare} = require('./compare');
const {quote,branch,fanout} = require('./cases');

assert.equal(process.platform+'-'+process.arch,'linux-x64');
assert.deepEqual(process.argv.slice(2),['--linux-x64']);
const cwd = fs.mkdtempSync('/tmp/runelle-call-');
const read = file => fs.readFileSync(join(cwd,file));
const write = (file,data) => fs.writeFileSync(join(cwd,file),data);
const tool = (name,args,input) => execFileSync(name,args,{cwd,input,timeout:10000,
  env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},maxBuffer:524288});

function linked(name) {
  const info = tool('readelf',['-W','-S','-s','probe']).toString();
  const sym = info.match(new RegExp('^\\s*\\d+:\\s+([0-9a-f]+)\\s+(\\d+)\\s+FUNC\\s+GLOBAL\\s+DEFAULT\\s+(\\d+)\\s+'+name+'$','m'));
  const text = info.match(/^\s*\[\s*(\d+)\]\s+\.text\s+PROGBITS\s+(\w+)\s+(\w+)\s+(\w+)\s+\w+\s+AX\s/m);
  assert(sym && text && sym[3]===text[1]);
  const address = parseInt(sym[1],16), size = Number(sym[2]);
  const delta = address-parseInt(text[2],16), offset = parseInt(text[3],16)+delta;
  assert(delta>=0 && delta+size<=parseInt(text[4],16));
  return {address,bytes:read('probe').subarray(offset,offset+size)};
}

function replay(test) {
  const {mod,fnIndex,rows} = compare(test);
  const {entry,libs} = test;
  const {object} = compileModule16(entry,libs,'linux-x64');
  assert.deepEqual(compileModule16(entry,[...libs].reverse(),'linux-x64').object,object);
  tool('as',['--64','-o','ref.o'],assembly(mod,false,true));
  assert.match(tool('readelf',['-r','ref.o']).toString(),/There are no relocations/);
  tool('objcopy',['-O','binary','-j','.text','ref.o','ref.bin']);
  const code = read('ref.bin');
  validate(object,code);
  const symbols = tool('nm',['-an','ref.o']).toString();
  const label = symbols.match(new RegExp('^([0-9a-f]+) t F'+fnIndex+'$','m'));
  assert(label);
  const offset = parseInt(label[1],16);
  assert(offset>0 && offset<code.length);
  write('slots.o',object);

  // Test host only. Copy the low words in reverse and keep RSP aligned.
  // Inspect carry before discarding any arguments. Fault tags are unsigned.
  const n = mod.functions[fnIndex].params.length;
  const pushes = ['rsi','rdx','rcx'].slice(0,n).reverse();
  if (n%2) pushes.unshift('0');
  tool('as',['--64','-o','caller.o'],[
    '.intel_syntax noprefix','.text','.global sample','.type sample,@function',
    'sample:','push rbp','mov rbp,rsp',...pushes.map(r=>'push '+r),
    'call runelle_slots+'+offset,'jc failed','cdqe','failed: mov edx,edi','leave','ret',
    '.size sample,.-sample','.section .note.GNU-stack,"",@progbits',''].join('\n'));

  // Only validated, fixed synthetic integers enter this trusted local driver.
  // Runtime values come from volatile loads. No command-line or stdin reader.
  const data = rows.map(({args,fuel})=>'{'+[fuel,...args].join(',')+'}').join(',\n');
  tool('cc',['-std=c11','-Wall','-Werror','-c','-x','c','-','-o','host.o'],`
#include <stdint.h>
#include <stdio.h>
typedef struct { int64_t word; uint64_t left; } observation;
extern observation sample(uint32_t, int32_t, int32_t, int32_t);
static const volatile int32_t rows[][4] = {${data}};
int main(void) {
  for (size_t i=0; i<sizeof rows/sizeof rows[0]; i++) {
    observation r = sample(rows[i][0], rows[i][1], rows[i][2], rows[i][3]);
    if (fwrite(&r, sizeof r, 1, stdout)!=1) return 1;
  }
  return fflush(stdout)!=0;
}`);
  tool('cc',['host.o','caller.o','slots.o','-Wl,-z,noexecstack,--fatal-warnings','-o','probe']);
  const slots = linked('runelle_slots'), caller = linked('sample');
  assert.deepEqual(slots.bytes,code);
  const prefix = Buffer.from('554889e5'+['','6a0056','5256','6a00515256'][n]+'e8','hex');
  const displacement = Buffer.alloc(4);
  displacement.writeInt32LE(slots.address+offset-caller.address-prefix.length-4);
  assert.deepEqual(caller.bytes,Buffer.concat([prefix,displacement,Buffer.from('7202489889fac9c3','hex')]));
  const output = tool('./probe',[]);
  assert.equal(output.length,16*rows.length);
  rows.forEach(({word,left},i)=>{
    assert.equal(output.readBigInt64LE(i*16),BigInt(word));
    assert.equal(output.readBigUInt64LE(i*16+8),BigInt(left));
  });
  return rows.length;
}

try {
  const counts = [quote,branch(),fanout()].map(replay);
  console.log('Linux x64 and direct Wasm observations per graph',counts);
} finally {
  fs.rmSync(cwd,{recursive:true,force:true});
}
