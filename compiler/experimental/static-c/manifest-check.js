'use strict';
// No compiler subprocess, linker or executable. Reconstruct the expected
// provenance and order independently from the reviewed fixture corpus.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {host}=require('./manifest');
const {target,permit,boolPermit}=require('./contract');
const {hash,corpus,programs,cuts,budgets}=require('./corpus');
const {run,parse}=require('../../../runelle/pure');
const read=file=>fs.readFileSync(path.join(__dirname,file),'utf8').replaceAll('\r\n','\n');
const wire=read('linux-manifest.json'),m=JSON.parse(wire);
const inputs=['leaf.c','reference.s','negate.c','negate.s'].map(f=>hash(read(f)));
const sources=corpus.map(c=>c.s);
const payload=JSON.stringify({sources,limits:budgets});
const h=host();
const fresh=()=>h.begin(h.grant('literal'),wire,target,'literal',payload);
const inputWire=JSON.stringify([inputs.slice(0,2),inputs.slice(2)]);
const objectWire=JSON.stringify([m.images[0].caller,...m.bindings.map(b=>b.object),corpus.map(c=>c.symbol)]);
const elf=m.images[0].elf;

test('exact contract, source identity and postorder for both schedules',()=>{
  assert.deepEqual(m.bindings.map(b=>JSON.stringify(b.contract)),[permit,boolPermit]);
  assert.deepEqual(m.bindings.map(b=>b.registers),[['edi','esi','rax'],['dil','al']]);
  assert.deepEqual(m.bindings.flatMap(b=>[b.source,b.reference]),inputs);
  assert.equal(m.stackAlignment,16);
  assert.deepEqual(m.effects,[]);
  for (const [i,list,limits] of [[0,sources,budgets],[1,programs,cuts]]) {
    const image=m.images[i],names=[];
    assert.equal(image.sourceCount,list.length);
    function walk(n) {
      for (const a of n.args||[]) walk(a);
      if (n.kind==='div' || n.kind==='not') names.push('runelle_demo_'+n.kind);
    }
    list.forEach(s=>walk(parse(s).root));
    assert.equal(names.map(n=>n==='runelle_demo_div'?'D':'N').join(''),image.order);
    const session=h.begin(h.grant(image.id),wire,target,image.id,JSON.stringify({sources:list,limits}));
    session.inputs(inputWire);
    session.objects(JSON.stringify([image.caller,...m.bindings.map(b=>b.object),names]));
    session.consume(image.elf);
    assert.throws(()=>session.consume(image.elf),/Lifetime/);
  }
});

test('manifest rejects a bit flip at every byte offset, duplicate keys and coercion',()=>{
  function reject(w) {
    assert.throws(()=>h.begin(h.grant('literal'),w,target,'literal',payload),/Manifest/);
  }
  for (let i=0;i<wire.length;i++)
    reject(wire.slice(0,i)+String.fromCharCode(wire.charCodeAt(i)^1)+wire.slice(i+1));
  for (const v of [wire.replace('{','{"version":1,'),wire+' ',wire.slice(1),' '.repeat(4097),
    null,{toString(){throw Error('coercion');}}]) reject(v);
  for (const edit of [x=>x.version++,x=>x.target='other',x=>x.stackAlignment=8,
    x=>x.bindings.reverse(),x=>x.bindings[0].contract.params.reverse(),
    x=>x.bindings[1].contract.returns='UInt8',x=>x.bindings[1].registers[0]='cl',
    x=>x.bindings[0].contract.params[1].type='Ptr',x=>x.effects.push('io'),
    x=>x.bindings[0].contract.name='other',x=>x.library='other',x=>x.lifetime='forever']) {
    const bad=JSON.parse(wire); edit(bad); reject(JSON.stringify(bad,null,2)+'\n');
  }
});

test('grants are unforgeable by data, nontransferable and single use even on denial',()=>{
  for (const v of [wire,permit,{},null,undefined,host().grant('literal')])
    assert.throws(()=>h.begin(v,wire,target,'literal',payload),/Denied/);
  assert.throws(()=>h.grant('__proto__'),/Denied/);
  assert.throws(()=>h.begin(h.grant('composed'),wire,target,'literal',payload),/Denied/);
  assert.throws(()=>h.begin(h.grant('literal'),wire,'win32-x64','literal',payload),/Target/);
  for (const value of [payload,payload+' ',JSON.stringify({sources:[...sources].reverse(),limits:budgets}),
    JSON.stringify({sources,limits:[...budgets].reverse()})]) {
    const token=h.grant('literal');
    const start=()=>h.begin(token,wire,target,'literal',value);
    if (value===payload) start();
    else assert.throws(start,/Provenance/);
    assert.throws(start,/Denied/);
  }
});

test('mismatched or out-of-order build receipts close the session',()=>{
  const wrong=JSON.parse(objectWire);
  wrong[3].reverse();
  wrong[3][0]='other';
  for (const [steps,error] of [
    [[['consume',elf]],/Lifetime/],
    [[['inputs',inputWire],['inputs',inputWire]],/Lifetime/],
    [[['inputs',JSON.stringify([...inputs].reverse())]],/Inputs/],
    [[['inputs',inputWire],['objects',JSON.stringify(wrong)]],/Objects/],
    [[['inputs',inputWire],['objects',objectWire.replace(m.images[0].caller,m.images[1].caller)]],/Objects/],
    [[['inputs',inputWire],['objects',objectWire],['consume',m.images[1].elf]],/Image/]
  ]) {
    const s=fresh();
    assert.throws(()=>{for (const [phase,data] of steps) s[phase](data);},error);
    assert.throws(()=>s.consume(elf),/Lifetime/);
  }
});

test('pure imports have real call and parameter visits and cannot substitute by signature',()=>{
  const entry=read('imports.runelle'),lib=read('helpers.runelle');
  const evalModule=(text,source=entry)=>run(source,undefined,[text]);
  assert.equal(evalModule(lib),14);
  const swapped=lib.replace('div(x,y)','div(y,x)');
  assert.equal(evalModule(swapped),0);
  for (const n of [10,11]) {
    const padded=entry.replace('return ','fn pad(x:Bool,i:Int)->Bool{return x} return if repeat('+
      (9996-n)+',true,pad){')+'}else{0}';
    if (n===10) assert.throws(()=>evalModule(lib,padded),e=>e.detail?.code==='Limit');
    else assert.equal(evalModule(lib,padded),14);
  }
  for (const library of [lib,swapped]) {
    const request=JSON.stringify({sources:[entry,library],limits:budgets});
    assert.throws(()=>h.begin(h.grant('literal'),wire,target,'literal',request),/Provenance/);
  }
});
