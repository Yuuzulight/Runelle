'use strict';
// This issuer only checks data. The closed driver owns a separate instance.
const assert=require('node:assert/strict');
const {hash}=require('./corpus');
const {rows,source}=require('./pair-data');
const {authorize,select}=require('./pair');
const {words,accept}=require('./single-code');
const pin='265e5694396e23912083ee6828bec9884f1bc8176d09f357b7f7de5a4e71cd61';
module.exports=function host() {
  const live=new WeakMap();
  function grant(index) {
    assert(Number.isInteger(index) && index>=0 && index<rows.length,'Row');
    const token=Object.freeze({});
    live.set(token,index);
    return token;
  }
  function begin(token,target,index,wire,baseline,payload) {
    const allowed=live.get(token);
    live.delete(token);
    assert(allowed!==undefined && allowed===index,'Denied');
    assert(target==='win32-x64','Target');
    assert(typeof wire==='string' && wire.length<=8192 && hash(wire)===pin,'Manifest');
    const m=JSON.parse(wire),image=m.images[index];
    assert(typeof baseline==='string' && baseline.length<=8192 && hash(baseline)===m.baseline,'Baseline');
    const old=JSON.parse(baseline);
    authorize(JSON.stringify(old.contract));
    assert.equal(old['win32-x64'].leaf,m.leaf);
    assert.deepEqual(old['win32-x64'].registers,m.registers);
    assert.deepEqual(words.map(w=>w.toString(16).padStart(16,'0')),m.words);
    assert(typeof payload==='string' && payload.length<=4096 &&
      hash(payload)===m.payload && m.payload===old.payload,'Source');
    const row=rows[index];
    select(source(...row),...row);
    const receipts=[JSON.stringify([m.source,m.reference,image.assembly]),
      JSON.stringify([m.leaf,m.control,image.caller]),image.pe];
    let phase=0;
    function step(i,value) {
      const prior=phase;
      phase=-1;
      assert.equal(prior,i,'Lifetime');
      if(i===3) return accept(index,value);
      assert.equal(value,receipts[i],'Measurement');
      phase=i+1;
    }
    return Object.freeze({inputs:v=>step(0,v),objects:v=>step(1,v),
      consume:v=>step(2,v),finish:status=>step(3,status)});
  }
  return {grant,begin};
};
