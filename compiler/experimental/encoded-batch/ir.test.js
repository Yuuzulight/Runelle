'use strict';
const resultFrame=require('./result');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {pack,open}=require('./model');
const {lower,verify,prepare}=require('./ir');
const {compile,compileBatch}=require('./single');
const wire=lower(24);

test('wire rejects stale or mistyped values, forged tokens and noncanonical encodings before input',t=>{
  const reject=w=>{
    assert.throws(()=>prepare(w,null),/InvalidBatchIR/);
    assert.throws(()=>compile(w),/InvalidBatchIR/);
    assert.throws(()=>compileBatch(w),/InvalidBatchIR/);
  };
  const invalid=[null,{},[],false,'',wire+' ',wire.replace('24','24.0'),
    wire.replace(',0,',',-0,'),'['.repeat(513),wire.slice(1)];
  for (const w of invalid) reject(w);
  const mutations=[
    p=>p.push(1),p=>p[0]='EBIR2',p=>p[1]=25,p=>p[1]=-1,p=>p[1]=true,p=>p[1]=0.5,
    (p,r)=>r.pop(),(p,r)=>r.push(r[0]),(p,r)=>r[0]=null,(p,r)=>r[0][0]='load',
    (p,r)=>r[1][0]='byte',(p,r)=>r[1][3]=2,(p,r)=>r[3][3]=1,
    (p,r)=>r[3][3]=0,(p,r)=>r[0][3]=4,(p,r)=>r[1][3]=[0],
    (p,r)=>r[2][3]=0,(p,r)=>r[0][2]='Item',(p,r)=>r[1][2]='Entry',
    (p,r)=>r[1][4]=1,(p,r)=>r[1][5]=0,(p,r)=>r[3][4]=0,
    (p,r)=>r[7][5]=4294967300,(p,r)=>r[7][1]=3,
    (p,r)=>{r[0][3]=1;r[2][3]=0;},
    (p,r,e)=>e[0]='yield',(p,r,e)=>e[1]='Item',(p,r,e)=>e[2]=3,
    (p,r,e)=>e[3].reverse(),(p,r,e)=>e[3][0]=0,(p,r,e)=>e[3][3]=5,
    (p,r,e)=>e[3].pop(),(p,r,e)=>e.push([]),
  ];
  for (const edit of mutations) {
    const p=JSON.parse(wire);
    edit(p,p[2],p[3]);
    reject(JSON.stringify(p));
  }
  const base=JSON.parse(wire);
  for (const [i,row] of base[2].entries()) {
    const p=JSON.parse(wire);
    p[2][i]=row.concat(0);
    reject(JSON.stringify(p));
  }
  t.diagnostic(invalid.length+mutations.length+8+' malformed programs');
});

test('every legal projection schedule preserves scan order and terminal prefix',t=>{
  const frame=pack('!AAA',null,'Zg==','AAA=');
  const model=open(frame);
  let checked=0;
  function enumerate(rows,entries,items) {
    const id=rows.length;
    if (items.length===4) {
      const w=JSON.stringify(['EBIR1',2,rows,['return','Outcome',4,items]]);
      assert.deepEqual(compile(w),compile(lower(2)));
      assert.deepEqual(compileBatch(w),compileBatch(lower(2)));
      const exec=prepare(w,frame);
      for (let budget=0;budget<=10;budget++) {
        const outcome=model.scan(2,budget);
        assert.deepEqual(exec.run(budget),outcome);
        const layout=resultFrame.prepare(w,frame,budget);
        assert.deepEqual(layout.read(layout.write()),outcome);
        assert.deepEqual(exec.audit(budget).reads,
          [[0,0],[2,0],[2,1],[2,2],[2,3],[3,0],[3,1],[3,2],[3,3]].slice(0,budget));
      }
      checked++;
      return;
    }
    for (let slot=0;slot<4;slot++) if (!entries.has(slot)) {
      enumerate([...rows,['entry',id,'Entry',slot]],new Map(entries).set(slot,id),items);
    }
    const i=items.length;
    if (entries.has(i)) enumerate([...rows,['base64',id,'Item',entries.get(i),i,i+1]],
      entries,[...items,id]);
  }
  enumerate([],new Map(),[]);
  assert.equal(checked,105);
  t.diagnostic(checked+' legal schedules at 11 budgets');
});

test('snapshot isolation, decision precedence, immutable results and no state leakage',()=>{
  const frame=pack('AA==','AQID','AA=A',null);
  const backing=Buffer.alloc(530,255),b=backing.subarray(1,529);
  b.set(frame);
  for (const key of ['byteLength','buffer','length',Symbol.iterator])
    Object.defineProperty(b,key,{get(){throw Error('user access');}});
  const exec=prepare(wire,b);
  backing.fill(255);
  const p=verify(wire);
  p.rows[1][3]=99;
  const r=exec.audit(12);
  assert.deepEqual(r.outcome,open(frame).scan(24,12));
  for (const x of [exec,r,r.reads,r.reads[0],r.outcome,r.outcome.results,
    ...r.outcome.results,r.outcome.results[0].prefix,exec.run(0)]) assert(Object.isFrozen(x));
  assert.deepEqual(exec.run(6),{kind:'ScanLimit',slot:1,offset:2,spent:6});
  assert.deepEqual(exec.run(12),r.outcome);
  for (const budget of [null,'1',true,undefined,0.1,Infinity,NaN,-1,257,1n])
    assert.throws(()=>exec.run(budget),/BudgetLimit/);
  assert.throws(()=>lower(25),/PrefixLimit/);
  const bad=pack('!AAA');
  bad[527]=1;
  assert.throws(()=>prepare(wire,bad).run(-1),/InvalidBatchFrame/);
});

test('independent decoder agrees on every one-bit mutation of four frame shapes',t=>{
  let valid=0,rejected=0;
  for (const seed of [pack(),pack('',null,'',''),pack('Zg==','AAB=','!xxx'),
    pack('A'.repeat(128),'B'.repeat(128))]) {
    for (let bit=0;bit<seed.length*8;bit++) {
      const bytes=seed.slice();
      bytes[bit>>3]^=1<<(bit%8);
      let model;
      try { model=open(bytes); }
      catch(e) {
        assert.equal(e.message,'InvalidBatchFrame');
        assert.throws(()=>prepare(wire,bytes),/InvalidBatchFrame/);
        rejected++;
        continue;
      }
      const exec=prepare(wire,bytes);
      for (const b of [0,11,256]) assert.deepEqual(exec.run(b),model.scan(24,b));
      valid++;
    }
  }
  assert.equal(valid+rejected,16896);
  t.diagnostic(valid+' accepted mutations and '+rejected+' rejected');
});
