'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const fs=require('node:fs');
const path=require('node:path');
const {hash}=require('./corpus');
const {corpus}=require('./offset');
const host=require('./darwin-grant');
const caller=require('./darwin-caller');
const {model,relocate}=require('./darwin-model');
const read=file=>fs.readFileSync(path.join(__dirname,file),'utf8').replaceAll('\r\n','\n');
const wire=read('darwin-manifest.json'),manifest=JSON.parse(wire);
const data=corpus(read('offset.runelle'));
const issuer=host();

test('Darwin grants bind manifest, architecture, schedule and one attempt',()=>{
  const grant=()=>issuer.grant('x64','positive');
  const start=(token=grant(),doc=wire,payload=data.payload)=>
    issuer.begin(token,'x64','positive',doc,payload);
  assert.throws(()=>issuer.grant('win32','positive'),/Target/);
  for(const token of [null,{},host().grant('x64','positive'),issuer.grant('arm64','positive'),
    issuer.grant('x64','negative')]) assert.throws(()=>start(token),/Denied/);
  for(let i=0;i<wire.length;i++) {
    const bad=wire.slice(0,i)+String.fromCharCode(wire.charCodeAt(i)^1)+wire.slice(i+1);
    assert.throws(()=>start(undefined,bad),/Manifest/);
  }
  const token=grant(),bad=JSON.parse(data.payload);
  bad.limits.reverse();
  assert.throws(()=>start(token,wire,JSON.stringify(bad)),/Source/);
  assert.throws(()=>start(token),/Denied/);
  assert.throws(()=>start().consume(''),/Lifetime/);
});

for(const [arch,t] of Object.entries(manifest.targets)) test(arch+' checked schedule and relocation model',()=>{
  assert.equal(data.expected.length,112);
  assert.equal(data.expected.filter(r=>r.calls).length,42);
  assert.equal(data.expected.filter(r=>r.result.fault==='Overflow').length,18);
  assert.deepEqual(data.expected[85],{result:{fault:'Overflow'},spent:5,calls:1});
  assert.deepEqual(data.args[10],[-1,-2147483648,-1]);
  const plans=[];
  for(const image of t.images) {
    const {id}=image;
    assert.equal(image.expectedExit,id==='positive'?0:86);
    const fresh=()=>issuer.begin(issuer.grant(arch,id),arch,id,wire,data.payload);
    const asm=caller(arch,data,id==='negative');
    const receipts=[JSON.stringify([hash(read('offset.c')),hash(read('darwin-'+arch+'.s')),hash(asm)]),
      JSON.stringify([t.leaf,image.caller]),image.image];
    const phases=['inputs','objects','consume'];
    for(let i=0;i<=3;i++) {
      const s=fresh();
      for(let j=0;j<i;j++) s[phases[j]](receipts[j]);
      if(i<3) assert.throws(()=>s[phases[i]](receipts[i]+'!'),/Measurement/);
      assert.throws(()=>s.consume(image.image),/Lifetime/);
    }
    const plan=model(arch,data,id==='negative');
    plans.push(plan);
    assert.equal(plan.sites.length,112);
    const leaf=Math.ceil(plan.code.length/16)*16;
    const text=relocate(arch,plan,leaf);
    for(const pos of plan.sites) {
      if(arch==='x64') assert.equal(pos+4+text.readInt32LE(pos),leaf);
      else assert.equal(pos+4*(text.readUInt32LE(pos)&0x3ffffff),leaf);
    }
  }
  const [positive,negative]=plans;
  const changes=[...positive.code.keys()].filter(i=>positive.code[i]!==negative.code[i]);
  // Only the expected status immediate changes in the 86th record.
  assert.deepEqual(changes,[positive.sites[85]+(arch==='x64'?25:24)]);
});
