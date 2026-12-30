'use strict';
const assert=require('node:assert/strict');
const {hash}=require('./corpus');
const {source}=require('./pair-data');
const {authorize}=require('./pair');
const {input,check}=require('./runtime-record');
const digest='90fe4b2dbc68555df02f1965551044baadb3e631c5ae29d40593890933b1b2b9';

// Trusted drivers measure the closed build. Tokens are private to one driver
// and bind both the scalar operands and their exact instantiated source.
module.exports=function host() {
  const tokens=new WeakMap();
  function grant(target,x,y) {
    assert(['linux-x64','windows-wasm32'].includes(target),'Target');
    const request=input(x,y).toString('hex');
    const token=Object.freeze({});
    tokens.set(token,{target,x,y,request,program:hash(source(x,y))});
    return token;
  }
  function begin(token,target,request,text,wire,baseline) {
    const allowed=tokens.get(token);
    tokens.delete(token);
    assert(allowed && allowed.target===target && allowed.request===request,'Denied');
    assert(typeof text==='string' && text.length<512 && hash(text)===allowed.program,'Program');
    assert(typeof wire==='string' && wire.length<=4096 && hash(wire)===digest,'Manifest');
    const m=JSON.parse(wire),profile=m[target];
    assert(typeof baseline==='string' && baseline.length<=8192 && hash(baseline)===m.baseline,'Baseline');
    authorize(JSON.stringify(JSON.parse(baseline).contract));
    assert.equal(hash(source(83,2)),m.program);
    const receipts=[JSON.stringify([m.source,profile.caller,profile.reference??null]),
      JSON.stringify(profile.objects),profile.image];
    let stage=0;
    function step(i,value) {
      const prior=stage;
      stage=-1;
      assert.equal(prior,i,'Lifetime');
      if(i===3) return check(allowed.x,allowed.y,value);
      assert.equal(value,receipts[i],'Measurement');
      stage=i+1;
      // Create the only transport input from the immutable grant snapshot.
      if(i===2) return Buffer.from(allowed.request,'hex');
    }
    return Object.freeze({inputs:v=>step(0,v),objects:v=>step(1,v),
      consume:v=>step(2,v),finish:v=>step(3,v)});
  }
  return {grant,begin};
};
