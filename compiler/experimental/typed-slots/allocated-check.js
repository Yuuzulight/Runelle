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

// Independent oracle. Enumerate all static call paths in the original
// instruction trees (including both branches), without memoization or
// relying on planner step order to decide which loops can overlap.
function verify(mod){
  validateModule(mod);
  const before=JSON.stringify(mod);
  const plan=lowerAllocated(mod);
  const ordinal=new Map();
  function each(block,visit){
    for(const op of block.instructions){
      if(op.op==='if'){each(op.then,visit);each(op.else,visit);}
      if(op.op==='repeat'||op.op==='call')visit(op);
    }
  }
  for(const [frame,fn] of mod.functions.entries()){
    each(fn.body,ins=>{
      if(ins.op!=='repeat')return;
      const n=ordinal.size;
      ordinal.set(ins,n);
      const site=plan.sites[n];
      assert.equal(site.frame,frame);
      assert.equal(site.callee,ins.callee);
      assert.equal(plan.frames[frame].slots[site.out].id,ins.id);
    });
  }
  assert.equal(ordinal.size,plan.sites.length);
  const conflicts=Array(ordinal.size).fill(0);
  for(const root of mod.functions.keys()){
    let live=0,own=0,reachable=0,stack=0;
    function walk(frame,active,bytes){
      stack=Math.max(stack,bytes);
      each(mod.functions[frame].body,ins=>{
        if(ins.op==='call'){
          const padded=ins.args.length+(ins.args.length%2);
          walk(ins.callee,active,bytes+8*padded+144);
        }else{
          const n=ordinal.get(ins);
          if(frame===root)own|=1<<n;
          reachable|=1<<n;
          for(const outer of active){
            conflicts[n]|=1<<outer;
            conflicts[outer]|=1<<n;
          }
          live=Math.max(live,active.length+1);
          walk(ins.callee,[...active,n],bytes+160);
        }
      });
    }
    walk(root,[],144);
    assert.deepEqual(plan.frames[root].layout,{own,reachable,stack,live,scratchWords:own?2:0});
  }
  assert.deepEqual(plan.sites.map(s=>s.conflicts),conflicts);
  assert.equal(JSON.stringify(mod),before);
  assert.deepEqual(plan,lowerAllocated(structuredClone(mod)));
  return plan.sites.length;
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
