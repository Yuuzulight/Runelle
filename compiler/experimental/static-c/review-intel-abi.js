'use strict';
const assert=require('node:assert/strict');
const {hash}=require('./corpus');
const {read}=require('./darwin-macho');
const body='909f0ddbd5c14fa2e1799e0698dee2bc62bc732367c73914cec3ce3dd05992a0';
const entry='728821394b143d7402b699349ca90b095fbae0abaf218e653baad183b7de49cf';
const image='17fdf614fb5d31312356fc4a6db775e26356ff786f46799da4417ee1c3f1e57c';
const symbol='_runelle_demo_parts';
function object(b,caller) {
  const {text,symbols,imports}=read(b,'x64',false);
  assert.equal(hash(text.code),caller?entry:body);
  assert.deepEqual(symbols.filter(s=>s.type===15).map(s=>s.name),[caller?'_main':symbol]);
  assert.equal(imports.length,caller?3:0);
  assert.equal(text.count,imports.length);
  if(caller) {
    // External, PC-relative, four-byte GOT or branch displacement.
    const sites=[[94,0x4d,'_write'],[70,0x2d,symbol],[34,0x4d,'_read']];
    sites.forEach(([pos,kind,name],i)=>{
      const p=text.rel+8*i,info=b.readUInt32LE(p+4);
      assert.equal(b.readUInt32LE(p),pos);
      assert.equal(info>>>24,kind);
      const s=symbols[info&0xffffff];
      assert(imports.includes(s));
      assert.equal(s.name,name);
    });
  }
  return text;
}
function linked(b,caller,leaf) {
  // Xcode 16.4 signed x86_64 image. The complete pin also covers load
  // commands, chained fixups, symbol strings, padding and code signature.
  assert.equal(b.readUInt32LE(0),0xfeedfacf);
  assert.equal(b.readUInt32LE(4),0x01000007);
  assert.equal(b.readUInt32LE(12),2);
  let p=32;
  const commands=[],segments=[];
  for(let i=0;i<b.readUInt32LE(16);i++) {
    const cmd=b.readUInt32LE(p),n=b.readUInt32LE(p+4);
    assert(n>=8 && p+n<=896);
    commands.push(cmd);
    if(cmd===25) segments.push([b.readUInt32LE(p+56),b.readUInt32LE(p+60)]);
    if(cmd===0x80000028) assert.equal(b.readBigUInt64LE(p+8),896n);
    if(cmd===12) assert.equal(b.toString('latin1',p+24,b.indexOf(0,p+24)),'/usr/lib/libSystem.B.dylib');
    if(cmd===0x80000034) assert.equal(b.readUInt32LE(p+8),8192);
    p+=n;
  }
  assert.deepEqual(commands,[25,25,25,25,0x80000034,0x80000033,2,11,14,50,42,0x80000028,12,38,41,29]);
  assert.deepEqual(segments,[[0,0],[5,5],[3,3],[1,1]]);
  const code=Buffer.from(caller);
  for(const [at,target] of [[34,4096],[70,1024],[94,4104]]) code.writeInt32LE(target-896-at-4,at);
  assert.deepEqual(b.subarray(896,1099),Buffer.concat([code,Buffer.alloc(5),leaf]));
  // Decode the two chained import names and their bound slots independently.
  const u=off=>b.readUInt32LE(8192+off);
  assert.equal(u(16),2);
  assert.equal(u(20),1);
  assert.equal(u(24),0);
  for(const [i,name] of ['_read','_write'].entries()) {
    const fix=b.readBigUInt64LE(4096+8*i);
    assert.equal(fix>>63n,1n);
    const index=Number(fix&0xffffffn);
    assert(index<2);
    const imp=u(u(8)+4*index),start=8192+u(12)+(imp>>>9);
    assert.equal(imp&511,1);
    assert.equal(b.toString('latin1',start,b.indexOf(0,start)),name);
  }
  assert.equal(hash(b),image);
}
module.exports={body,entry,image,object,linked};
