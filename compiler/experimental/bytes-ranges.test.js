'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {lower}=require('./bytes-ir-v1');
const {expand,replay}=require('./bytes-explicit-v3');
const {analyze,verifyRanges}=require('./bytes-ranges');
const {allocate}=require('./bytes-allocation');
const {compile,compileAllocated,compileRanged}=require('./bytes-native-v1');
const cases=require('./bytes-range-fixtures');
const {prefix,pair}=require('./bytes-general-fixtures');

function prove(source) {
  const w=lower(source), p=expand(w), c=analyze(w,p);
  assert.equal(analyze(w,p),c);
  const proof=verifyRanges(w,p,c);
  return {w,p,c,proof,sites:[...proof.omit.values()]};
}

test('full PCM effect bounds and all 257 lengths including early and late false',()=>{
  const {w,p,c,sites}=prove(compile('pcm16').source);
  assert.deepEqual(JSON.parse(c).slice(2,4),[4372,256]);
  assert.equal(sites.length,10);
  assert.equal(sites.filter(x=>x==='byte').length,2);
  for (let n=0;n<=256;n++) for (const fill of [0,255,2]) {
    const r=replay(w,p,Buffer.alloc(n,fill));
    assert(!r.fault && r.fuel<=4372 && r.byteReads<=256);
    if (n===256 && fill===255) assert.equal(r.fuel,4372);
    if (n===256 && fill===2) assert.equal(r.byteReads,2);
  }
  const b=Buffer.alloc(256);
  b.writeInt16LE(-2,254);
  assert.deepEqual(replay(w,p,b),{value:false,fuel:4116,byteReads:256});
});

test('stride proofs, nested count, unknown accumulator, overflow and exact fuel boundary',()=>{
  const results=cases.map(prove);
  assert(results[0].sites.includes('byte'));
  for (const i of [1,2,3,4,10,16]) assert(!results[i].sites.includes('byte'));
  assert(!results[5].sites.includes('add'));
  assert(!results[6].sites.includes('mul'));
  assert(results[7].sites.includes('mul'));
  assert(results[13].proof.fuel);
  assert(!results[14].proof.fuel);
  assert(!results[15].proof.fuel);
  assert(results[15].sites.includes('byte'));
  for (const [i,expected] of [[5,'Overflow'],[6,'Overflow'],[8,'Overflow'],
    [11,'Division'],[12,'Division'],[14,'Limit']]) {
    const {w,p}=results[i];
    assert.equal(replay(w,p,Buffer.alloc(4)).fault,expected);
  }
  for (const {w,p,c} of results) {
    const [, ,fuel,reads]=JSON.parse(c);
    for (const n of [0,1,2,3,4,127,255,256]) {
      const r=replay(w,p,Buffer.alloc(n,255));
      assert(r.fuel<=fuel && r.byteReads<=reads);
    }
  }
});

test('forged effects and stale or malformed sites fail before emission',()=>{
  const {w,p,c}=prove(cases[1]), a=allocate(w,p);
  const id=JSON.parse(p)[1].find(r=>r[0]==='byte')[1];
  for (const edit of [x=>x[0]++,x=>x[1]='',x=>x[2]--,x=>x[3]++,
    x=>x[4].push([id,'byte']),x=>x[4][0][1]='div',x=>x[4].reverse(),
    x=>x[4].push(x[4][0])]) {
    const x=JSON.parse(c);
    edit(x);
    assert.throws(()=>compileRanged(w,p,a,JSON.stringify(x)),/Invalid range/);
  }
  const long=prove(cases[14]), fake=JSON.parse(long.c);
  fake[2]=10000;
  assert.throws(()=>verifyRanges(long.w,long.p,JSON.stringify(fake)),/Invalid range/);
  assert.throws(()=>verifyRanges(w,p,long.c),/Invalid range/);
  const bad=JSON.parse(p);
  bad[1].find(r=>r[0]==='next')[2]=0;
  assert.throws(()=>analyze(w,JSON.stringify(bad)),e=>e.detail?.code==='InvalidExplicitValues');
  assert.throws(()=>analyze('[]',p),e=>e.detail?.code==='InvalidBytesIR');
});

test('unproved and oversized programs retain exact allocated code',()=>{
  const defs=Array.from({length:10},(_,i)=>'fn f'+i+'()->Int{return '+
    (i?'first(f'+(i-1)+'(),f'+(i-1)+'())':'0')+'} ').join('');
  for (const source of [prefix+'return length(input())',cases[14],
    prefix+pair+defs+'return repeat(1,f9(),first)']) {
    const {w,p,c,proof}=prove(source), a=allocate(w,p);
    assert(!proof.fuel && !proof.omit.size);
    assert.deepEqual(compileRanged(w,p,a,c),compileAllocated(w,p,a));
  }
});
