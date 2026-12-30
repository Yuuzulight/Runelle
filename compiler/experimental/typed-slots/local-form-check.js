'use strict';
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const {parse,parseScalar}=require('../../../runelle/pure');
const {lowerLocal}=require('./local-form');
const {split}=require('./allocated-fixtures');
const decl='program struct P(a:Int,b:Bool) ';
const valid=decl+'return P(3,false).a';
assert.throws(()=>parseScalar(valid),e=>e.detail.code==='UnsupportedData');
const rejected=[
  'program return 1',
  decl+'struct Q(x:P) return 0',
  decl+'fn f(p:P)->Int{return p.a} return 0',
  decl+'fn f(x:Int)->P{return P(x,true)} return f(1).a',
  decl+'struct Q(x:Int) struct R(x:Int) struct S(x:Int) struct T(x:Int) return 0',
  decl+'struct Q(a:Int,b:Int,c:Int,d:Int,e:Int,f:Int,g:Int,h:Int,i:Int) return 0',
  'program input Bytes struct P(a:Int) return 0',
  'program strings struct P(a:Int) return 0',
];
for(const input of rejected){
  parse(input);
  assert.throws(()=>lowerLocal(input),/Unsupported local form/);
}
const malformed=[
  decl+'struct Q(a:Int,b:Bool) return if true {P(1,true)} else {Q(1,true)}.a',
  decl+'return if true {0} else {P(true,1).a}',
  decl+'return P(1,false).c',
  decl+'return P(1).a',
  'program struct P(a:Int,a:Int) return 0',
  'program import M.f struct P(a:Int) return 0',
];
for(const input of malformed)assert.throws(()=>parse(input));
const dead=decl+split(8,8).replace('r(1)','if true {r(1)} else {repeat(0,1,s)}');
lowerLocal(dead);
let count=0;
for(const [entry,target] of [['./source','linux-x64'],['./image','linux-x64'],['./darwin-source','darwin-x64'],['./win64-source','windows-x64'],['../typed-wasm/source','wasm32-unknown-unknown']]){
  function refuse(input,args,reason){
    const p=spawnSync(process.execPath,[require.resolve(entry),target,...args],{input,timeout:5000});
    assert.equal(p.status,1);
    assert.equal(p.stdout.length,0);
    assert.match(p.stderr.toString(),reason);
    count++;
  }
  for(const input of [...rejected,...malformed,dead])
    refuse(input,['--local-forms','--optimize'],input===dead?/repeat/:/\S/);
  refuse(valid,[],entry==='./win64-source'||entry==='./darwin-source'?/Usage/:/UnsupportedData/);
  refuse(valid,['--allocated'],/UnsupportedData/);
  refuse(valid,['--local-forms','--allocated'],/Usage/);
}
console.log(count,'CLI refusals with empty output');
