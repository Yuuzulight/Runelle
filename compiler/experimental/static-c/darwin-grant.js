'use strict';
// Data only. A grant admits one verification, never a program launch.
const assert=require('node:assert/strict');
const hash=s=>require('node:crypto').createHash('sha256').update(s).digest('hex');
const pin='adaa80f335994c06645316ba1a5ed734047b8a072a7c365c21da27872d42499f';
module.exports=function host() {
  const tokens=new WeakMap();
  function grant(arch,id) {
    assert(['arm64','x64'].includes(arch),'Target');
    assert(['positive','negative'].includes(id),'Image');
    const token=Object.freeze({});
    tokens.set(token,{arch,id});
    return token;
  }
  function begin(token,arch,id,wire,payload) {
    const allowed=tokens.get(token);
    tokens.delete(token);
    assert(allowed && allowed.arch===arch && allowed.id===id,'Denied');
    assert(typeof wire==='string' && wire.length<=4096 && hash(wire)===pin,'Manifest');
    const m=JSON.parse(wire),target=m.targets[arch];
    assert(typeof payload==='string' && payload.length<=4096 && hash(payload)===m.payload,'Source');
    const image=target.images.find(row=>row.id===id);
    const stages=[JSON.stringify([m.source,target.reference,image.assembly]),
      JSON.stringify([target.leaf,image.caller]),image.image];
    let stage=0;
    function check(i,value) {
      const prior=stage;
      stage=-1;
      assert.equal(prior,i,'Lifetime');
      assert.equal(value,stages[i],'Measurement');
      stage=i+1;
    }
    return Object.freeze({body:target.body,inputs:v=>check(0,v),objects:v=>check(1,v),
      consume:v=>check(2,v)});
  }
  return Object.freeze({grant,begin});
};
