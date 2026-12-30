'use strict';
// Only for the trusted test link. The CRT, host and local toolchain are trusted.
// Locate the complete pinned contribution, including all private helpers.
const assert=require('node:assert/strict');
function linked(pe,code,starts,wide=false){
  const u=p=>pe.readUInt32LE(p),h=u(60),w=p=>pe.readUInt16LE(p),opt=h+24;
  assert.equal(w(0),0x5a4d);
  assert.equal(u(h),0x4550);
  assert.equal(w(h+4),0x8664);
  assert.equal(w(opt),0x20b);
  const sections=[];
  for(let i=0;i<w(h+6);i++){
    const at=opt+w(h+20)+40*i,flags=u(at+36);
    const off=u(at+20),len=Math.min(u(at+8),u(at+16));
    assert(off+len<=pe.length);
    const exec=!!(flags&0x20000000);
    if(exec)assert.equal(flags>>>30,1);
    sections.push({exec,rva:u(at+12),bytes:pe.subarray(off,off+len)});
  }
  const executable=sections.filter(s=>s.exec);
  assert.equal(executable.length,1);
  const text=executable[0],delta=text.bytes.indexOf(code);
  assert(delta>=0&&text.bytes.lastIndexOf(code)===delta);
  function data(rva,n){
    const sec=sections.filter(s=>!s.exec&&s.rva<=rva&&rva+n<=s.rva+s.bytes.length);
    assert.equal(sec.length,1);
    const at=rva-sec[0].rva;
    return sec[0].bytes.subarray(at,at+n);
  }
  const base=text.rva+delta,table=data(u(opt+136),u(opt+140));
  assert.equal(table.length%12,0);
  let i=0;
  for(let p=0;p<table.length;p+=12){
    const begin=table.readUInt32LE(p),end=table.readUInt32LE(p+4);
    if(end<=base||begin>=base+code.length)continue;
    assert.equal(begin,base+starts[i]);
    assert.equal(end,base+(starts[++i]??code.length));
    assert.equal(data(table.readUInt32LE(p+8),12).toString('hex'),wide?'011003000801240001500000':'0110030008011c0001500000');
  }
  assert.equal(i,starts.length);
}
module.exports={linked};
