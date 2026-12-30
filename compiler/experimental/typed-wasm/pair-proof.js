'use strict';
// Fixed source replay. No executable or source input from the caller.
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const assert=require('node:assert/strict');
const {compileTyped,twoRepeats}=require('./index');
const {lower}=require('../../scalar');
const {fromScalarIR}=require('../../../ir/schema');
const {evaluateModule}=require('../../../ir/evaluator');
const {optimizeModule}=require('../../../ir/optimizer');
const {run}=require('../../../runelle/pure');
const {pairCases}=require('./pair-cases');
const target='wasm32-unknown-unknown';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const codes={Overflow:2147483648,Division:2147483649,Limit:2147483650};
const budgets=[...Array.from({length:51},(_,i)=>i),127,128,129,4999,5000,5001,5002,5003,5004,
  5005,5006,5007,9994,9995,9996,9997,9998,9999,10000];
assert.equal(process.argv.length,2);
assert.equal(process.cwd(),join(__dirname,'../../..'));
assert.equal(pairCases.length,22);
console.log(JSON.stringify({node:process.version,v8:process.versions.v8,budgets}));
for(const [name,source,want,used] of pairCases) {
  let hosted;
  try {hosted=run(source);} catch(e) {if(!e.detail)throw e;hosted=e.detail.code;}
  assert.equal(hosted,want,name);
  const original=fromScalarIR(lower(source));
  assert.throws(()=>compileTyped(original,target),/Unsupported slots/);
  const before=JSON.stringify(original);
  for(const optimized of [false,true]){
    const mod=optimized?optimizeModule(original).module:original;
    const {bytes,type}=twoRepeats.compileTyped(mod,target);
    assert(bytes.equals(twoRepeats.compileTyped(structuredClone(mod),target).bytes));
    const args=[join(__dirname,'source.js'),target,'--two-repeats'];
    if(optimized)args.push('--optimize');
    const output=execFileSync(process.execPath,args,{input:source,timeout:10000,maxBuffer:65536,env:{LC_ALL:'C'}});
    assert(bytes.equals(output));
    assert(WebAssembly.validate(output));
    const module=new WebAssembly.Module(output);
    assert.deepEqual(WebAssembly.Module.imports(module),[]);
    assert.deepEqual(WebAssembly.Module.exports(module).map(e=>e.name),['execute','observe']);
    const api=new WebAssembly.Instance(module).exports;
    const raw=BigInt(typeof want==='string'?codes[want]:Number(want));
    assert.equal(api.execute(),raw,name);
    assert.equal(api.observe(10000),(raw<<16n)|BigInt(10000-used),name);
    const trace=Buffer.alloc(8*budgets.length);
    const counts={success:0,Overflow:0,Division:0,Limit:0};
    assert(budgets.includes(used)&&budgets.includes(used-1));
    if(used<10000)assert(budgets.includes(used+1));
    for(const [i,fuel] of budgets.entries()){
      const r=evaluateModule(original,{fuel});
      if(optimized)assert.deepEqual(evaluateModule(mod,{fuel}),r);
      const word=BigInt(r.ok?r.raw:codes[r.fault]);
      const actual=api.observe(fuel);
      assert.equal(actual,(word<<16n)|BigInt(r.fuelRemaining),name+' fuel '+fuel);
      trace.writeBigInt64LE(actual,i*8);
      counts[r.ok?'success':r.fault]++;
    }
    assert.equal(api.execute(),raw);
    console.log(JSON.stringify({name,optimized,type,want,used,counts,wasm:hash(bytes),trace:hash(trace)}));
  }
  assert.equal(JSON.stringify(original),before);
}
console.log(JSON.stringify({modules:pairCases.length*2,pairs:pairCases.length*2*budgets.length}));
