'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {createHash}=require('node:crypto');
const {encodeFrame}=require('../bytes-frame-v1');
const {malformed}=require('../bytes-native-checks');
const {replay}=require('../bytes-explicit-v3');
const {model}=require('../bytes-ir-v1');
const {run}=require('../../../runelle/pure');

function original(cwd) {
  const buf=Buffer.alloc(2772);
  assert.equal(fs.readSync(0,buf,0,buf.length,null),2771,'Redirect the pinned Mana source file');
  const source=buf.subarray(0,2771);
  assert.equal(createHash('sha256').update(source).digest('hex'),
    'd4b4fc64cdfd092f14cacea048467c0eca08109187d72941f0df60fd6440769c');
  const text=source.toString();
  const start=text.indexOf('    if (!bytes || bytes.length < 24');
  const end=text.indexOf('    used += bytes.length;',start);
  assert(start>0 && end>start);
  const modified=text.slice(0,start)+'    if (!bytes || !accept(bytes)) return [];\n'+text.slice(end);
  const path=join(cwd,'oracle.cjs');
  fs.writeFileSync(path,source);
  const adapter=join(cwd,'adapter.cjs');
  fs.writeFileSync(adapter,'module.exports = accept => {\n'+modified.slice(0,modified.indexOf('module.exports'))+
    '\nreturn normalizeAnalysisOutputs; };');
  return [require(path).normalizeAnalysisOutputs,require(adapter)];
}

function png(w=1,h=1,n=24) {
  const b=Buffer.alloc(n);
  b.set(Buffer.from('89504e470d0a1a0a0000000d49484452','hex'));
  b.writeUInt32BE(w,16);
  b.writeUInt32BE(h,20);
  return b;
}
const data=b=>({data:b.toString('base64')});
const charts=(...bs)=>({charts:bs.map(data)});
const frame=b=>encodeFrame(b.subarray(0,24));
const url='data:image/png;base64,';

function qualify(cwd) {
  const [mana,adapt]=original(cwd);
  const {api,source,wire,plan}=require('./native')(cwd);
  const variants=[api.run,api.c,api.rust];
  const methods=[mana,...variants.map(fn=>adapt(b=>fn(frame(b))))];
  let cases=0,accepted=0,records=0,peak=0;
  function compare(input) {
    const expected=mana(input);
    for (const fn of methods.slice(1)) assert.deepEqual(fn(input),expected);
    cases++;
    return expected;
  }
  function check(b) {
    const expected=compare(charts(b)).charts.length;
    const prefix=b.subarray(0,24);
    const f=frame(b);
    const r=replay(wire,plan,prefix);
    assert.deepEqual(model(wire,prefix),r);
    assert.equal(run(source,prefix),Boolean(expected));
    assert.equal(r.value,Boolean(expected));
    assert.equal(api.record(f),expected+2*r.fuel+32768*r.byteReads);
    for (const fn of variants) assert.equal(fn(f),expected);
    peak=Math.max(peak,r.fuel);
    records++;
    accepted+=expected;
  }
  for (const n of [...Array(25).keys(),25,256,257,256000])
    check(png(1,1,Math.max(n,24)).subarray(0,n));
  for (const i of Array(24).keys()) for (const mask of [1,128,255]) {
    const b=png();
    b[i]^=mask;
    check(b);
  }
  for (let mask=0;mask<16;mask++) {
    const b=png();
    for (let i=0;i<4;i++) if ((mask>>i)&1) b[12+i]|=128;
    check(b);
  }
  const dims=[0,1,255,256,976,977,1000,1999,2000,2001,4000,4095,4096,4097,
    65535,65536,0x7fffffff,0x80000000,0xffffffff];
  for (const w of dims) for (const h of dims) check(png(w,h));
  for (const w of [1,977,1000,1024,2000,4096])
    for (const d of [-1,0,1]) check(png(w,Math.floor(4000000/w)+d));
  const good=data(png()),big=data(png(1,1,256000)),bad=data(png(0,1,256000));
  const file={name:'example.txt',data:'YQ=='};
  const full=compare({charts:[big,big,big,big],files:[file]});
  assert.equal(full.charts.length,4);
  assert.equal(full.files.length,0);
  assert.equal(compare({charts:[bad,big,big,big,good],files:[file]}).files.length,1);
  compare(charts(png(1,1,256001)));
  compare({charts:[null,{}, {data:'YQ'}, {data:'AB=='}]});
  compare({charts:[{dataUrl:url+good.data},{data:'!',dataUrl:url+good.data},good],
    tables:[{columns:['x'],rows:[['a']]}]});
  compare(null);
  const invalid=[...malformed(),encodeFrame(),encodeFrame(Buffer.alloc(25)),
    new Uint8Array(new SharedArrayBuffer(264))];
  for (const b of invalid) for (const fn of [...variants,api.record])
    assert.throws(()=>fn(b),/Invalid witness/);
  const b=png(),snapshot=frame(b);
  b.fill(0);
  assert.equal(api.run(snapshot),1);
  console.error(JSON.stringify({cases,records,accepted,peak,invalid:invalid.length}));
  return methods;
}

// Matched complete normalizeAnalysisOutputs calls. No raw-kernel comparison.
function trial(methods) {
  console.log('kind,round,order,reps,mana_ns,runelle_ns,c_ns,rust_ns');
  const inputs={
    small:[charts(png()),charts(png(2000,2000)),charts(png(4096,977)),charts(png(0,1))],
    mixed:[charts(png(),png(1,2),png(0,2),png(4097,1)),charts(png(1,1,4096))],
    large:[charts(png(2000,2001,256000)),charts(png(4000,1000,256000))]
  };
  for (const [kind,list] of Object.entries(inputs)) {
    const reps={small:12000,mixed:3000,large:20}[kind];
    const count=list.reduce((s,x)=>s+methods[0](x).charts.length,0)*reps/list.length;
    function measure(fn) {
      let sum=0;
      const start=process.hrtime.bigint();
      for (let j=0;j<reps;j++) sum+=fn(list[j%list.length]).charts.length;
      const elapsed=Number(process.hrtime.bigint()-start)/reps;
      assert.equal(sum,count);
      return elapsed;
    }
    methods.forEach(measure);
    for (const [i,order] of ['2031','1302','3210','0123','0312','2130'].entries()) {
      const result=[];
      for (const j of order) result[j]=measure(methods[j]);
      console.log([kind,i+1,order,reps,...result].join(','));
    }
  }
}
assert(process.argv.length===2 || (process.argv.length===3 && process.argv[2]==='--trial'));
const cwd=fs.mkdtempSync('/tmp/runelle-chart-');
try {
  const methods=qualify(cwd);
  if (process.argv[2]) trial(methods);
} finally {
  fs.rmSync(cwd,{recursive:true,force:true});
}
