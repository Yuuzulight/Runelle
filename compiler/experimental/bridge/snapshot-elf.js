'use strict';

// Independent, closed x86-64 and ELF64 reference for snapshot-probe.S.
// No assembler output, external bytecode or paths enter the encoder.
const assert = require('node:assert/strict');
const textVA = 0x401000;
function instructions(n,linked,reader,capacity,frameVA) {
  const fix = n === 'fix', prefix = n === 'prefix', number = fix || prefix || n === 'number';
  const width = fix ? 7 : prefix ? 6 : 5;
  if (number) assert(Number.isInteger(capacity) && capacity >= 0 && capacity <= width);
  else assert.equal(capacity,undefined);
  const decimal = number || n === 'decimal';
  const trace = decimal || n === 'field', token = trace || n === 'token';
  assert(token ? reader?.length === (fix ? 3663 : prefix ? 4008 : number ? 3792 : decimal ? 3011 : trace ? 2599 : 2236) : [null,0,1,264,265].includes(n));
  const scan = n === null;
  const code = [], labels = new Map(), edges = [];
  const emit = hex => code.push(...Buffer.from(hex,'hex'));
  function mark(name) {
    assert(!labels.has(name));
    labels.set(name,code.length);
  }
  function branch(op,name) {
    emit(op);
    const width = op.length === 4 || op === 'e8' || op === 'e9' ? 4 : 1;
    edges.push([code.length,width,name]);
    code.push(...Array(width).fill(0));
  }
  // Only the test driver touches stack storage and writes stdout.
  emit(trace ? '4881eca00000004989e4' : '4883ec204989e4');
  let base = 32;
  for (const stores of ['488904244889542408','48894424104889542418']) {
    branch('e8','entry');
    emit('4c39e4'); branch('75','broken');
    emit(stores);
    if (trace) {
      // Four fixed, aligned movdqa stores, oldest first, no input offset.
      for (let reg=3;reg>=0;reg--,base+=16) {
        emit('660f7f');
        code.push((base<128 ? 0x44 : 0x84)+reg*8,0x24,base);
        if (base>=128) code.push(0,0,0);
      }
    }
  }
  emit('b801000000bf010000004889e6ba');
  emit(trace ? 'a00000000f05483da0000000' : '200000000f054883f820');
  branch('75','broken');
  emit('31ffb83c0000000f05');
  mark('broken'); emit('0f0b');
  mark('entry');
  emit('488d3d');
  const relocation = code.length;
  emit('00000000');
  // Check magic, version/profile, terminal with reserved byte, then
  // unsigned N including both upper reserved bytes.
  emit('813f524e5342'); branch('0f85','invalid');
  emit(token ? '66817f040103' : scan ? '66817f040101' : '66817f040102'); branch('0f85','invalid');
  emit('0fb7470685c0'); branch('74','length');
  emit('83f803'); branch('0f85','invalid');
  mark('length'); emit('8b7708');
  emit(token ? '81fe02000100' : scan ? '81fe02200000' : '81fe09010000'); branch('0f87','invalid');
  if (scan) {
    emit('81fe01200000'); branch('76','zero');
    emit('0fb6470cffc883f802'); branch('0f87','invalid');
  }
  mark('zero'); emit('89f1');
  mark('pad'); emit('807c0f0c00'); branch('0f85','invalid');
  emit(token ? 'ffc181f904000100' : scan ? 'ffc181f904200000' : 'ffc181f914010000'); branch('72','pad');
  emit('31c94531c04531c94531d24531db');
  if (trace) emit('660fefc0660fefc9660fefd2660fefdb'); // Clear the four trace lanes.
  if (decimal) emit('660feff6660fefff');
  if (number) {
    for (const reg of [0xc0,0xc9,0xd2,0xdb,0xe4]) {
      emit('66450fef');
      code.push(reg);
    }
    code.push(0xb8,capacity,0,0,0);
    emit('66440f6ee8');
    if (fix) emit('66450fefff');
  }
  // Exactly one indexed payload load per profile, dominated by cursor < N.
  const load = '440fb65c0f0cffc1';
  if (reader) {
    assert(token || (scan && [600,797].includes(reader.length)));
    // Save rbp, r13, r14. RBP points at the generated call's return
    // address for nonlocal fault return. No pointer comes from a fixture.
    emit('55415541564531ed488d6c24f8');
    branch('e8','reader');
    emit('4489e9415e415d5d');
    branch('e9','result');
    mark('reader');
    code.push(...reader);
  } else if (scan) {
    mark('bump'); emit('41ffc139f1'); branch('73','eof');
    emit(load); emit('4181f800200000'); branch('74','reject');
    emit('41ffc083f901'); branch('75','bump');
    emit('418d43ff83f802'); branch('77','bump');
    emit('4589da4531c0'); branch('eb','bump');
    mark('eof'); emit('807f0600'); branch('75','error');
    emit('41bbffffffff41ffc1');
  } else {
    mark('byte'); emit('b8'); code.push(n&255,n>>>8,0,0);
    emit('4139c0'); branch('74','tail');
    emit('4181f808010000'); branch('74','reject');
    emit('41ffc041ffc139f1'); branch('73','missing');
    emit(load); branch('eb','byte');
    mark('missing'); emit('807f0600'); branch('75','error');
    emit('41bbffffffff'); branch('eb','reject');
    mark('tail'); emit('41ffc139f1'); branch('73','terminal');
    emit('ffc1'); branch('eb','reject');
    mark('terminal'); emit('807f0600'); branch('75','error');
  }
  emit('31c0'); branch('eb','result');
  mark('reject'); emit('b802000000'); branch('eb','result');
  mark('error'); emit('b803000000');
  mark('result');
  if (number) {
    // Pack index, staged count, pc and sign above the signed accumulator.
    emit('66440f7ec666440f7ee766440f7ed2c1e20809fac1e20809f2c1e208660f7efe09f2');
    emit('660f6eda660f6fe6660f62e3660fefdb85c0');
    branch('75','discard');
    emit('83ff'); code.push(width); branch('75','invalid');
    emit('66440f7ec683fe'); code.push(width); branch('75','invalid');
    if (fix) {
      emit('66440f7eff83ff04');
      branch('75','invalid');
    }
    // Reverse only the committed bytes and append the exact length.
    emit('664c0f7eda480fca48c1ea');
    code.push(64-8*width,0xbe,width,0,0,0);
    emit('48c1e6'); code.push(8*width);
    emit('4809f266480f6eda');
    mark('discard');
    if (fix) emit('66410f6fd7');
    emit('66450fefdb66450feff6660f6ce3660f6fdc');
  } else if (decimal) emit('660f6fde660f62df');
  emit(token ? '41c1e3104409d84529c141c1e1084409c849c1e0204c09c089ca48c1e2204c09d2c3' : '49c1e3204c09d84489d248c1e2104c09ca48c1e2104809ca48c1e2104c09c2c3');
  mark('invalid'); emit('0f0b');
  const bytes = Buffer.from(code);
  for (const [site,width,name] of edges) {
    assert(labels.has(name));
    bytes.writeIntLE(labels.get(name)-site-width,site,width);
  }
  if (linked) bytes.writeInt32LE(frameVA-(textVA+relocation+4),relocation);
  return {bytes,entry:labels.get('entry'),relocation};
}

const align = value => Math.ceil(value/8)*8;
module.exports = function image(n,frame,linked,reader,capacity) {
  const frameVA = n === 'fix' || n === 'prefix' || n === 'number' ? 0x403000 : 0x402000;
  assert.equal(frame.length,n === 'fix' || n === 'prefix' || n === 'number' || n === 'decimal' || n === 'token' || n === 'field' ? 65552 : n === null ? 8208 : 288);
  const {bytes,entry,relocation} = instructions(n,linked,reader,capacity,frameVA);
  assert(textVA+bytes.length <= frameVA);
  const text = linked ? 4096 : 64;
  const data = linked ? frameVA-0x400000 : text+bytes.length;
  const end = data+frame.length;
  const sym = align(end), strings = sym+96, rela = align(strings+17);
  const names = linked ? end : rela+24;
  const table = linked ? '\0.shstrtab\0.text\0.rodata\0' :
    '\0.symtab\0.strtab\0.shstrtab\0.rela.text\0.data\0.bss\0.rodata\0.note.GNU-stack\0';
  const sections = align(names+table.length), count = linked ? 4 : 10;
  const file = Buffer.alloc(sections+64*count);
  function fields(offset,...words) {
    for (const word of words) {
      file.writeUInt32LE(word,offset);
      offset += 4;
    }
  }
  function section(i,name,type,flags,va,off,size,alignment,link=0,info=0,stride=0) {
    const key = table.indexOf(name+'\0');
    assert(key > 0);
    fields(sections+i*64,key,type,flags,0,va,0,off,0,size,0,link,info,alignment,0,stride,0);
  }
  fields(0,0x464c457f,0x10102,0,0,0x3e0000+(linked ? 2 : 1),1,
    linked ? textVA : 0,0,linked ? 64 : 0,0,sections,0,0,linked ? 0x380040 : 64,
    0x400000+(linked ? 3 : 0),count+65536*(count-1));
  section(1,'.text',1,6,linked ? textVA : 0,text,bytes.length,1);
  section(linked ? 2 : 5,'.rodata',1,2,linked ? frameVA : 0,data,frame.length,1);
  section(count-1,'.shstrtab',3,0,0,names,table.length,1);
  if (linked) {
    // Two disjoint PT_LOAD mappings, RX and R. RW non-executable stack.
    fields(64,1,5,text,0,textVA,0,textVA,0,bytes.length,0,bytes.length,0,4096,0);
    fields(120,1,4,data,0,frameVA,0,frameVA,0,frame.length,0,frame.length,0,4096,0);
    fields(176,0x6474e551,6,0,0,0,0,0,0,0,0,0,0,8,0);
  } else {
    section(2,'.rela.text',4,64,0,rela,24,8,7,1,24);
    section(3,'.data',1,3,0,data,0,1);
    section(4,'.bss',8,3,0,data,0,1);
    section(6,'.note.GNU-stack',1,0,0,end,0,1);
    section(7,'.symtab',2,0,0,sym,96,8,8,2,24);
    section(8,'.strtab',3,0,0,strings,17,1);
    fields(sym+24,0,0x50003,0,0,0,0);
    fields(sym+48,1,0x10012,0,0,entry,0);
    fields(sym+72,8,0x10012,entry,0,bytes.length-entry,0);
    file.write('\0_start\0snapshot\0',strings);
    fields(rela,relocation,0,2,1,0xfffffffc,0xffffffff); // PC32 .rodata - 4
  }
  file.write(table,names);
  bytes.copy(file,text);
  frame.copy(file,data);
  return file;
};
