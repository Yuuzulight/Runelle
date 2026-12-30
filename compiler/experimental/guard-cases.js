'use strict';
const assert=require('node:assert/strict');
const {compilePairGuard}=require('./linux-x64');
module.exports=function cases({closed,source,qualify,verifyBatch,pack,ranged,guarded,corpus,lower}) {
  const min=-2147483648,max=2147483647,overflow=max+1,division=max+2;
  assert.equal(require('node:crypto').createHash('sha256').update(guarded.build(source).object).digest('hex'),
    '3276322d747b419c783e5bec9b4cc9f67e1941824e3cab70adc354225a8c513f');
  for(const [s] of corpus) assert.deepEqual(guarded.build(s),ranged.build(s));
  for(const target of ['linux-arm64','darwin-x64','win32-x64',undefined])
    assert.throws(()=>compilePairGuard(source,target),/Unsupported target/);
  assert.throws(()=>guarded.build(source.replace('f(0,0)','f(1,0)')),/Invalid pair entry/);
  const bad=lower(source);bad[0][2][1]='Bool';
  assert.throws(()=>require('../x64').sysvGuardText(bad),/Invalid scalar IR/);
  const div=(a,b)=>!b?division:a===min&&b===-1?overflow:Number(BigInt(a)/BigInt(b));
  const int=x=>x<min||x>max?overflow:Number(x);
  let n=0;
  function test(body,changed,oracle) {
    const s=closed(body,'fn g(t:Int)->Int{return t} ');
    assert.equal(guarded.build(s).object.equals(ranged.build(s).object),!changed);
    const xs=[min,min+1,-129,-128,-3,-1,0,1,2,3,17,127,128,max-1,max];
    const rows=xs.flatMap(a=>xs.map(b=>[a,b,oracle(a,b)]));
    const data=pack(s,rows);
    for(const api of [ranged,guarded]) {qualify(s,api);verifyBatch(data);}
    n+=rows.length;
  }
  test('if eq(a,0){-2147483648}else{if lt(b,128){g(div(a,b))}else{-2147483648}}',true,
    (a,b)=>a===0||b>=128?min:div(a,b));
  test('if eq(a,b){g(add(a,b))}else{0}',true,(a,b)=>a===b?int(a+b):0);
  test('if lt(a,b){2147483647}else{g(sub(a,b))}',true,(a,b)=>a<b?max:int(a-b));
  test('if lt(b,0){g(mul(a,b))}else{7}',true,(a,b)=>b<0?int(BigInt(a)*BigInt(b)):7);
  test('if eq(b,0){3}else{if eq(b,-1){3}else{g(div(a,b))}}',true,(a,b)=>!b||b===-1?3:div(a,b));
  test('if eq(b,0){3}else{if eq(b,-1){4}else{g(div(a,b))}}',false,(a,b)=>!b?3:b===-1?4:div(a,b));
  test('if eq(a,b){a}else{g(div(a,b))}',false,(a,b)=>a===b?a:div(a,b));
  test('if lt(a,0){g(div(a,b))}else{g(add(a,b))}',false,(a,b)=>a<0?div(a,b):int(a+b));
  test('if eq(a,0){7}else{g(div(add(a,1),b))}',false,(a,b)=>!a?7:a===max?overflow:div(a+1,b));
  console.error(n,'guard holdouts per revision');
};
