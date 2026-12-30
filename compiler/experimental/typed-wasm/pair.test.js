'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {join}=require('node:path');
const {validateModule,IRValidationError}=require('../../../ir/validator');
const {fromScalarIR}=require('../../../ir/schema');
const {evaluateModule}=require('../../../ir/evaluator');
const {lower}=require('../../scalar');
const {compileRepeats,compileWindows}=require('../typed-slots');
const {sourceCases}=require('../typed-slots/source-fixtures');
const {pairCases}=require('./pair-cases');
const standard=require('./index');
const pair=standard.twoRepeats;
const target='wasm32-unknown-unknown';
const typed=src=>fromScalarIR(lower(src));
const hash=data=>createHash('sha256').update(data).digest('hex');

test('all 34 historical sources in both modes preserve their #250 bytes',()=>{
  const hashes=sourceCases().map(([,mod,{source,opt}])=>{
    const old=standard.compileTyped(mod,target);
    assert.deepEqual(pair.compileSource(source,target,opt),old);
    return hash(old.bytes);
  });
  assert.equal(hashes.length,68);
  assert.equal(hash(hashes.join('\n')),'db2ad37421492371b908ee86c55ca9097c57668525c309be3e3878084d19bc0f');
});

test('two sites are opt-in, not shared with native or default Wasm admission',()=>{
  for(const [,s] of pairCases){
    const m=typed(s);
    assert.throws(()=>compileRepeats(m,'linux-x64'),/Unsupported slots/);
    assert.throws(()=>compileWindows(m,'windows-x64'),/Unsupported slots/);
    assert.throws(()=>standard.compileSource(s,target,true),/Unsupported slots/);
  }
  for(const args of [[],['--two-repeats','--two-repeats'],['--optimize','--two-repeats']]){
    const p=spawnSync(process.execPath,[join(__dirname,'source.js'),target,...args],
      {input:pairCases[0][1],timeout:10000});
    assert.equal(p.status,1);
    assert.equal(p.stdout.length,0);
  }
});

test('refuse a third site even across functions, unused definitions and untaken arms',()=>{
  const helper='system art s(x:Int,i:Int)->Int{return x} art t(x:Int,i:Int)->Int{return repeat(1,x,s)} ';
  for(const s of [
    helper+'return if true {repeat(1,1,s)} else {repeat(0,2,s)}',
    helper+'art u(x:Int,i:Int)->Int{return repeat(1,x,t)} return repeat(1,1,u)',
    helper+'return add(repeat(1,1,t),repeat(1,1,s))'
  ]){
    const m=typed(s);
    validateModule(m);
    assert.throws(()=>pair.compileTyped(m,target),/Unsupported slots/);
    assert.throws(()=>pair.compileSource(s,target,true),/Unsupported slots/);
  }
});

test('recursive, ill-typed, effectful and zero-progress nested steps fail validation',()=>{
  for(const [change,code] of [
    [(a,b,c)=>{b.at(-1).callee=1;},'INVALID_CONTROL_FLOW'],
    [(a,b,c)=>{b.at(-1).callee=2;},'INVALID_CONTROL_FLOW'],
    [(a,b,c)=>{c.at(-1).type='Bool';},'INVALID_CONTROL_FLOW'],
    [(a,b,c)=>{b.at(-1).count='missing';},'DANGLING_BINDING'],
    [(a,b,c)=>{c.at(-1).seed=c.at(-1).id;},'DANGLING_BINDING'],
    [(a,b,c)=>{b.at(-1).cost=10001;},'FUEL_BUDGET_ERROR'],
    [(a,b,c)=>{a[0].op='read';},'UNKNOWN_OPCODE'],
    [(a,b,c)=>{a.splice(0,1);a.forEach(v=>{v.cost=0;});},'FUEL_BUDGET_ERROR'],
  ]){
    const m=typed(pairCases[7][1]);
    change(...m.functions.map(f=>f.body.instructions));
    assert.throws(()=>pair.compileTyped(m,target),e=>e instanceof IRValidationError && e.code===code,code);
  }
  const mixed=typed(pairCases[4][1]);
  const ins=mixed.functions.at(-1).body.instructions;
  ins.at(-1).then.instructions.at(-1).count=ins.at(-1).cond;
  assert.throws(()=>pair.compileTyped(mixed,target),e=>e.code==='TYPE_ERROR');
});

test('explicit repeat charges and shared SSA result survive resetting loop locals',()=>{
  const m=typed(pairCases[0][1]);
  const sites=m.functions.at(-1).body.instructions.filter(v=>v.op==='repeat');
  sites[0].cost=127;
  sites[1].cost=129;
  sites[1].seed=sites[0].id;
  const {bytes}=pair.compileTyped(m,target);
  const api=new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports;
  assert.equal(api.execute(),17n);
  for(let fuel=0;fuel<=285;fuel++){
    const r=evaluateModule(m,{fuel});
    const raw=r.ok?BigInt(r.raw):2147483650n;
    assert.equal(api.observe(fuel),(raw<<16n)|BigInt(r.fuelRemaining));
  }
  assert.equal(api.observe(284),17n<<16n);
});
