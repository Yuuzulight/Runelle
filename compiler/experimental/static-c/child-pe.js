'use strict';
const assert=require('node:assert/strict');
const {symbol}=require('./pair-caller');
// Offsets of the four-byte displacements, independently checked with GNU as.
const sites=[[11,1],[67,2],[98,0],[124,-1],[140,1],[174,3]];
const api=['GetLastError','GetStdHandle','ReadFile','WriteFile'];
function callerCode() {
  return Buffer.from([
    '4883ec48b9f6ffffffff15000000004889442428c744243c00000000',
    '488b4c24288b44243c488d54043041b8070000004129c04c8d4c243848c744242000000000',
    'ff150000000085c074158b44243885c074180144243c837c243c0676beeb61',
    'ff150000000083f86d7556837c243c06754f8b4c24300fbf542434e800000000',
    '4889442430b9f5ffffffff15000000004889c1488d54243041b8080000004c8d4c243848c744242000000000',
    'ff150000000085c0740b837c243808750431c0eb05b80100000048c7442430000000004883c448c3'
  ].join(''),'hex');
}
function section(b,h) {
  const at=b.readUInt32LE(h+20),n=b.readUInt32LE(h+16);
  assert(at+n<=b.length);
  return {name:b.toString('ascii',h,h+8).replace(/\0+$/,''),data:b.subarray(at,at+n),
    rva:b.readUInt32LE(h+12),length:b.readUInt32LE(h+8),flags:b.readUInt32LE(h+36)};
}
function object(b) {
  assert.equal(b.readUInt16LE(0),0x8664);
  assert.equal(b.readUInt16LE(16),0);
  const table=b.readUInt32LE(8),count=b.readUInt32LE(12);
  const names=['.text','.data','.bss','.xdata','.pdata'];
  assert.equal(b.readUInt16LE(2),names.length);
  names.forEach((name,i)=>{
    const h=20+i*40,part=section(b,h);
    assert.equal(part.name,name);
    if(!i) assert(part.data.equals(callerCode()),'Caller');
    const n=b.readUInt16LE(h+32),r=b.readUInt32LE(h+24);
    assert.equal(n,i===0?sites.length:i===4?3:0);
    for(let j=0;j<n;j++) {
      const p=r+j*10,k=b.readUInt32LE(p+4),s=table+18*k;
      assert(k<count);
      const pos=b.readUInt32LE(p),type=b.readUInt16LE(p+8);
      if(!i) {
        const [at,id]=sites[j];
        assert.equal(type,4);
        assert.equal(pos,at);
        assert.equal(b.readUInt32LE(s),0);
        const str=table+18*count+b.readUInt32LE(s+4);
        assert.equal(b.toString('ascii',str,b.indexOf(0,str)),id===-1?symbol:'__imp_'+api[id]);
        assert.equal(b.readUInt16LE(s+12),0);
        assert.equal(b[s+16],2);
      } else {
        assert.equal(type,3);
        assert.equal(pos,4*j);
        assert.equal(section(b,20+(b.readUInt16LE(s+12)-1)*40).name,j===2?'.xdata':'.text');
      }
    }
  });
}
function inspect(b,body) {
  const p=b.readUInt32LE(60),opt=p+24;
  assert.equal(b.readUInt32LE(p),0x4550);
  assert.equal(b.readUInt16LE(p+4),0x8664);
  assert.equal(b.readUInt16LE(p+6),3);
  assert.equal(b.readUInt16LE(p+20),240);
  assert.equal(b.readUInt16LE(opt),0x20b);
  assert(b.readUInt16LE(opt+70)&256);
  assert.equal(b.readUInt32LE(opt+108),16);
  const parts=[0,1,2].map(i=>section(b,opt+240+i*40));
  assert.deepEqual(parts.map(s=>[s.name,s.flags]),
    [['.text',0x60000020],['.rdata',0x40000040],['.pdata',0x40000040]]);
  const [text,r,table]=parts;
  assert.equal(b.readUInt32LE(opt+16),text.rva);
  const dirs={1:[r.rva,40],3:[table.rva,12],12:[r.rva+80,40]};
  for(let i=0;i<16;i++) assert.deepEqual([b.readUInt32LE(opt+112+i*8),
    b.readUInt32LE(opt+116+i*8)],dirs[i]??[0,0]);
  // Exactly one regular import descriptor. No ordinal, bound or delay imports.
  const u=i=>r.data.readUInt32LE(i);
  const string=addr=>{
    const start=addr-r.rva,end=r.data.indexOf(0,start);
    assert(start>=0 && end>=start && end<r.length);
    return r.data.toString('latin1',start,end);
  };
  assert.equal(string(u(12)).toLowerCase(),'kernel32.dll');
  assert.equal(u(0),r.rva+40);
  assert.equal(u(16),r.rva+80);
  assert.equal(r.data.readBigUInt64LE(4),0n);
  assert(r.data.subarray(20,40).equals(Buffer.alloc(20)));
  for(const start of [40,80]) {
    api.forEach((name,i)=>{
      const off=start+8*i;
      assert.equal(u(off+4),0);
      assert.equal(string(u(off)+2),name);
      assert.equal(u(off),u(40+8*i));
    });
    assert.equal(r.data.readBigUInt64LE(start+32),0n);
  }
  const code=callerCode();
  for(const [at,id] of sites) {
    const dest=id===-1?text.rva+224:r.rva+80+8*id;
    code.writeInt32LE(dest-text.rva-at-4,at);
  }
  assert(text.data.subarray(0,text.length).equals(Buffer.concat([code,Buffer.alloc(12,0xcc),body])),'Linked text');
  assert.equal(table.data.readUInt32LE(0),text.rva);
  assert.equal(table.data.readUInt32LE(4),text.rva+code.length);
  const uoff=table.data.readUInt32LE(8)-r.rva;
  assert(uoff>=0 && uoff+8<=r.length);
  assert.deepEqual([...r.data.subarray(uoff,uoff+8)],[1,4,1,0,4,0x82,0,0]);
}
module.exports={callerCode,object,inspect};
