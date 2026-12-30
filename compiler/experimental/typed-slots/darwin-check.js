'use strict';
const assert=require('node:assert/strict');
function checkObject(b,text){
  const u=p=>b.readUInt32LE(p);
  const words=(p,n)=>Array.from({length:n},(_,i)=>u(p+4*i));
  const zeros=n=>Array(n).fill(0);
  const n=text.length;
  assert(n>0&&n<=65536);
  assert.deepEqual(words(0,8),[0xfeedfacf,0x1000007,3,1,4,280,0,0]);
  assert.deepEqual(words(32,18),[25,152,...zeros(6),n,0,320,0,n,0,7,7,1,0]);
  assert.equal(b.toString('latin1',104,136),'__text'+'\0'.repeat(10)+'__TEXT'+'\0'.repeat(10));
  assert.deepEqual(words(136,12),[0,0,n,0,320,4,0,0,0x80000400,0,0,0]);
  assert.deepEqual(words(184,6),[50,24,1,720896,0,0]);
  const sym=b.length-32;
  assert.equal(sym%8,0);
  assert(sym>=320+n&&sym<328+n);
  assert.deepEqual(words(208,6),[2,24,sym,1,sym+16,16]);
  assert.deepEqual(words(232,22),[11,80,0,0,0,1,1,...zeros(15)]);
  assert.deepEqual(b.subarray(320,320+n),text);
  assert(b.subarray(320+n,sym).every(v=>v===0));
  assert.deepEqual(words(sym,4),[1,271,0,0]);
  assert.equal(b.toString('latin1',sym+16),'\0_runelle_slots\0');
}

// Trusted local clang link. Resolve the actual symbol in executable __text.
function checkLinked(b,address,text){
  const u=p=>b.readUInt32LE(p);
  const str=p=>b.toString('latin1',p,p+16).split('\0')[0];
  assert.equal(u(0),0xfeedfacf);
  assert.equal(u(4),0x1000007);
  assert.equal(u(12),2);
  let p=32,found=0;
  const end=p+u(20);
  assert(end<=b.length);
  for(let i=0;i<u(16);i++){
    const size=u(p+4);
    assert(size>=8&&p+size<=end);
    if(u(p)===25&&str(p+8)==='__TEXT'){
      assert.equal(u(p+60),5);
      assert.equal(size,72+80*u(p+64));
      for(let s=p+72;s<p+size;s+=80){
        if(str(s)!=='__text')continue;
        assert.equal(str(s+16),'__TEXT');
        const d=address-b.readBigUInt64LE(s+32);
        assert(d>=0n&&d+BigInt(text.length)<=b.readBigUInt64LE(s+40));
        const off=u(s+48)+Number(d);
        assert.deepEqual(b.subarray(off,off+text.length),text);
        found++;
      }
    }
    p+=size;
  }
  assert.equal(p,end);
  assert.equal(found,1);
}
module.exports={checkObject,checkLinked};
