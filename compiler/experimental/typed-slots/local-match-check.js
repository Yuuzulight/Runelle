'use strict';
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const {parse,parseScalar}=require('../../../runelle/pure');
const {lowerMatch}=require('./local-form');
const {split}=require('./allocated-fixtures');
const decl='program enum E(N,S:Int) ';
const expr='match(if true {E.S(2)} else {E.N()}){N()->0,S(x)->x}';
const valid=decl+'return '+expr;
assert.throws(()=>parseScalar(valid),e=>e.detail.code==='UnsupportedData');
const unsupported=[
  decl+'return match(E.N()){N()->0,S(x)->x}',
  valid.replace('E.N()','E.S(3)'),
  decl+'fn f(x:E)->Int{return 1} return 0',
  decl+'fn f()->E{return E.N()} return 0',
  decl+'enum F(A:E,B) return 0',
  decl+'struct F(a:Int) return 0',
  decl+'enum F(A,B,C,D,H) return 0',
  decl+'enum F(A,B) enum G(A,B) enum H(A,B) enum I(A,B) return 0',
  decl+'return if true {0} else {match(E.S(0)){N()->0,S(x)->x}}',
  'program input Bytes enum E(A,B) return 0',
  'program strings enum E(A,B) return 0',
];
for(const input of unsupported){
  parse(input);
  assert.throws(()=>lowerMatch(input),/Unsupported local match/);
}
const malformed=[
  valid.replace('N()->0,',''),
  valid.replace('N()->0','N()->0,N()->1'),
  valid.replace('N()->0','N()->false'),
  valid.replace('N()->0','N()->x'),
  valid.replace('N()->0','N(x)->0'),
  valid.replace('S(x)->x','S()->0'),
  valid.replace('E.S(2)','E.S(true)'),
  valid.replace('E.S(2)','E.Z(2)'),
  decl+'enum F(N,S:Int) return '+expr.replace('E.N()','F.N()'),
  decl+'fn f(x:Int)->Int{return '+expr+'} return 0',
];
for(const input of malformed)assert.throws(()=>parse(input));
const dead=decl+split(8,8).replace('r(1)',expr.replace('N()->0','N()->repeat(0,1,s)').replace('S(x)->x','S(x)->r(x)'));
lowerMatch(dead);
let count=0;
for(const [entry,target] of [['./source','linux-x64'],['./image','linux-x64'],['./darwin-source','darwin-x64'],['./win64-source','windows-x64'],['../typed-wasm/source','wasm32-unknown-unknown']]){
  function refuse(input,args,reason){
    const p=spawnSync(process.execPath,[require.resolve(entry),target,...args],{input,timeout:5000});
    assert.equal(p.status,1);
    assert.equal(p.stdout.length,0);
    assert.match(p.stderr.toString(),reason);
    count++;
  }
  for(const input of [...unsupported,...malformed,dead])
    refuse(input,['--local-match','--optimize'],input===dead?/repeat/:/\S/);
  refuse(valid,[],entry==='./win64-source'||entry==='./darwin-source'?/Usage/:/UnsupportedData/);
  refuse(valid,['--allocated'],/UnsupportedData/);
  refuse(valid,['--local-forms'],/Unsupported local form/);
  refuse(valid,['--local-match','--allocated'],/Usage/);
}
console.log(count,'CLI refusals with empty output');

// All constructor and arm permutations for three variants. Select each leaf.
// The source oracle pads the budget and checks each first-success boundary.
const {checkedRows}=require('./local-form-fixtures');
const {evaluateModule}=require('../../../ir/evaluator');
const orders=['ABC','ACB','BAC','BCA','CAB','CBA'];
const payload={A:'A()',B:'B(3)',C:'C(false)'};
const arm={A:'A()->1',B:'B(x)->add(x,x)',C:'C(t)->if t {0} else {9}'};
const cases=[];
for(const order of orders)for(const arms of orders)for(let j=0;j<3;j++){
  const [a,b,c]=[...order].map(tag=>'T.'+payload[tag]);
  const subject='if '+(j===0)+' {'+a+'} else {if '+(j===1)+' {'+b+'} else {'+c+'}}';
  const expr='match('+subject+'){'+[...arms].map(tag=>arm[tag]).join(',')+'}';
  const tag=order[j];
  cases.push([order+arms+j,'program enum T(A,B:Int,C:Bool) ',expr,
    {A:1,B:6,C:9}[tag],(j===0?4:6)+(tag==='A'?1:4)]);
}
const rows=checkedRows(cases,lowerMatch);
assert.equal(rows.length,216);
for(const [name,m,{want,used}] of rows)for(let fuel=0;fuel<=11;fuel++){
  const r=evaluateModule(m,{fuel});
  assert.equal(r.ok?r.value:r.fault,fuel<used?'Limit':want,name);
  assert.equal(r.fuelRemaining,Math.max(0,fuel-used),name);
}
console.log('108 three-variant selections, 2592 typed observations matched');
