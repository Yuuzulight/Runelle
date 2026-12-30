'use strict';
const assert=require('node:assert/strict');
const {hash}=require('./corpus');
const {symbol,limits}=require('./offset');
const target='x86_64-pc-windows-msvc';
const digest='dbfac20781e7d3fa7ad9744d3a231fef04b0fbf75df2dd24935099ae88386ce6';
const body=Buffer.from('8b51040faf5108b801000000700b0311700748c1e2204889d0c3','hex');
const entrySize=6027,caseSize=81,caseCount=14;
const caseAt=i=>entrySize+i*caseSize;
const leafAt=7168; // next 16-byte boundary after 7161 caller bytes

function host() {
  const live=new WeakMap();
  function grant(id) {
    assert(id==='positive'||id==='negative','Denied');
    const token=Object.freeze({});
    live.set(token,id);
    return token;
  }
  function begin(token,id,arch,wire,payload) {
    const allowed=live.get(token);
    live.delete(token);
    assert(allowed && allowed===id,'Denied');
    assert.equal(arch,target,'Target');
    assert(typeof wire==='string' && wire.length<=4096 && hash(wire)===digest,'Manifest');
    const m=JSON.parse(wire);
    assert.equal(hash(payload),m.sourceAndFuel,'Source');
    const image=m.images.find(row=>row.id===id);
    const expected=[JSON.stringify([m.source,m.reference,image.assembly]),
      JSON.stringify([m.leaf,m.control,image.caller]),image.pe];
    let stage=0;
    function advance(i,receipt) {
      const prior=stage;
      stage=-1;
      assert.equal(prior,i,'Lifetime');
      assert.equal(receipt,expected[i],'Measurement');
      stage=i+1;
    }
    return Object.freeze({inputs:v=>advance(0,v),objects:v=>advance(1,v),
      consume:v=>advance(2,v),image:Object.freeze(image)});
  }
  return {grant,begin};
}

// COFF section table begins immediately after the 20-byte file header.
function section(b,h) {
  const at=b.readUInt32LE(h+20),size=b.readUInt32LE(h+16);
  assert(at+size<=b.length);
  return {name:b.toString('ascii',h,h+8).replace(/\0+$/,''),
    data:b.subarray(at,at+size),flags:b.readUInt32LE(h+36),
    rva:b.readUInt32LE(h+12),length:b.readUInt32LE(h+8)};
}
function coff(b,caller=false) {
  assert.equal(b.readUInt16LE(0),0x8664);
  assert.equal(b.readUInt16LE(16),0);
  const symbols=b.readUInt32LE(8),count=b.readUInt32LE(12);
  const strings=symbols+18*count;
  const text=section(b,20);
  assert.equal(text.name,'.text');
  if (!caller) assert.deepEqual(text.data,body);
  for (let i=0;i<b.readUInt16LE(2);i++) {
    const h=20+40*i,{name}=section(b,h);
    const n=b.readUInt16LE(h+32),r=b.readUInt32LE(h+24);
    assert.equal(n,!caller?0:name==='.text'?14:name==='.pdata'?45:0);
    for(let j=0;j<n;j++) {
      const off=r+10*j,index=b.readUInt32LE(off+4),sym=symbols+18*index;
      assert(index<count);
      const pos=b.readUInt32LE(off),type=b.readUInt16LE(off+8);
      if(name==='.text') {
        assert.equal(type,4); // IMAGE_REL_AMD64_REL32
        assert.equal(pos,caseAt(j)+39);
        assert.equal(text.data[pos-1],0xe8);
        assert.equal(text.data.readUInt32LE(pos),0);
        assert.equal(b.readUInt32LE(sym),0);
        const start=strings+b.readUInt32LE(sym+4);
        assert.equal(b.toString('ascii',start,b.indexOf(0,start)),symbol);
        assert.equal(b.readUInt16LE(sym+12),0);
        assert.equal(b[sym+16],2);
      } else {
        assert.equal(type,3); // IMAGE_REL_AMD64_ADDR32NB
        assert.equal(pos,4*j);
        const sectionIndex=b.readUInt16LE(sym+12);
        assert.equal(section(b,20+(sectionIndex-1)*40).name,j%3===2?'.xdata':'.text');
      }
    }
  }
  return text.data;
}

// Decode the entry independently. Check every immediate and both the short
// and long forms of the branches to the first-mismatch return.
function checkCaller(code,{args,expected},image) {
  let pos=0;
  function bytes(hex) {
    const end=pos+hex.length/2;
    assert.equal(code.subarray(pos,end).toString('hex'),hex);
    pos=end;
  }
  function word(n) {
    assert.equal(code.readInt32LE(pos),n);
    pos+=4;
  }
  function mismatch() {
    if(code[pos]===0x75) {
      bytes('75');
      assert.equal(pos+1+code.readInt8(pos),entrySize-8);
      pos++;
    } else {
      bytes('0f85');
      word(entrySize-8-pos-4);
    }
  }
  bytes('4883ec28');
  assert.equal(expected.length,112);
  expected.forEach(({result,spent,calls},i)=>{
    bytes('b9');
    word(limits[i%8]);
    bytes('e8');
    word(caseAt(Math.floor(i/8))-pos-4);
    bytes('49ba');
    word(i+1===image.exit?0:result.fault?{Overflow:1,Limit:3}[result.fault]:0);
    word(result.value??0);
    bytes('41b9');
    word(i+1);
    bytes('4c39d0');
    mismatch();
    bytes('83fa');
    assert.equal(code[pos++],spent);
    mismatch();
    bytes('4183f8');
    assert.equal(code[pos++],calls);
    mismatch();
  });
  bytes('4531c94489c84883c428c3');
  assert.equal(pos,entrySize);
  assert.equal(code.length,caseAt(caseCount));
  assert.equal(args.length,caseCount);
  args.forEach((row,i)=>{
    const at=caseAt(i);
    assert.equal(code.subarray(at,at+9).toString('hex'),'4883ec3883f905722f');
    row.forEach((value,k)=>{
      const p=at+9+8*k;
      assert.deepEqual([...code.subarray(p,p+4)],[0xc7,0x44,0x24,32+4*k]);
      assert.equal(code.readInt32LE(p+4),value);
    });
    assert.equal(code.subarray(at+33,at+39).toString('hex'),'488d4c2420e8');
  });
  assert.equal(hash(code),image.text); // also reproduced independently with GNU as
}

function inspect(pe,caller) {
  const p=pe.readUInt32LE(60),opt=p+24;
  assert.equal(pe.readUInt32LE(p),0x4550);
  assert.equal(pe.readUInt16LE(p+4),0x8664);
  assert.equal(pe.readUInt16LE(p+6),3);
  assert.equal(pe.readUInt16LE(p+20),240);
  assert.equal(pe.readUInt16LE(opt),0x20b);
  assert(pe.readUInt16LE(opt+70)&256);
  assert.equal(pe.readUInt32LE(opt+108),16);
  for(let i=0;i<16;i++) if(i!==3) assert.equal(pe.readBigUInt64LE(opt+112+i*8),0n);
  const sections=[0,1,2].map(i=>section(pe,opt+240+i*40));
  assert.deepEqual(sections.map(s=>[s.name,s.flags]),
    [['.text',0x60000020],['.rdata',0x40000040],['.pdata',0x40000040]]);
  const [text,unwind,table]=sections;
  assert.equal(pe.readUInt32LE(opt+16),text.rva);
  assert.equal(pe.readUInt32LE(opt+136),table.rva);
  assert.equal(pe.readUInt32LE(opt+140),15*12);
  const linked=Buffer.from(caller);
  for(let i=0;i<=caseCount;i++) {
    const a=table.data.readUInt32LE(12*i)-text.rva;
    const b=table.data.readUInt32LE(12*i+4)-text.rva;
    const u=table.data.readUInt32LE(12*i+8)-unwind.rva;
    assert.equal(a,i?caseAt(i-1):0);
    assert.equal(b,caseAt(i));
    assert(u>=0 && u+8<=unwind.length);
    assert.deepEqual([...unwind.data.subarray(u,u+8)],[1,4,1,0,4,i?0x62:0x42,0,0]);
    if(i) linked.writeInt32LE(leafAt-(a+43),a+39);
  }
  assert.deepEqual(text.data.subarray(0,text.length),
    Buffer.concat([linked,Buffer.alloc(leafAt-linked.length,0xcc),body]));
}
module.exports={host,target,coff,checkCaller,inspect};
