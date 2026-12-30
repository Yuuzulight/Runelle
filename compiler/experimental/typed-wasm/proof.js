'use strict';
// No external input, Rust toolchain, host imports or user-supplied modules.
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {join}=require('node:path');
const {compileTyped,compileSource}=require('./index');
const {evaluateModule}=require('../../../ir/evaluator');
const {sourceCases}=require('../typed-slots/source-fixtures');
const {fixed}=require('../typed-slots/fixtures');
const {callCases}=require('../typed-slots/call-fixtures');
const {repeatCases}=require('../typed-slots/repeat-fixtures');
const pins=require('../typed-parity/source-hashes.json');
const traces=require('./rust-traces.json');
const target='wasm32-unknown-unknown';
const hash=data=>createHash('sha256').update(data).digest('hex');
const budgets=[...Array.from({length:151},(_,i)=>i),255,1024,5000,9995,9996,9997,9998,9999,10000];
const codes={Overflow:2147483648,Division:2147483649,Limit:2147483650};
assert.equal(process.argv.length,2);
assert.equal(process.cwd(),join(__dirname,'../../..'));
assert.equal(pins.length,34);
assert.equal(traces.length,34);

// Require exactly type/function/export/code sections, with no memory,
// imports, tables, start function, globals, data or custom payload.
function inspect(bytes) {
  assert.deepEqual([...bytes.subarray(0,8)],[0,97,115,109,1,0,0,0]);
  let p=8;
  for(const id of [1,3,7,10]){
    assert.equal(bytes[p++],id);
    let n=0,k=0,b;
    do {
      assert(p<bytes.length && k<=14);
      b=bytes[p++];
      n+=(b&127)<<k;
      k+=7;
    } while(b&128);
    assert(n>0 && p+n<=bytes.length);
    p+=n;
  }
  assert.equal(p,bytes.length);
  assert(WebAssembly.validate(bytes));
  const module=new WebAssembly.Module(bytes);
  assert.deepEqual(WebAssembly.Module.imports(module),[]);
  assert.deepEqual(WebAssembly.Module.exports(module),[
    {name:'execute',kind:'function'},{name:'observe',kind:'function'}
  ]);
  return new WebAssembly.Instance(module).exports;
}

function check(name,m,want,fixture,index) {
  const json=JSON.stringify(m);
  const {type,bytes}=compileTyped(m,target);
  assert.equal(JSON.stringify(m),json);
  assert.equal(type,m.functions[m.entry].returnType);
  assert.deepEqual(compileTyped(JSON.parse(json),target).bytes,bytes);
  if(fixture){
    const {source,opt}=fixture;
    assert.equal(hash(source),pins[index]);
    assert.deepEqual(compileSource(source,target,opt),{type,bytes});
    const args=[join(__dirname,'source.js'),target];
    if(opt)args.push('--optimize');
    const output=execFileSync(process.execPath,args,{input:source,timeout:10000,
      maxBuffer:65536,env:{LC_ALL:'C'}});
    assert(output.equals(bytes));
  }
  const api=inspect(bytes);
  const full=BigInt(typeof want==='string'?codes[want]:Number(want));
  assert.equal(api.execute(),full,name);
  const trace=Buffer.alloc(8*budgets.length);
  const counts={success:0,Overflow:0,Division:0,Limit:0};
  for(const [i,fuel] of budgets.entries()){
    const r=evaluateModule(m,{fuel});
    const word=BigInt(r.ok?r.raw:codes[r.fault]);
    const value=api.observe(fuel);
    assert.equal(value>>16n,word,name+' raw at '+fuel);
    assert.equal(Number(value&65535n),r.fuelRemaining,name+' fuel at '+fuel);
    trace.writeBigInt64LE(value,8*i);
    counts[r.ok?'success':r.fault]++;
  }
  if(fixture)assert.equal(hash(trace),traces[index],name+' frozen Rust trace');
  for(const b of [-1,10001])assert.equal(api.observe(b),BigInt(codes.Limit)<<16n);
  assert.equal(api.execute(),full,name+' reset after invalid budget');
  console.log(JSON.stringify({name,type,size:bytes.length,wasm:hash(bytes),trace:hash(trace),counts}));
}
const sourceRows=sourceCases();
assert.equal(sourceRows.length,68);
for(const [n,[name,m,f]] of sourceRows.entries())check(name,m,f.want,f,Math.floor(n/2));
const extra=[...fixed(),...callCases(),...repeatCases()].filter(([name])=>
  !/^(?:optimized )?(?:scalar )?\d+$/.test(name));
assert.equal(extra.length,39);
for(const [name,m,want] of extra)check(name,m,want);
console.log(JSON.stringify({node:process.version,v8:process.versions.v8,
  sourceModules:sourceRows.length,sourcePairs:sourceRows.length*budgets.length,
  extraModules:extra.length,extraPairs:extra.length*budgets.length}));
