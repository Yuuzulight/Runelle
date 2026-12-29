'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const life=require('./form-lifetime');
const borrow=require('./form-borrow');
const m=require('./form-ir').moduleText;
const {full,scans}=require('./form-text-cases');
const {encode}=require('./form-input');

test('frame origins, bounded lanes and checked handoffs at actual callback events',()=>{
  const w=m.lower(full),ownership=life.plan(full,w);
  const text=borrow.plan(full,w),[, ,peaks,rows]=JSON.parse(text);
  assert.equal(peaks.at(-1),624);
  let events=0;
  for (const input of scans) {
    const frame=encode(input),execute=life.prepare(full,w,ownership,frame);
    const {trace,result}=execute();
    assert.deepEqual(result,m.prepare(full,w,frame)());
    let position=0,receiver=[],digits=[];
    for (const [op,id,i] of trace) {
      if (op==='read') {
        assert.equal(id,position++);
        receiver.push(input[id]);
        continue;
      }
      if (op==='call'||op==='if') continue;
      const [kind,,origins,end,vectors]=rows[id];
      assert.equal(kind,op);
      if (kind==='repeat') {
        if (vectors===6 && !i) { receiver=[];digits=[]; }
        assert.equal(origins[1][1],end-12);
        assert.equal(origins[0][2],vectors*16);
      } else {
        const [,base,stride]=origins.at(-2);
        const lane=base+i*stride;
        assert.equal(lane,end-80+4*(i+1));
        assert(lane+4<=end);
        if (kind==='filter') {
          assert(i<receiver.length);
          if (receiver[i]>=48 && receiver[i]<=57) digits.push(receiver[i]);
        } else assert(i<digits.length);
      }
      events++;
    }
    assert.equal(position,input.length);
  }
  console.log({borrowEvents:events});
});

test('wrong owner, stack, generation policy, index clobber and return aliases fail closed',()=>{
  const w=m.lower(full),o=life.plan(full,w),text=borrow.plan(full,w);
  for (const mutate of [
    p=>p[4]='writable',p=>p[5]='alias',p=>p[2][7]-=16,p=>p[2][2]=65536,
    (_,r)=>r[2][4]=5,(_,r)=>r[2][2][0][1]=0,(_,r)=>r[2][2][1][1]=112,
    (_,r)=>r[3][2][0][1]=20,(_,r)=>r[3][2][0][2]=16,(_,r)=>r[3][2][1]=['r10d'],
    (_,r)=>r[4][1][0]='Int',(_,r)=>r[5][3]=96,(_,r)=>r[5][2].reverse(),
    (_,r)=>r[8]=r[2],(_,r)=>r[1]=r[3],(_,r)=>r[3]=null
  ]) {
    const p=JSON.parse(text);
    mutate(p,p[3]);
    assert.throws(()=>borrow.verify(full,w,o,JSON.stringify(p)),/Invalid callback frame/);
  }
  const bad=JSON.parse(o);
  const loop=bad[2][7][3].find(n=>n[0]==='repeat');
  loop[5]=loop[2];
  assert.throws(()=>borrow.verify(full,w,JSON.stringify(bad),text),/Invalid lifetime/);
  const mixed=full.replace('return sub(s.code,48)','return if digit(s,i){sub(s.code,48)}else{0}');
  const nested=full.replace('return sub(s.code,48)',
    'return add(Samples().push(s).filter(digit).size(),i)');
  const transitive=full.replace('fn value','fn probe(x:Sample)->Int{return Samples().push(x).filter(digit).size()} fn value')
    .replace('return sub(s.code,48)','return add(probe(s),i)');
  for (const s of [mixed,nested,transitive]) {
    const wire=m.lower(s);
    life.plan(s,wire);
    assert.throws(()=>borrow.plan(s,wire),/Invalid callback frame/);
  }
});
