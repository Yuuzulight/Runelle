'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {filter,moduleFilter,fold,moduleFold}=require('./form-ir');
const {filterLayout,validateFilter,moduleFilterLayout}=require('./form-wide-layout');
const {run}=require('../../runelle/pure');
const {pack,ascii,bounds}=require('./form-module-cases');
const t=require('./form-filter-cases');

test('ordered scalar filtering, shared storage, tight fuel and first faults',()=>{
  const comparisons=require('./form-collection-oracle')(t,filter,filterLayout);
  const evaluate=s=>filter.prepare(s,filter.lower(s));
  assert.deepEqual(evaluate(t.ordered)(),{value:373,spent:39});
  assert.deepEqual(evaluate(t.exact)(),{value:1,spent:3065});
  const fail=evaluate(t.storage);
  assert.deepEqual(fail(),{fault:'Storage',spent:3061});
  assert.deepEqual(fail(3060),{fault:'Limit',spent:3060});
  assert.deepEqual(fail(3061),fail());
  assert.throws(()=>fail(10001));
  console.log({filterPrograms:t.cases.length,comparisons});
});

test('original Sample predicate and scalar projection retain the same codes in order',()=>{
  let comparisons=0;
  for (const xs of [[],[0,47,58,255],t.codes,[48,49,50,51,52,53,54,57]]) {
    const expected=xs.filter(c=>c>=48 && c<=57);
    for (let i=-1;i<expected.length;i++) {
      const tail=i<0?'size()':'at('+i+')';
      const record=t.samples(xs,tail+(i<0?'':'.code'));
      const answer=run(record,undefined,[ascii,bounds]);
      assert.equal(answer,i<0?expected.length:expected[i]);
      assert.throws(()=>moduleFilter.lower(pack(record,ascii,bounds)),/UnsupportedCollectionProfile/);
      const text=t.digitEntry(xs,tail);
      assert.equal(moduleFilter.prepare(text,moduleFilter.lower(text))().value,answer);
      comparisons++;
    }
  }
  console.log({sampleComparisons:comparisons});
});

test('closed imports under all short budgets and module-private binding',()=>{
  let comparisons=0;
  for (const [text,want] of t.modules) {
    const [source,units]=JSON.parse(text),w=moduleFilter.lower(text);
    const evaluate=moduleFilter.prepare(text,w),{spent,...result}=evaluate();
    moduleFilterLayout(text,w);
    assert.deepEqual(result,typeof want==='string'?{fault:want}:{value:want});
    assert.equal(w,moduleFilter.lower(pack(source,...units.reverse())));
    const start=source.lastIndexOf('return');
    for (let b=0;b<=spent+1;b++) {
      const padded=source.slice(0,start)+'fn pad(v:Bool,i:Int)->Bool{return v} return if repeat('+
        (9996-b)+',true,pad){'+source.slice(start+6)+'}else{0}';
      let ref;
      try { ref={value:run(padded,undefined,units)}; }
      catch (e) { ref={fault:e.detail.code}; }
      assert.deepEqual(ref,b<spent?{fault:'Limit'}:result);
      assert.deepEqual(evaluate(b),{...ref,spent:Math.min(b,spent)});
      comparisons++;
    }
  }
  const direct=pack(t.direct,t.moduleText);
  assert.throws(()=>moduleFilter.prepare(direct,moduleFilter.lower(direct.replace('eq(own(v),i)','true'))),/Invalid form IR/);
  assert.throws(()=>moduleFilter.lower(direct.replace('export fn','fn')),/PrivateExport/);
  assert.throws(()=>moduleFilter.lower(direct.replace('i:Int','i:Bool').replace('eq(own(v),i)','true')),/Type/);
  assert.throws(()=>moduleFold.lower(direct),/UnsupportedCollectionProfile/);
  console.log({linkedFilterPrograms:t.modules.length,comparisons});
});

test('reject ill-typed predicates, wrong nominal owners and changed targets',()=>{
  for (const [fn,code] of [
    ['','Unknown'],['fn p<T>(x:T)->T{return x}','GenericCallback'],
    ['fn p(v:Int)->Bool{return true}','Type'],['fn p(v:Bool,i:Int)->Bool{return true}','Type'],
    ['fn p(v:Int,i:Bool)->Bool{return true}','Type'],['fn p(v:Int,i:Int)->Int{return v}','Type']
  ]) assert.throws(()=>filter.lower('program collection N(Int,8) '+fn+' return N().filter(p).size()'),
    e=>e.detail?.code===code);
  assert.throws(()=>fold.lower(t.redirect),/UnsupportedCollectionProfile/);
  assert.throws(()=>filter.lower(require('./form-fold-cases').ordered),/Invalid form IR/);
  const w=filter.lower(t.redirect);
  for (const change of [
    x=>x[0]='All1',x=>x[1][0][2]=9,x=>x[2][0][0][0]='Bool',x=>x[2][0][0][1]='Bool',
    x=>x[2][0][0].pop(),x=>x[2][0][1]='Int',(x,n)=>n[1]='Bool',(x,n)=>n[2][0]='Other',
    (x,n)=>n[2][1]=2,(x,n)=>n[2][1]=-1,(x,n)=>n[3].push(n[3][0]),
    (x,n)=>{x[1].push(['Other','Int',8]);n[1]='Other';x[2][2][2][2]='Other';}
  ]) {
    const x=JSON.parse(w);
    change(x,x[2][2][2][3][0]);
    assert.throws(()=>filter.verify(JSON.stringify(x)),/Invalid form IR/);
  }
  const changed=filter.lower(t.redirect.replace('filter(p)','filter(q)'));
  filter.verify(changed);
  assert.throws(()=>filter.prepare(t.redirect,changed),/Invalid form IR/);
});

test('distinct receiver and builder frames, bounded live steps and callback stack',()=>{
  const {plan,encode}=filterLayout(t.redirect,filter.lower(t.redirect));
  const read=bytes=>require('./form-wide-layout').decode(t.redirect,'N','N',bytes);
  const original=encode('N',42);
  const snapshot=read(original);
  original.fill(0);
  assert.deepEqual(snapshot.items,[42]);
  for (const offset of [0,8,32,36,47]) {
    const malformed=encode('N',42);
    malformed[offset]=9;
    assert.throws(()=>read(malformed));
  }
  assert.throws(()=>read(original.subarray(0,47)));
  assert.deepEqual(JSON.parse(plan)[3],[0,0,144]);
  for (const edit of [
    x=>x[3][2]-=48,x=>x[4][0][3].reverse(),x=>x[4][0][3].push([8,36]),
    x=>x[4][0][3][7][1]=36,x=>x[4][0][2]=1,x=>x[1][0][1][1]=7,x=>x[2][0][0].reverse()
  ]) {
    const bad=JSON.parse(plan);edit(bad);
    assert.throws(()=>validateFilter(t.redirect,JSON.stringify(bad)),/Invalid wide collection layout/);
  }
});
