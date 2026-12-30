'use strict';
const assert=require('node:assert/strict');
const {hash}=require('./corpus');
const {authorize,select}=require('./pair');
const {rows,source}=require('./pair-data');
const digest='5b2d9889af0ea5ae23953f115339cf6248742b0071aee4e421e3a8b257553a57';
module.exports=function host() {
  const live=new WeakMap();
  function grant(target,index,entry) {
    assert(target==='linux-x64' || target==='win32-x64','Target');
    assert(target==='linux-x64'?index===0 && entry==='image':
      Number.isInteger(index) && index>=0 && index<rows.length && ['low','high'].includes(entry),'Scope');
    const token=Object.freeze({});
    live.set(token,{target,index,entry});
    return token;
  }
  function begin(token,target,index,entry,wire,payload) {
    const scope=live.get(token);
    live.delete(token);
    assert(scope && scope.target===target && scope.index===index && scope.entry===entry,'Denied');
    assert(typeof wire==='string' && wire.length<=8192 && hash(wire)===digest,'Manifest');
    const m=JSON.parse(wire);
    assert(typeof payload==='string' && payload.length<=4096 && hash(payload)===m.payload,'Source');
    authorize(JSON.stringify(m.contract));
    for(const [x,y] of rows) select(source(x,y),x,y);
    const profile=m[target],image=profile.rows?profile.rows[index]:profile;
    const required=[JSON.stringify([m.source,profile.reference,image.assembly]),
      JSON.stringify([profile.leaf,image.caller]),image[entry]];
    let phase=0;
    function step(i,value) {
      const prior=phase;
      phase=-1;
      assert.equal(prior,i,'Lifetime');
      assert.equal(value,required[i],'Measurement');
      phase=i+1;
    }
    return Object.freeze({inputs:v=>step(0,v),objects:v=>step(1,v),consume:v=>step(2,v)});
  }
  return {grant,begin};
};
