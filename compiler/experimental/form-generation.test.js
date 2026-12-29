'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {full,scans}=require('./form-text-cases');
const m=require('./form-ir').moduleText;
const g=require('./form-generation');
const life=require('./form-lifetime');
const {encode}=require('./form-input');

test('append transaction requires the unchanged borrowed collection and a detached pair',()=>{
  const wire=m.lower(full),text=g.plan(full,wire);
  assert.equal(JSON.parse(text)[2].filter(Boolean).length,1);
  for (const edit of [a=>a[0]='Stats',a=>a[1]='Values',a=>a[2]='Int',a=>a[3]=17,
    a=>a[4].reverse(),a=>a[4][1]='xmm0',a=>a[5][0]=16,a=>a[5][1]=0,a=>a[5][2]=16,
    a=>a[5][3]=8,a=>a[5][4]=80,a=>a[5][5]=96,a=>a[6]='before-return']) {
    const bad=JSON.parse(text);
    edit(bad[2][2]);
    assert.throws(()=>g.verify(full,wire,JSON.stringify(bad)),/Invalid generation plan/);
  }
  for (const other of ['Samples()','if true {b.items}else{Samples()}','b.items.push(Sample(0))']) {
    const src=full.replace('b.items.push',other+'.push');
    assert.equal(JSON.parse(g.plan(src,m.lower(src)))[2][2],null);
  }
});

test('the caller writes only dead generations, preserving seed, prefix and zero padding',()=>{
  const w=m.lower(full),plan=life.plan(full,w);
  const [,,,cap,,[head,length,first,stride,end]]=JSON.parse(g.plan(full,w))[2][2];
  let count=0;
  for (const input of scans) {
    const {trace}=life.prepare(full,w,plan,encode(input))();
    let state,seed,iteration,position=0;
    for (const [op,id,i] of trace) {
      if (op==='repeat' && id===2) {
        iteration=i;
        if (!i) {
          seed=Buffer.alloc(end);
          seed.writeUInt32LE(position,head);
          state=Buffer.from(seed);
        }
      }
      if (op!=='read') continue;
      const before=Buffer.from(state),n=state.readUInt32LE(length);
      assert.equal(n,iteration);
      assert(n<cap);
      const result=[before.readUInt32LE(head)+1,input[id]];
      assert.deepEqual(state,before);
      // After return commit to the same owner. Reconstruct the entire
      // expected Batch independently from the original input window.
      state.writeUInt32LE(result[0],head);
      state.writeUInt32LE(n+1,length);
      state.writeUInt32LE(result[1],first+n*stride);
      const canonical=Buffer.alloc(96),start=position-position%16;
      canonical.writeUInt32LE(position+1,0);
      canonical.writeUInt32LE(position-start+1,16);
      for (let j=start;j<=position;j++) canonical.writeUInt32LE(input[j],20+4*(j-start));
      assert.deepEqual(state,canonical);
      assert.equal(seed.readUInt32LE(0),start);
      assert.deepEqual(state.subarray(first,first+n*stride),before.subarray(first,first+n*stride));
      assert(state.subarray(first+(n+1)*stride).every(x=>!x));
      assert(seed.subarray(length).every(x=>!x));
      assert.equal(id,position++);
      assert.equal(state.readUInt32LE(head),position);
      count++;
    }
  }
  assert.equal(count,scans.reduce((sum,b)=>sum+b.length,0));
});
