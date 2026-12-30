'use strict';
const assert = require('node:assert/strict');
const calls = [[73,'GetStdHandle'],[106,'WriteFile'],[118,'ExitProcess']];

function inspect(obj) {
  const u = p => obj.readUInt32LE(p), w = p => obj.readUInt16LE(p);
  const size = u(36), rel = 60+size, sym = rel+30, strings = sym+72;
  assert.deepEqual([w(0),w(2),u(4),u(8),u(12),u(16)],[0x8664,1,0,sym,4,0]);
  assert.equal(obj.toString('ascii',20,28),'.text\0\0\0');
  assert.deepEqual([u(28),u(32),u(40),u(44),u(48),w(52),w(54),u(56)],
    [0,0,60,rel,0,3,0,0x60500020]);
  assert.equal(obj.toString('ascii',sym,sym+8),'start\0\0\0');
  assert.deepEqual([u(sym+8),u(sym+12),w(sym+16)],[0,1,2]);
  assert.equal(u(strings),obj.length-strings);
  let offset = 4;
  for (const [i,[at,name]] of calls.entries()) {
    const r = rel+10*i, s = sym+18*(i+1);
    assert.deepEqual([u(r),u(r+4),w(r+8)],[at,i+1,4]);
    assert.equal(obj[60+at-1],0xe8);
    assert.equal(u(60+at),0);
    assert.deepEqual([u(s),u(s+4),u(s+8),u(s+12),w(s+16)],[0,offset,0,0,2]);
    assert.equal(obj.toString('ascii',strings+offset,strings+offset+name.length+1),name+'\0');
    offset += name.length+1;
  }
  assert.equal(strings+offset,obj.length);
  return obj.subarray(60,rel);
}

// Only trusted MSVC output for the pinned objects. Follow each REL32 through
// its RIP-relative jump into the corresponding kernel32 IAT slot.
function linked(pe, code) {
  const u = p => pe.readUInt32LE(p), w = p => pe.readUInt16LE(p);
  const h = u(60), opt = h+24, sections = [];
  assert.deepEqual([w(0),u(h),w(h+4),w(opt),w(opt+68)],[0x5a4d,0x4550,0x8664,0x20b,3]);
  assert.equal(u(opt+112+9*8),0); // no TLS callbacks
  for (let i=0;i<w(h+6);i++) {
    const s = opt+w(h+20)+i*40;
    sections.push({rva:u(s+12),off:u(s+20),size:Math.min(u(s+8),u(s+16)),flags:u(s+36)});
  }
  function at(rva,len) {
    const hits = sections.filter(s => s.rva<=rva && rva+len<=s.rva+s.size);
    assert.equal(hits.length,1);
    const pos = hits[0].off+rva-hits[0].rva;
    assert(pos+len<=pe.length);
    return pos;
  }
  const exec = sections.filter(s => s.flags&0x20000000);
  assert.equal(exec.length,1);
  const [text] = exec;
  assert.equal(text.flags>>>30,1);
  const entry = u(opt+16), pos = at(entry,code.length);
  assert(entry>=text.rva && entry+code.length<=text.rva+text.size);
  const imp = at(u(opt+120),40);
  assert(pe.subarray(imp+20,imp+40).every(b => b===0));
  const dll = at(u(imp+12),13);
  assert.equal(pe.toString('ascii',dll,dll+13).toLowerCase(),'kernel32.dll\0');
  const iat = u(imp+16), lookup = at(u(imp),32);
  assert.deepEqual(pe.subarray(lookup,lookup+32),pe.subarray(at(iat,32),at(iat,32)+32));
  assert.equal(pe.readBigUInt64LE(lookup+24),0n);
  const restored = Buffer.from(pe.subarray(pos,pos+code.length));
  for (const [field,name] of calls) {
    const thunk = entry+field+4+restored.readInt32LE(field);
    assert(thunk>=text.rva && thunk+6<=text.rva+text.size);
    const p = at(thunk,6);
    assert.equal(w(p),0x25ff);
    const slot = thunk+6+pe.readInt32LE(p+2)-iat;
    assert([0,8,16].includes(slot));
    assert.equal(u(lookup+slot+4),0);
    const start = at(u(lookup+slot),name.length+3)+2;
    assert.equal(pe.toString('ascii',start,start+name.length+1),name+'\0');
    restored.writeUInt32LE(0,field);
  }
  assert.deepEqual(restored,code);
}
module.exports = {inspect,linked};
