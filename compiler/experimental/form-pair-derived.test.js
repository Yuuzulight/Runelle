'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {run,parse}=require('../../runelle/pure');
const {pairInput2:m,pairInput:v1}=require('./form-ir');
const {pairInput2Layout,validatePairInput2}=require('./form-wide-layout');
const {compilePairInput2}=require('./form-native');
const {derive,forSource}=require('./form-pair-input');
const groups=require('./form-pair-derived-cases');
const [parcel,ticket,reverse,flags,reading,span]=groups.map(g=>g.programs[0]);

// Independent direct parser walk and byte encoding. No IR or codec used.
function expected(source,xs) {
  const [record,items,out]=[...parse(source).data];
  const members=[...record[1].members].map(([name,m])=>[name,m.type]);
  const desc=JSON.stringify([[record[0],members],[items[0],record[0],8],[out[0],'Int',8]]);
  const frame=new Uint8Array(264),view=new DataView(frame.buffer);
  view.setUint32(0,1,true);
  view.setUint32(4,20+desc.length,true);
  frame.set([2,desc.length,2,xs.length/2],8);
  xs.forEach((x,i)=>view.setInt32(12+i*4,Number(x),true));
  frame.set(Buffer.from(desc,'ascii'),28);
  return {frame,members,desc};
}

test('PairInput2 independent descriptors, canonical bytes and source-bound slots',()=>{
  for (const {programs:[s],fields} of groups) {
    const c=derive(s),w=m.lower(s),{plan}=pairInput2Layout(s,w);
    validatePairInput2(s,plan);
    const [,rows]=JSON.parse(plan);
    for (const xs of fields) {
      const {frame,members,desc}=expected(s,xs);
      assert.deepEqual(rows[0][1],members.map(([name,type],i)=>[name,type,4*i,4]));
      assert.equal(c.descriptor,desc);
      assert.deepEqual(c.pack(...xs),frame);
      const data=c.unpack(frame);
      frame.fill(255);
      assert.deepEqual(data.rows.flatMap(row=>members.map(([k])=>row[k])),xs);
      assert(Object.isFrozen(data.rows) && data.rows.every(Object.isFrozen));
    }
    for (const edit of [p=>p[0]='PairInputSlots1',p=>p[1][0][1][1][2]=0,
      p=>p[1][1][1][3][7]=80,p=>p[5][2]--]) {
      const bad=JSON.parse(plan); edit(bad);
      assert.throws(()=>validatePairInput2(s,JSON.stringify(bad)),/Invalid wide/);
    }
  }
});

test('PairInput2 nominal and ordered identity, version isolation and strict refusal',()=>{
  const codecs=groups.map(g=>derive(g.programs[0]));
  for (const c of codecs) {
    for (const other of codecs) if (other!==c) assert.throws(()=>c.unpack(other.pack()),/frame/);
    const empty=c.pack();
    for (let j=0;j<264;j++) {
      const bad=empty.slice(); bad[j]^=4;
      assert.throws(()=>c.unpack(bad),/frame/);
    }
  }
  assert.deepEqual(derive(parcel).pack(true,7).slice(0,28),derive(ticket).pack(true,7).slice(0,28));
  for (const s of [span,reading]) {
    const old=forSource(s),next=derive(s);
    assert.throws(()=>next.unpack(old.pack()));
    assert.throws(()=>old.unpack(next.pack()));
    assert.throws(()=>m.validate(s,v1.lower(s)));
    assert.throws(()=>v1.validate(s,m.lower(s)));
  }
  for (const s of [parcel,ticket,reverse,flags]) assert.throws(()=>v1.lower(s));
  for (const s of [parcel.replaceAll('Parcel','A'.repeat(25)),parcel.replace('Parcel,8','Parcel,4'),
    parcel.replace('Totals(Int,8)','Totals(Int,7)'),parcel.replace('struct Parcel','struct Extra(x:Int) struct Parcel'),
    parcel.replace('input Bytes',''),{},null]) assert.throws(()=>derive(s));
  const w=m.lower(parcel);
  for (const s of [ticket,reverse,groups[0].programs[1]]) {
    assert.throws(()=>compilePairInput2(s,w,'linux-x64'),/Invalid form IR/);
  }
  for (const edit of [ir=>ir[1][0][1].reverse(),ir=>ir[1][0][1][0][1]='Int',
    ir=>ir[1][1][1]='Int',ir=>ir[1][2][2]=9]) {
    const bad=JSON.parse(w); edit(bad);
    assert.throws(()=>m.validate(parcel,JSON.stringify(bad)),/Invalid form IR/);
  }
  assert.throws(()=>compilePairInput2(parcel,w,'win32-x64'),/Unsupported target/);
});

test('PairInput2 rejects noncanonical flags and detaches all live values',()=>{
  for (const s of [parcel,reverse,flags]) {
    const c=derive(s);
    const {members}=expected(s,[]);
    const values=members.map(([,type])=>type==='Bool'?true:7);
    const good=c.pack(...values,...values);
    const evaluate=m.prepare(s,m.lower(s),good);
    const before=evaluate();
    for (let i=0;i<4;i++) if (members[i%2][1]==='Bool') {
      for (const n of [2,256,65536,0x80000000,0xffffffff]) {
        const bad=good.slice(); new DataView(bad.buffer).setUint32(12+4*i,n,true);
        assert.throws(()=>c.unpack(bad),/frame/);
      }
    }
    good.fill(255);
    assert.deepEqual(evaluate(),before);
    assert.throws(()=>c.pack(1,1));
    assert.throws(()=>c.pack(...values,...values,...values));
    assert.throws(()=>c.unpack(new Uint8Array(new SharedArrayBuffer(264))));
  }
});

test('PairInput2 unchanged hosted source outcomes, fuel thresholds and first faults',()=>{
  let comparisons=0;
  for (const {programs,fields} of groups) for (const s of programs) {
    const wire=m.lower(s),at=s.lastIndexOf('return'),bool=parse(s).root.type==='Bool';
    for (const xs of fields) {
      const {frame,desc}=expected(s,xs),payload=frame.slice(8,28+desc.length);
      const evaluate=m.prepare(s,wire,frame),{spent,...answer}=evaluate();
      for (const b of [0,1,Math.floor(spent/2),spent-1,spent,spent+1,10000]) {
        const padded=b===10000?s:s.slice(0,at)+'fn pad(x:Bool,i:Int)->Bool{return x} return if repeat('+
          (9996-b)+',true,pad){'+s.slice(at+6)+'}else{'+(bool?'false':'0')+'}';
        let actual;
        try {actual={value:run(padded,payload)};}
        catch (e) {actual={fault:e.detail.code};}
        assert.deepEqual(actual,b<spent?{fault:'Limit'}:answer);
        assert.deepEqual(evaluate(b),{...actual,spent:Math.min(spent,b)});
        comparisons++;
      }
    }
  }
  console.log({derivedComparisons:comparisons});
});
