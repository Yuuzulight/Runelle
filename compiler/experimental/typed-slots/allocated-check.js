'use strict';
// Data-only checks. Generated modules are never invoked or linked here.
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const {lower}=require('../../scalar');
const {fromScalarIR}=require('../../../ir/schema');
const {validateModule,IRValidationError}=require('../../../ir/validator');
const {lowerAllocated,compileAllocated}=require('./index');
const {allocated}=require('../typed-wasm');
const {allocatedRows,split}=require('./allocated-fixtures');
const typed=body=>fromScalarIR(lower('program '+body));
const linux='linux-x64',wasm='wasm32-unknown-unknown';
assert.equal(process.argv.length,2);

const {verify:checkLayout}=require('./layout-oracle');
function verify(m){
  const count=checkLayout(m);
  assert.equal(checkLayout(m,true),count);
  return count;
}
const rows=allocatedRows();
for(const [,m] of rows)verify(m);
const sizes=new Set();
for(let n=0;n<=16;n++)sizes.add(verify(typed(split(n>>1,n-(n>>1)))));
assert.equal(sizes.size,17);

// Seeded, bounded generation of forward definitions with calls, direct
// repeat steps, unused helpers, shared targets and conditional captures.
let state=87924;
function choose(n){
  state=(Math.imul(state,1664525)+1013904223)>>>0;
  return (state>>>8)%n;
}
for(let k=0;k<96;k++){
  let src='fn f0(x:Int,i:Int)->Int{return add(x,i)} ';
  for(let j=1;j<=5;j++){
    const expr=()=>{
      const target='f'+choose(j);
      return choose(3)?'repeat('+choose(4)+',x,'+target+')':target+'(x,i)';
    };
    const a=expr(),b=expr();
    src+='fn f'+j+'(x:Int,i:Int)->Int{return '+
      (choose(2)?'if lt(i,2) {'+a+'} else {'+b+'}':'add('+a+','+b+')')+'} ';
  }
  verify(typed(src+'return repeat(2,f'+choose(6)+'(1,2),f5)'));
}
const valid=split(8,8);
const unused=valid.replace('fn r','fn extra(x:Int)->Int{return repeat(0,x,s)} fn r');
const branches=valid.replace('r(1)','if true {r(1)} else {repeat(0,1,s)}');
for(const body of [split(8,9),unused,branches]){
  const m=typed(body);
  validateModule(m);
  assert.throws(()=>compileAllocated(m,linux),/repeat/);
  assert.throws(()=>allocated.compileTyped(m,wasm),/repeat/);
  for(const [entry,target] of [['./source',linux],['./image',linux],['../typed-wasm/source',wasm]]){
    const p=spawnSync(process.execPath,[require.resolve(entry),target,'--allocated','--optimize'],
      {input:'program '+body,timeout:5000});
    assert.equal(p.status,1);
    assert.equal(p.stdout.length,0);
    assert.match(p.stderr.toString(),/repeat/);
  }
}
const invalid=typed(valid);
invalid.functions.at(-1).body.instructions.at(-1).callee=invalid.entry;
assert.throws(()=>lowerAllocated(invalid),IRValidationError);
const wide=structuredClone(rows.find(([n])=>n==='wide schedule')[1]);
wide.functions.at(-1).body.instructions.at(-1).args.pop();
assert.throws(()=>lowerAllocated(wide),IRValidationError);
console.log('48 fixed layouts, 17 site counts, 96 generated DAGs, 9 CLI and 8 typed refusals matched');
