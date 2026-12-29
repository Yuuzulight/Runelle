'use strict';
const resultFrame=require('./result');
// Only the external reference harness has filesystem access.
const fs=require('node:fs');
const assert=require('node:assert/strict');
const {join}=require('node:path');
const {createHash}=require('node:crypto');
const {pack,open}=require('./model');
const ir=require('./ir');
const wire=ir.lower(24);
const bytes=Buffer.alloc(2772);
assert.equal(fs.readSync(0,bytes,0,bytes.length,null),2771);
const source=bytes.subarray(0,2771);
assert.equal(createHash('sha256').update(source).digest('hex'),
  'd4b4fc64cdfd092f14cacea048467c0eca08109187d72941f0df60fd6440769c');
const temp=fs.mkdtempSync('/tmp/runelle-batch-');
const path=join(temp,'oracle.cjs');
let normalize;
try {
  fs.writeFileSync(path,source);
  normalize=require(path).normalizeAnalysisOutputs;
} finally {
  fs.rmSync(temp,{recursive:true,force:true});
}
const {isProxy}=require('node:util').types;
const cwd=fs.mkdtempSync('/tmp/runelle-charts-');
let api;
try { api=require('./charts-native')(cwd); }
finally { fs.rmSync(cwd,{recursive:true,force:true}); }

const url='data:image/png;base64,';
function support(ok) { if (!ok) throw new TypeError('UnsupportedCharts'); }
function record(x,keys) {
  support(x && typeof x==='object' && !isProxy(x) && Object.getPrototypeOf(x)===Object.prototype);
  for (const k of Reflect.ownKeys(x))
    support(keys.includes(k) && Object.hasOwn(Object.getOwnPropertyDescriptor(x,k),'value'));
}
function select(input) {
  record(input,['charts']);
  support(Object.hasOwn(input,'charts'));
  const a=input.charts;
  support(!isProxy(a) && Array.isArray(a) && Object.getPrototypeOf(a)===Array.prototype &&
    a.length<=4 && Reflect.ownKeys(a).length===a.length+1);
  const slots=[];
  let units=0;
  for (let i=0;i<a.length;i++) {
    const d=Object.getOwnPropertyDescriptor(a,i);
    support(d && Object.hasOwn(d,'value'));
    const x=d.value;
    if (x===null) { slots.push(null); continue; }
    record(x,['data','dataUrl']);
    const data=Object.hasOwn(x,'data')?x.data:null;
    const alt=Object.hasOwn(x,'dataUrl')?x.dataUrl:null;
    support(data===null || Number.isFinite(data) || typeof data==='boolean' ||
      (typeof data==='string' && data.length<=128));
    support(alt===null || (typeof alt==='string' && alt.length<=url.length+128));
    const chosen=data??(alt?.startsWith(url)?alt.slice(url.length):null);
    const text=typeof chosen==='string'?chosen:null;
    units+=text?.length??0;
    support(units<=256);
    slots.push(text);
  }
  return slots;
}
function transport(slots,budget) {
  support(Number.isInteger(budget) && budget>=0 && budget<=256);
  const bytes=new Uint8Array(530);
  bytes.set(pack(...slots));
  bytes[528]=budget;
  bytes[529]=budget>>>8;
  return bytes;
}
function scan(fn,slots,budget,verify) {
  const frame=transport(slots,budget);
  const raw=fn(frame);
  const r=resultFrame.decode(raw,24,budget);
  if (verify) {
    const reference=resultFrame.prepare(wire,frame.subarray(0,528),budget);
    assert.deepEqual(new Uint8Array(raw),reference.write());
    assert.deepEqual(r,reference.read(raw));
  }
  if (r.kind==='Complete') support(r.results.length===slots.length);
  else support(r.slot<slots.length && r.offset<slots[r.slot]?.length);
  return r;
}
function sequential(slots,budget,verify) {
  const results=[];
  let spent=0;
  for (const [slot,text] of slots.entries()) {
    const r=scan(api.single,[text],budget-spent,verify);
    spent+=r.spent;
    if (r.kind==='ScanLimit') return {kind:r.kind,slot,spent,offset:r.offset};
    results.push(r.results[0]);
  }
  return {kind:'Complete',spent,results};
}
function witness(input,single,budget=256,verify=false) {
  const slots=select(input);
  const r=single?sequential(slots,budget,verify):scan(api.batch,slots,budget,verify);
  if (verify) assert.deepEqual(r,open(pack(...slots)).scan(24,budget));
  if (r.kind==='ScanLimit') return r;
  const charts=[];
  let used=0;
  for (const [i,item] of r.results.entries()) {
    if (item.kind!=='Valid' || item.length>256000 || used+item.length>1024000) continue;
    const frame=new Uint8Array(264);
    frame[0]=1;
    frame[4]=item.prefix.length;
    frame.set(item.prefix,8);
    if (!api.chart(frame)) continue;
    used+=item.length;
    charts.push({name:'Analysis chart',dataUrl:url+slots[i]});
  }
  const output={charts,files:[],tables:[]};
  return verify?{output,used,spent:r.spent}:output;
}

function png(size=24,w=1,h=1) {
  const b=Buffer.alloc(size,127);
  b.set(Buffer.from('89504e470d0a1a0a0000000d49484452','hex'));
  b.writeUInt32BE(w,16);
  b.writeUInt32BE(h,20);
  return b.toString('base64');
}
const good=png(),alt={dataUrl:url+good};
const cases={
  one:{charts:[{data:good}]},
  mixed:{charts:[{data:'AB=='},alt,{data:png(24,4097)}, {data:png(25)}]},
  full:{charts:[48,47,46,48].map(n=>({data:png(n)}))},
  maximum:{charts:[{data:png(96)},{dataUrl:url+png(96)}]}
};
let comparisons=0,limits=0,accepted=0;
function compare(input,budget=256) {
  const slots=select(input);
  const ref=open(pack(...slots)).scan(24,budget);
  let expected=ref;
  if (ref.kind==='Complete') {
    const output=normalize(input);
    const used=output.charts.reduce((n,c)=>n+Buffer.from(c.dataUrl.slice(url.length),'base64').length,0);
    expected={output,used,spent:ref.spent};
    accepted+=output.charts.length;
  } else limits++;
  for (const single of [false,true])
    assert.deepEqual(witness(input,single,budget,true),expected);
  comparisons++;
}
require('./corpus')((...texts)=>compare({charts:texts.map((data,i)=>
  i%2 && data!==null?{data:null,dataUrl:url+data}:{data})}));
assert.equal(comparisons,1471);
const controls=[
  {charts:[{...alt,data:false},{...alt,data:0},{...alt,data:''},{...alt,data:null}]},
  {charts:[null,{}, {dataUrl:url.toUpperCase()+good},{...alt,data:'bad!'}]},
  {charts:[{data:good},{data:png(24,2000,2000)},{data:png(24,2000,2001)},alt]},
  {charts:[{data:'A'},null,{data:'AA\ud800A'},alt]},
  ...Object.values(cases)
];
for (const input of controls) for (let b=0;b<=256;b++) compare(input,b);
const over='A'.repeat(128);
const refused=[{},null,{charts:[],files:[]},{charts:[],tables:[]},{charts:Array(5).fill(null)},
  {charts:Array(1)},{charts:[{data:over+'A'}]},{charts:[{dataUrl:url+over+'A'}]},
  {charts:[{data:over},{data:over},{data:'A'}]},{charts:[{data:{}}]},
  {charts:[{get data(){throw Error('getter invoked');}}]},new Proxy(cases.one,{})];
for (const x of refused) for (const single of [false,true])
  assert.throws(()=>witness(x,single),/UnsupportedCharts/);
const f=transport([good],256);
for (const fn of [api.single,api.batch]) {
  const shared=new Uint8Array(new SharedArrayBuffer(530));
  shared.set(f);
  for (const bad of [shared,f.slice(1),... [0,4,8,527,529].map(i=>{
    const x=f.slice(); x[i]^=255; return x;
  })]) assert.throws(()=>fn(bad),/Invalid witness/);
  const saved=fn(f);
  saved.fill(0);
  assert.deepEqual(new Uint8Array(fn(f)),resultFrame.prepare(wire,pack(good),256).write());
}
assert.throws(()=>api.single(transport([good,good],256)),/Invalid witness/);
console.error({comparisons,limits,accepted,refused:refused.length});
assert.deepEqual(select(controls[0]),[null,null,'',good]);
assert.deepEqual(select(controls[1]),[null,null,null,'bad!']);
if (['--quick','--confirm'].includes(process.argv[2])) {
  const confirm=process.argv[2]==='--confirm';
  const funcs=[normalize,x=>witness(x,true),x=>witness(x,false)];
  let seed=confirm?157:156;
  function measure(fn,input,n) {
    let sum=0;
    const start=process.hrtime.bigint();
    for (let j=0;j<n;j++) {
      const out=fn(input);
      for (const chart of out.charts) sum+=chart.dataUrl.length;
    }
    const ns=Number(process.hrtime.bigint()-start);
    assert.equal(sum,n*normalize(input).charts.reduce((v,c)=>v+c.dataUrl.length,0));
    return (ns/n).toFixed(2);
  }
  console.log('case,round,order,mana_ns,sequential_ns,batch_ns');
  for (const [name,input] of Object.entries(cases)) {
    if (confirm && name==='one') continue;
    for (const fn of funcs) {
      assert.deepEqual(fn(input),normalize(input));
      measure(fn,input,2000);
    }
    const orders=['012','021','102','120','201','210'];
    if (confirm) orders.push(...orders);
    for (let i=orders.length-1;i>0;i--) {
      seed=(Math.imul(1664525,seed)+1013904223)>>>0;
      const j=Math.floor(seed/2**32*(i+1));
      [orders[i],orders[j]]=[orders[j],orders[i]];
    }
    orders.forEach((order,i)=>{
      const row=[];
      for (const id of order) row[id]=measure(funcs[id],input,4096);
      console.log([name,i+1,order,...row].join(','));
    });
  }
}
