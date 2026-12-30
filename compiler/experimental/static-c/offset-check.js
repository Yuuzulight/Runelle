'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {run}=require('../../../runelle/pure');
const {target}=require('./contract');
const {hash,min,max}=require('./corpus');
const {authorizeOffset,ticket,selectOffset,reference,decode,corpus,symbol}=require('./offset');
const {host}=require('./manifest');
const read=f=>fs.readFileSync(path.join(__dirname,f),'utf8').replaceAll('\r\n','\n');
const example=read('offset.runelle');
const wire=read('offset-manifest.json');
const {args,payload,expected}=corpus(example);
const issuer=host();
const begin=(token=issuer.grant('offset'),doc=wire,data=payload)=>
  issuer.begin(token,doc,target,'offset',data);

test('literal checked offset preserves intermediate overflow and exact visits',()=>{
  assert.deepEqual(selectOffset(example),[10,4,8]);
  assert.deepEqual(reference(10,4,8),{value:42});
  assert.deepEqual(reference(-1,min,-1),{fault:'Overflow'});
  assert.deepEqual(reference(max,1,1),{fault:'Overflow'});
  assert.deepEqual(reference(min,max,1),{value:-1});
  assert.equal(expected.length,112);
  assert.equal(expected.filter(e=>e.result.fault==='Overflow').length,18);
  assert.equal(expected.filter(e=>e.result.fault==='Limit').length,70);
  for (const expr of ['add(mul(4,8),10)','sub(10,mul(4,8))','add(10,add(4,8))',
    'add(div(1,0),mul(4,8))','add(10,mul(add(1,3),8))','add(10,mul(4,div(8,1)))'])
    assert.throws(()=>selectOffset('program return '+expr),/Shape/);
  assert.throws(()=>selectOffset('program fn more()->Int{return 0} return add(10,mul(4,8))'),/Shape/);
  assert.throws(()=>selectOffset(example+' '.repeat(128)),/Source/);
  assert.throws(()=>run('program return runelle_demo_offset(10,4,8)'),e=>e.detail?.code==='Unknown');
});

test('exact by-value shape, target, range and result protocol',()=>{
  authorizeOffset(ticket,target);
  assert.throws(()=>authorizeOffset(ticket,'win32-x64'),/Target/);
  for (const edit of [s=>s.params[0].type.fields.reverse(),s=>s.params[0].type.fields.pop(),
    s=>s.params[0].direction='inout',s=>s.params[0].type='Ptr',s=>s.returns.fields.reverse(),
    s=>s.variadic=true,s=>s.maxCallBytes++,s=>s.name='other',s=>s.library='libc']) {
    const bad=JSON.parse(ticket); edit(bad);
    assert.throws(()=>authorizeOffset(JSON.stringify(bad),target),/Signature/);
  }
  for (const n of [min-1,max+1,true,NaN,1.5,0n,null])
    for (const i of [0,1,2]) {
      const row=[1,2,3]; row[i]=n;
      assert.throws(()=>reference(...row),/Range/);
    }
  for (const pair of [[1,1],[2,0],[3,0],[0,max+1],[false,0],[0,null]])
    assert.throws(()=>decode(...pair),/Protocol/);
});

test('offset grant binds exact source, schedule, inputs, objects, calls and ELF',()=>{
  const {bindings:[b],images:[image]}=JSON.parse(wire);
  assert.equal(JSON.stringify(b.contract),ticket);
  assert.equal(image.sourceCount,args.length);
  assert.deepEqual(b.registers,['rdi','esi','rax']);
  for (let i=0;i<wire.length;i++) {
    const bad=wire.slice(0,i)+String.fromCharCode(wire.charCodeAt(i)^1)+wire.slice(i+1);
    assert.throws(()=>begin(undefined,bad),/Manifest/);
  }
  assert.throws(()=>begin(undefined,read('linux-manifest.json')),/Manifest/);
  for (const token of [host().grant('offset'),issuer.grant('literal'),issuer.grant('composed')])
    assert.throws(()=>begin(token),/Denied/);
  for (const edit of [x=>x.sources.reverse(),x=>x.limits.reverse()]) {
    const token=issuer.grant('offset'),bad=JSON.parse(payload); edit(bad);
    assert.throws(()=>begin(token,wire,JSON.stringify(bad)),/Provenance/);
    assert.throws(()=>begin(token),/Denied/);
  }
  const inputs=JSON.stringify([[hash(read('offset.c')),hash(read('offset.s'))]]);
  const objects=JSON.stringify([image.caller,b.object,args.map(()=>symbol)]);
  const stages=['inputs','objects','consume'],values=[inputs,objects,image.elf];
  for (const i of [0,1,2]) {
    const s=begin();
    for (let j=0;j<i;j++) s[stages[j]](values[j]);
    assert.throws(()=>s[stages[i]](values[i]+'!'),/Inputs|Objects|Image/);
    assert.throws(()=>s[stages[i]](values[i]),/Lifetime/);
  }
  const s=begin();
  s.inputs(inputs);
  s.objects(objects);
  s.consume(image.elf);
  assert.throws(()=>s.consume(image.elf),/Lifetime/);
});
