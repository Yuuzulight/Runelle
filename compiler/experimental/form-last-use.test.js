'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const m=require('./form-ir').moduleText;
const life=require('./form-lifetime');
const {plan,verify}=require('./form-last-use');
const {encode}=require('./form-input');
const {scan,aliases,escape,wrong,seed}=require('./form-last-use-cases');
const {cases}=require('./form-forward-cases');
const {full,scans}=require('./form-text-cases');

test('both arms, all aliases, last projection and post-return commit are source-bound',()=>{
  const w=m.lower(aliases),text=plan(aliases,w),edge=JSON.parse(text)[2].find(Boolean);
  assert.deepEqual(edge[2],[0,2]);
  assert.deepEqual(edge[3].map(([,path,k,field])=>[path.join('.'),k,field]),[
    ['0',0,'pass'],['1.0.0.0',0,0],['2',0,'pass'],['0.0.0',0,0],
    ['0.1.0.0.0',2,0],['0.1.1.0.0',2,1],['0.1.2.0.0',0,1],['1.0',2,1]
  ]);
  for (const change of [e=>e[0]++,e=>e[1]='Rates',e=>e[2].pop(),e=>e[2].reverse(),
    e=>e[3].splice(6,1),e=>e[3].pop(),e=>e[3].reverse(),e=>e[3][4][2]=0,
    e=>e[3][0][3]='store',e=>e[4][0]='enter',e=>e[4][1]--,e=>e[4][3]=16,
    e=>e[4][4]=96,e=>e[4][5]='alias',e=>e[4][6]=80]) {
    const p=JSON.parse(text);
    change(p[2].find(Boolean));
    assert.throws(()=>verify(aliases,w,JSON.stringify(p)),/Invalid last-use/);
  }
  for (const s of [full,escape,wrong,cases.computed,cases.replace,cases.shared,cases.ordinary]) {
    const wire=m.lower(s);
    assert(!JSON.parse(plan(s,wire))[2].some(Boolean));
    assert.throws(()=>verify(s,wire,text));
  }
});

test('old seed survives and the complete tail is retained on both branches',()=>{
  const wire=m.lower(scan),ownership=life.plan(scan,wire);
  const cert=JSON.parse(plan(scan,wire))[2].find(Boolean);
  const [,,,offset,width,,size]=cert[4];
  for (const b of scans) {
    const {result,trace}=life.prepare(scan,wire,ownership,encode(b))();
    const image=Buffer.alloc(size);
    image.writeInt32LE(1,16); image.writeInt32LE(127,20);
    const source=Buffer.from(image);
    let pos=0;
    for (const [event,index] of trace) if (event==='read') {
      assert.equal(index,pos++);
      const detached=Buffer.alloc(width);
      detached.writeInt32LE(image.readInt32LE(0)+Number(b[index]>image.readInt32LE(20)));
      detached.copy(image,offset);
      assert.deepEqual(image.subarray(16),source.subarray(16));
    }
    assert.equal(pos,b.length);
    assert.equal(result.value,'hits='+image.readInt32LE(0));
    assert.equal(source.readInt32LE(0),0);
  }
  const w=m.lower(seed);
  assert.equal(m.prepare(seed,w,encode(Buffer.of(128,127,255)))().value,'hits=709');
});

test('tight fuel and earlier failures suppress publication',()=>{
  const b=Buffer.from([3,200,8,10]),frame=encode(b);
  let comparisons=0;
  for (const src of [aliases,seed,scan,cases.broken,cases.overflow,cases.bounds]) {
    const w=m.lower(src),ref=m.prepare(src,w,frame),run=life.prepare(src,w,life.plan(src,w),frame);
    assert(JSON.parse(plan(src,w))[2].some(Boolean));
    const {trace,result}=run();
    for (let fuel=0;fuel<=result.spent+1;fuel++) {
      const actual=run(fuel);
      assert.deepEqual(actual.result,ref(fuel));
      assert.deepEqual(actual.trace,trace.filter(e=>e.at(-1)<=fuel));
      comparisons++;
    }
  }
  console.log({lastUseCuts:comparisons});
});
