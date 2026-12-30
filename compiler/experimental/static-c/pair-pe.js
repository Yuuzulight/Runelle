'use strict';
const assert=require('node:assert/strict');
const {symbol}=require('./pair-caller');
function section(b,h) {
  const at=b.readUInt32LE(h+20),n=b.readUInt32LE(h+16);
  assert(at+n<=b.length);
  return {name:b.toString('ascii',h,h+8).replace(/\0+$/,''),data:b.subarray(at,at+n),
    rva:b.readUInt32LE(h+12),length:b.readUInt32LE(h+8),flags:b.readUInt32LE(h+36)};
}
// Two 40-byte frames with the same inputs. High shifts RAX before return.
function callerCode([x,y]) {
  const b=Buffer.from('4883ec28b900000000ba00000000e8000000004883c428c3'+
    '4883ec28b900000000ba00000000e80000000048c1e8204883c428c3','hex');
  for(const i of [0,24]) {
    b.writeInt32LE(x,i+5);
    b.writeInt32LE(y,i+10);
  }
  return b;
}
function coff(b,row) {
  assert.equal(b.readUInt16LE(0),0x8664);
  assert.equal(b.readUInt16LE(16),0);
  const table=b.readUInt32LE(8),count=b.readUInt32LE(12);
  const text=section(b,20);
  assert.equal(text.name,'.text');
  if(row) assert.deepEqual(text.data,callerCode(row));
  for(let i=0;i<b.readUInt16LE(2);i++) {
    const h=20+i*40,{name}=section(b,h);
    const n=b.readUInt16LE(h+32),r=b.readUInt32LE(h+24);
    assert.equal(n,!row?0:name==='.text'?2:name==='.pdata'?6:0);
    for(let j=0;j<n;j++) {
      const p=r+j*10,k=b.readUInt32LE(p+4),s=table+18*k;
      assert(k<count);
      const pos=b.readUInt32LE(p),type=b.readUInt16LE(p+8);
      if(name==='.text') {
        assert.equal(type,4);
        assert.equal(pos,15+24*j);
        assert.equal(b.readUInt32LE(s),0);
        const str=table+18*count+b.readUInt32LE(s+4);
        assert.equal(b.toString('ascii',str,b.indexOf(0,str)),symbol);
        assert.equal(b.readUInt16LE(s+12),0);
        assert.equal(b[s+16],2);
      } else {
        assert.equal(type,3);
        assert.equal(pos,4*j);
        assert.equal(section(b,20+(b.readUInt16LE(s+12)-1)*40).name,j%3===2?'.xdata':'.text');
      }
    }
  }
  return text.data;
}
function inspect(b,row,entry,body) {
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
  assert.equal(b.readUInt32LE(opt+16),text.rva+(entry==='low'?0:24));
  assert.equal(b.readUInt32LE(opt+136),table.rva);
  assert.equal(b.readUInt32LE(opt+140),24);
  const code=callerCode(row);
  for(const i of [0,1]) {
    assert.equal(table.data.readUInt32LE(12*i),text.rva+24*i);
    assert.equal(table.data.readUInt32LE(12*i+4),text.rva+(i?52:24));
    const u=table.data.readUInt32LE(12*i+8)-unwind.rva;
    assert(u>=0 && u+8<=unwind.length);
    assert.deepEqual([...unwind.data.subarray(u,u+8)],[1,4,1,0,4,0x42,0,0]);
    const at=15+24*i;
    code.writeInt32LE(64-at-4,at);
  }
  assert(text.data.subarray(0,text.length).equals(Buffer.concat([code,Buffer.alloc(12,0xcc),body])),'Linked text');
}
module.exports={coff,inspect};
