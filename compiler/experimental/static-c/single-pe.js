'use strict';
const assert=require('node:assert/strict');
const {symbol}=require('./pair-caller');
const {rows}=require('./pair-data');
const {expected}=require('./pair');

// Reconstruct all instructions independently, including the sorted dictionary
// derived from signed BigInt arithmetic, the row tag and its complement.
function callerCode(index,linked=false) {
  const [x,y]=rows[index];
  const values=[...new Set(rows.map(([a,b])=>expected(a,b)))].sort((a,b)=>a<b?-1:1);
  assert.equal(values.length,11);
  const prefix=Buffer.from('4883ec28b900000000ba00000000e80000000031c9','hex');
  prefix.writeInt32LE(x,5);
  prefix.writeInt32LE(y,10);
  if(linked) prefix.writeInt32LE(272-19,15);
  const comparisons=values.map((v,id)=>{
    // movabs r10,word / mov edx,token / cmp rax,r10 / cmove ecx,edx
    const b=Buffer.from('49ba0000000000000000ba000043534c39d00f44ca','hex');
    b.writeBigUInt64LE(v,2);
    b[12]=16*index+id;
    b[11]=255-b[12];
    return b;
  });
  return Buffer.concat([prefix,...comparisons,Buffer.from('89c84883c428c3','hex')]);
}
function section(b,h) {
  const at=b.readUInt32LE(h+20),n=b.readUInt32LE(h+16);
  assert(at+n<=b.length);
  return {name:b.toString('ascii',h,h+8).replace(/\0+$/,''),data:b.subarray(at,at+n),
    rva:b.readUInt32LE(h+12),length:b.readUInt32LE(h+8),flags:b.readUInt32LE(h+36)};
}
function object(b,index) {
  assert.equal(b.readUInt16LE(0),0x8664);
  assert.equal(b.readUInt16LE(16),0);
  const table=b.readUInt32LE(8),count=b.readUInt32LE(12);
  const names=[];
  for(let i=0;i<b.readUInt16LE(2);i++) {
    const h=20+i*40,{name,data}=section(b,h);
    names.push(name);
    if(name==='.text') assert(data.equals(callerCode(index)),'Caller');
    const n=b.readUInt16LE(h+32),r=b.readUInt32LE(h+24);
    assert.equal(n,name==='.text'?1:name==='.pdata'?3:0);
    for(let j=0;j<n;j++) {
      const p=r+j*10,k=b.readUInt32LE(p+4),s=table+18*k;
      assert(k<count);
      const pos=b.readUInt32LE(p),type=b.readUInt16LE(p+8);
      if(name==='.text') {
        assert.equal(type,4);
        assert.equal(pos,15);
        assert.equal(b.readUInt32LE(s),0);
        const str=table+18*count+b.readUInt32LE(s+4);
        assert.equal(b.toString('ascii',str,b.indexOf(0,str)),symbol);
        assert.equal(b.readUInt16LE(s+12),0);
        assert.equal(b[s+16],2);
      } else {
        assert.equal(type,3);
        assert.equal(pos,4*j);
        assert.equal(section(b,20+(b.readUInt16LE(s+12)-1)*40).name,j===2?'.xdata':'.text');
      }
    }
  }
  assert.deepEqual(names,['.text','.data','.bss','.xdata','.pdata']);
}
function inspect(b,index,body) {
  const p=b.readUInt32LE(60),opt=p+24;
  assert.equal(b.readUInt32LE(p),0x4550);
  assert.equal(b.readUInt16LE(p+4),0x8664);
  assert.equal(b.readUInt16LE(p+6),3);
  assert.equal(b.readUInt16LE(p+20),240);
  assert.equal(b.readUInt16LE(opt),0x20b);
  assert(b.readUInt16LE(opt+70)&256);
  assert.equal(b.readUInt32LE(opt+108),16);
  for(let i=0;i<16;i++) if(i!==3) assert.equal(b.readBigUInt64LE(opt+112+i*8),0n);
  const parts=[0,1,2].map(i=>section(b,opt+240+i*40));
  assert.deepEqual(parts.map(s=>[s.name,s.flags]),
    [['.text',0x60000020],['.rdata',0x40000040],['.pdata',0x40000040]]);
  const [text,unwind,table]=parts;
  assert.equal(b.readUInt32LE(opt+16),text.rva);
  assert.equal(b.readUInt32LE(opt+136),table.rva);
  assert.equal(b.readUInt32LE(opt+140),12);
  assert.equal(table.data.readUInt32LE(0),text.rva);
  assert.equal(table.data.readUInt32LE(4),text.rva+259);
  const u=table.data.readUInt32LE(8)-unwind.rva;
  assert(u>=0 && u+8<=unwind.length);
  assert.deepEqual([...unwind.data.subarray(u,u+8)],[1,4,1,0,4,0x42,0,0]);
  assert(text.data.subarray(0,text.length).equals(Buffer.concat([
    callerCode(index,true),Buffer.alloc(13,0xcc),body])),'Linked text');
}
module.exports={callerCode,object,inspect};
