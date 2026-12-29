'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {run}=require('../../runelle/pure');
const m=require('./form-ir').moduleText;
const {encode}=require('./form-input');
const {Stack,prepare,plan,verify}=require('./form-lifetime');
const {full,format,scans,controls}=require('./form-text-cases');
function alias(count) {
  const [s,u]=JSON.parse(full);
  return JSON.stringify([s.slice(0,s.indexOf('fn format'))+`
fn print(a:Int,b:Int,c:Int)->String{return "\${a}/\${b}/\${c}"}
fn pair(a:Batch,b:Batch)->String{return print(a.pos,b.items.size(),a.items.at(0).code)}
fn keep(b:Batch)->String{return pair(b,if lt(length(input()),1){b}else{repeat(${count},b,readNext)})}
return keep(Batch(0,Samples().push(Sample(42))))`,u]);
}

// Independent event schedule from the unchanged source and stats-bench
// control. Events are recorded at handoff, before the next body visit.
function schedule(bytes) {
  let spent=22,storage=4096,lanes=0;
  const events=[['call',13,3],['call',10,10],['call',9,16]];
  for (let start=0;start<=bytes.length;start+=16) {
    const part=bytes.subarray(start,start+16),block=part.length===16;
    if (block) events.push(['repeat',8,start/16,spent]);
    events.push(['call',7,spent+(block?6:4)]);
    spent+=block?16:14;
    for (let i=0;i<part.length;i++) {
      events.push(['repeat',2,i,spent]);
      spent+=13;
      events.push(['read',start+i,spent]);
      storage-=i+1;
    }
    let k=0;
    for (const [i,x] of part.entries()) {
      events.push(['filter',3,i,spent],['call',1,spent+3],['call',0,spent+7],['if',x<48,spent+11]);
      spent+=x<48?12:14;
      if (x>=48 && x<=57) k++;
    }
    lanes+=part.length+2*k;
    storage-=2*k;
    for (let j=0;j<k;j++,spent+=4) events.push(['map',4,j,spent]);
    events.push(['call',6,spent]);
    spent+=10;
    for (let j=0;j<k;j++,spent+=3) events.push(['fold',5,j,spent]);
  }
  events.push(['call',12,spent],['call',11,spent+6]);
  return {events,storage,lanes};
}

test('full source, callback order, packed lane reads and first Limit',()=>{
  const w=m.lower(full),text=plan(full,w);
  let matches=0;
  for (const b of scans) {
    const frame=encode(b),execute=prepare(full,w,text,frame),ref=m.prepare(full,w,frame);
    frame.fill(255);
    const {events,storage,lanes}=schedule(b);
    const actual=execute(),[s,u]=JSON.parse(full);
    assert.equal(actual.result.value,run(s,b,u));
    assert.deepEqual(actual.trace,events);
    assert.equal(actual.storage,storage);
    assert.equal(actual.lanes,lanes);
    assert.equal(actual.aggregateBorrows,b.length+Math.floor(b.length/16)+1);
    if (b.length===256 && b[0]===57) console.log({long:actual.result,high:actual.high,lanes,storage});
    const end=actual.result.spent;
    const cuts=new Set([0,1,21,22,23,36,37,38,39,50,51,52,end-1,end,10000]);
    for (const kind of ['repeat','read','filter','if','map','fold']) {
      const at=events.findLast(e=>e[0]===kind)?.at(-1);
      if (at) for (const i of [-1,0,1]) cuts.add(at+i);
    }
    for (const fuel of cuts) {
      const {result,trace}=execute(fuel);
      assert.deepEqual(result,ref(fuel));
      assert.deepEqual(trace,events.filter(e=>e.at(-1)<=fuel));
      matches++;
    }
  }
  console.log({scheduleMatches:matches});
});

test('old and new states coexist, seed forwarding, faults and atomic text cost',()=>{
  let comparisons=0;
  const cases=controls.map(([s])=>[s,0]);
  for (const count of [0,1,2,3,15,16,10001,-1]) cases.push([alias(count),17]);
  cases.push([alias(16),15],[alias(10001),0],[alias(1).replace('b.items.size()','b.pos'),1],
    [alias(2).replace('repeat(2,b','repeat(-1,Batch(div(1,0),Samples())'),1],
    [alias(3).replace('Batch(add(b.pos,1),b.items.push(Sample(byte(input(),b.pos))))','b'),3],
    [format('${a}','if true {byte(input(),0)}else{div(1,0)},0,0'),1]);
  for (const [src,n] of cases) {
    const b=Buffer.alloc(n,55),frame=encode(b),w=m.lower(src);
    const execute=prepare(src,w,plan(src,w),frame),ref=m.prepare(src,w,frame);
    const [s,u]=JSON.parse(src),at=s.lastIndexOf('return');
    for (let fuel=0;fuel<=ref().spent+1;fuel++) {
      const padded=s.slice(0,at)+'fn pad(v:Bool,i:Int)->Bool{return v} return if repeat('+
        (9996-fuel)+',true,pad){'+s.slice(at+6)+'}else{""}';
      let oracle;
      try { oracle={value:run(padded,b,u)}; } catch (e) { oracle={fault:e.detail.code}; }
      const {result}=execute(fuel);
      assert.deepEqual(result,ref(fuel));
      assert.deepEqual(result,{...oracle,spent:result.spent});
      comparisons++;
    }
  }
  console.log({lifetimeComparisons:comparisons});
});

test('independent source audit rejects substituted or overlapping lifetime schedules',()=>{
  const w=m.lower(full),text=plan(full,w),frame=encode(Buffer.alloc(0));
  const edits=[
    (p,r)=>p[0][1]='xmm0',p=>p[0][2]='mutable',p=>p[0][3]='escape',p=>p[1]='',
    (p,r)=>r[2][0].reverse(),(p,r)=>r[2][1]-=16,(p,r)=>r.at(-1)[2]-=16,
    (p,r)=>r[2][3].pop(),(p,r)=>r[2][3].reverse(),(p,r)=>r[2][3][0][2]=[16,96],
    (p,r)=>r[2][3][0][2][1]=80,(p,r)=>r[2][3][0][2][0]++,
    (p,r,n)=>n('repeat')[5]=n('repeat')[2],(p,r,n)=>n('repeat')[4]=n('repeat')[5],
    (p,r,n)=>n('filter')[3]=4,(p,r,n)=>n('fold')[3]=8,(p,r,n)=>n('map')[5]=null,
    (p,r,n)=>n('if')[2]=['borrow',0],(p,r,n)=>n('param')[2][1]++,
    (p,r,n)=>n('input')[2]=[32,16],(p,r,n)=>n('construct')[1]='Stats'
  ];
  for (const edit of edits) {
    const p=JSON.parse(text),r=p[2];
    edit(p,r,k=>r.flatMap(row=>row[3]).find(n=>n[0]===k));
    assert.throws(()=>verify(full,w,JSON.stringify(p)),/Invalid lifetime/);
  }
  assert.throws(()=>prepare(full,w,text+' ',frame));
  assert.throws(()=>prepare(full,w,text,frame.fill(1)));
  const execute=prepare(full,w,text,encode(Buffer.alloc(0)));
  for (const v of [1.2,-1,10001,NaN]) assert.throws(()=>execute(v));
});

test('generation, frame isolation, lane bounds and stale handles',()=>{
  const s=new Stack();
  s.enter(128,1);
  const data=Object.freeze({type:'Values',items:Object.freeze([42n])});
  const owner=s.put([32,80],'Values',data),lane={owner,i:0,type:'Int'},d={item:'Int',cap:16};
  assert.equal(s.lane(lane,d),42n);
  for (const i of [-1,0.5,1,16]) assert.throws(()=>s.lane({...lane,i},d));
  assert.throws(()=>s.lane({...lane,type:'Bool'},d));
  assert.throws(()=>s.get({...owner},'Values'));
  assert.throws(()=>s.get(owner,'Samples'));
  for (const off of [0,16,32,48,96,113,128]) assert.throws(()=>s.put([off,16],'Int',1n));
  assert.throws(()=>s.enter(65536));
  s.enter(32);
  assert.throws(()=>s.drop(owner));
  const stale=s.put([16,16],'Int',7n);
  s.leave();
  s.enter(32);
  s.put([16,16],'Int',8n);
  assert.throws(()=>s.get(stale,'Int'));
  s.leave();
  s.drop(owner);
  s.put([32,80],'Values',data);
  assert.throws(()=>s.lane(lane,d));
  s.leave();
  assert.ok(s.empty());
});

test('returned parameter survives repeated calls, storage and fuel unwind independently',()=>{
  for (const fault of ['Storage','Limit','Overflow']) {
    const callback=fault==='Storage'?'retain(b,b.items.push(Sample(i)))':
      fault==='Overflow'?'Batch(add(b.pos,1),b.items)':'b';
    const seed=fault==='Storage'?'.push(Sample(42))'.repeat(15):'.push(Sample(42))';
    const src=alias(10000)
      .replace('fn readNext','fn retain(old:Batch,discard:Samples)->Batch{return old} fn readNext')
      .replace('Batch(add(b.pos,1),b.items.push(Sample(byte(input(),b.pos))))',callback)
      .replace('Batch(0,Samples().push(Sample(42)))',
        'Batch('+(fault==='Overflow'?2147483646:0)+',Samples()'+seed+')');
    const input=Buffer.of(1),w=m.lower(src),frame=encode(input),[s,u]=JSON.parse(src);
    const execute=prepare(src,w,plan(src,w),frame),ref=m.prepare(src,w,frame);
    assert.throws(()=>run(s,input,u),e=>e.detail.code===fault);
    const first=ref();
    assert.equal(first.fault,fault);
    for (const fuel of [10000,first.spent-1,first.spent,0,10000]) {
      const {result}=execute(fuel);
      assert.deepEqual(result,ref(fuel));
      if (fuel<first.spent) assert.equal(result.fault,'Limit');
    }
  }
});
