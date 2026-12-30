'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const {join}=require('node:path');
const {IRValidationError,validateModule}=require('../../../ir/validator');
const {compileTyped,compileSource}=require('./index');
const {alias,typed,chain}=require('../typed-slots/call-fixtures');
const {nested}=require('../typed-slots/fixtures');
const target='wasm32-unknown-unknown';
const emit=m=>compileTyped(m,target);
const load=bytes=>new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports;

test('checked arithmetic agrees with an independent BigInt oracle at signed boundaries',()=>{
  const words=[-2147483648,-2147483647,-65536,-46341,-65,-64,-1,0,1,63,64,46340,46341,2147483646,2147483647];
  for(const a of words)for(const b of words)for(const op of ['add','sub','mul','div']){
    const x=BigInt(a),y=BigInt(b);
    const exact=op==='add'?x+y:op==='sub'?x-y:op==='mul'?x*y:y===0n?null:x/y;
    const want=exact===null?2147483649n:BigInt.asIntN(32,exact)!==exact?2147483648n:exact;
    const src='program return '+op+'('+a+','+b+')';
    const api=load(compileSource(src,target).bytes);
    assert.equal(api.execute(),want,src);
    assert.equal(api.observe(2),2147483650n<<16n,src);
    assert.equal(api.observe(3),want<<16n,src);
    assert.equal(api.observe(4),(want<<16n)|1n,src);
  }
});

test('typed verifier rejects invalid values, names, targets, charges, effects and dead code',()=>{
  for(const [change,code] of [
    [(a,b)=>{b[0].value=2;},'TYPE_ERROR'],
    [(a,b)=>{b[1].value=2147483648;},'TYPE_ERROR'],
    [(a,b)=>{b[1].id=b[0].id;},'DUPLICATE_BINDING'],
    [(a,b)=>{b[3].callee=1;},'INVALID_CONTROL_FLOW'],
    [(a,b)=>{b[3].args.pop();},'TYPE_ERROR'],
    [(a,b)=>{b[3].args[0]='lhs';},'TYPE_ERROR'],
    [(a,b)=>{b[3].cost=10001;},'FUEL_BUDGET_ERROR'],
    [(a,b)=>{b[3].import='io';},'EXTRA_FIELD'],
    [a=>{a[4].else.instructions[0].op='write';},'UNKNOWN_OPCODE'],
    [a=>{a[4].else.instructions[0].lhs='sub';},'DANGLING_BINDING'],
  ]){
    const m=alias(1);
    change(...m.functions.map(f=>f.body.instructions));
    assert.throws(()=>emit(m),e=>e instanceof IRValidationError && e.code===code);
  }
  for(const input of [null,{},Buffer.from('abc'),{version:'unknown'}])assert.throws(()=>emit(input));
});

test('the profile rejects valid IR beyond its bounds before encoding or folding',()=>{
  const two='fn s(x:Int,i:Int)->Int{return x} return if true {0} else {repeat(2,repeat(1,1,s),s)}';
  for(const [m,msg] of [
    [typed(chain(9,1,'x0')),/eight functions/],
    [typed(chain(2,9,'x0')),/parameter limit/],
    [nested(5),/branch depth/],
    [typed(two),/Unsupported slots instruction/],
    [typed('fn s(x:Int,i:Int)->Int{return x} fn later()->Int{return repeat(1,1,s)} return 0'),/Unsupported slots/]
  ]){
    validateModule(m);
    assert.throws(()=>emit(m),msg);
  }
  assert.throws(()=>compileSource('program '+two,target,true),/Unsupported slots/);
  assert.throws(()=>compileSource('program return '+'add(1,'.repeat(16)+'1'+')'.repeat(16),target,true),/value limit/);
  assert.throws(()=>compileTyped(alias(1),'linux-x64'),/Unsupported Wasm target/);
});

test('aliases and captured branches keep results and remaining fuel isolated',()=>{
  const m=alias(1),a=emit(m),b=emit(m);
  assert.deepEqual(a,b);
  assert.notEqual(a.bytes.buffer,b.bytes.buffer);
  a.bytes.fill(0);
  const api=load(b.bytes);
  assert.equal(api.execute(),23n);
  assert.equal(api.observe(0),2147483650n<<16n);
  assert.equal(api.observe(32),23n<<16n);
  assert.equal(api.execute(),23n);
  const trap=load(emit(alias(0)).bytes);
  assert.equal(trap.observe(16),2147483649n<<16n);
  assert.equal(trap.observe(15),2147483650n<<16n);
});

test('the source-only stdin command fails closed with empty stdout',()=>{
  for(const [input,args] of [
    ['program return 0',['linux-x64']],
    ['program return 0',[target,'--run']],
    ['program return true',[target,'--optimize','--extra']],
    ['program input Bytes return 1',[target]],
    ['system wards return 1',[target]],
    ['program return add(true,2)',[target,'--optimize']],
    [JSON.stringify(alias(1)),[target]],
    [Buffer.from([0xff]),[target]],
    ['program return 0'.padEnd(8193),[target]],
  ]){
    const p=spawnSync(process.execPath,[join(__dirname,'source.js'),...args],{input,timeout:10000});
    assert.ifError(p.error);
    assert.equal(p.status,1);
    assert.equal(p.stdout.length,0);
    assert(p.stderr.length>0);
  }
});
