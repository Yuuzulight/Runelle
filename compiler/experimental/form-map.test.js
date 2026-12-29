'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {map,moduleMap,filter,moduleFilter}=require('./form-ir');
const {mapLayout,validateMap,moduleMapLayout}=require('./form-wide-layout');
const {run}=require('../../runelle/pure');
const {pack}=require('./form-module-cases');
const t=require('./form-map-cases');

test('scalar map preserves order, aliases, storage and tight fuel',()=>{
  const comparisons=require('./form-collection-oracle')(t,map,mapLayout);
  const evaluate=s=>map.prepare(s,map.lower(s));
  assert.deepEqual(evaluate(t.alias)(),{value:316304,spent:57});
  assert.deepEqual(evaluate(t.exact)(),{value:1,spent:3062});
  const fail=evaluate(t.storage);
  assert.deepEqual(fail(),{fault:'Storage',spent:3061});
  assert.deepEqual(fail(3060),{fault:'Limit',spent:3060});
  assert.deepEqual(fail(3061),fail());
  for (const n of [-1,0.5,10001]) assert.throws(()=>fail(n));
  console.log({mapPrograms:t.cases.length,comparisons});
});

test('statistics Sample filter, value and plus agree with scalar projections',()=>{
  let comparisons=0;
  for (const xs of [[],[47,58],t.codes,[48,49,50,51,52,53,54,57]]) {
    const kept=xs.filter(x=>48<=x && x<58).map(x=>x-48);
    for (const [tail,want] of [['size()',kept.length],['fold(0,plus)',kept.reduce((a,b)=>a+b,0)],
      ...kept.map((x,i)=>['at('+i+')',x])]) {
      const record=t.pipeline(xs,tail,true),[program,units]=JSON.parse(record);
      assert.equal(run(program,undefined,units),want);
      assert.throws(()=>moduleMap.lower(record),/UnsupportedCollectionProfile/);
      const text=t.pipeline(xs,tail);
      assert.equal(moduleMap.prepare(text,moduleMap.lower(text))().value,want);
      comparisons++;
    }
  }
  console.log({sampleMapComparisons:comparisons});
});

test('static imported maps preserve private binding, visits and faults',()=>{
  let comparisons=0;
  for (const [text,want] of t.modules) {
    const [source,units]=JSON.parse(text),w=moduleMap.lower(text);
    const evaluate=moduleMap.prepare(text,w),{spent,...result}=evaluate();
    const {plan}=moduleMapLayout(text,w);
    if (text===t.digits) assert.deepEqual(JSON.parse(plan)[4].map(row=>[row[1],row[4]]),
      [['Codes',undefined],['Codes','Values'],['Values',undefined]]);
    assert.deepEqual(result,typeof want==='string'?{fault:want}:{value:want});
    assert.equal(w,moduleMap.lower(pack(source,...units.reverse())));
    const start=source.lastIndexOf('return'),fallback=typeof want==='boolean'?'false':'0';
    for (let b=0;b<=spent+1;b++) {
      const padded=source.slice(0,start)+'fn pad(v:Bool,i:Int)->Bool{return v} return if repeat('+
        (9996-b)+',true,pad){'+source.slice(start+6)+'}else{'+fallback+'}';
      let ref;
      try { ref={value:run(padded,undefined,units)}; }
      catch (e) { ref={fault:e.detail.code}; }
      assert.deepEqual(ref,b<spent?{fault:'Limit'}:result);
      assert.deepEqual(evaluate(b),{...ref,spent:Math.min(b,spent)});
      comparisons++;
    }
  }
  const direct=pack(t.direct,t.lib);
  assert.throws(()=>moduleMap.prepare(direct,moduleMap.lower(direct.replace('add(local(v),i)','i'))),/Invalid form IR/);
  assert.throws(()=>moduleMap.lower(direct.replace('export fn','fn')),/PrivateExport/);
  assert.throws(()=>moduleFilter.lower(direct),/UnsupportedCollectionProfile/);
  console.log({linkedMapPrograms:t.modules.length,comparisons});
});

test('destination must fit every possible receiver even on an untaken path',()=>{
  const head='program collection N(Int,8) collection Small(Int,7) ';
  for (const [fn,code] of [
    ['','Unknown'],['fn p<T>(x:T)->T{return x}','GenericCallback'],
    ['fn p(v:Int)->Int{return v}','Type'],['fn p(v:Bool,i:Int)->Int{return i}','Type'],
    ['fn p(v:Int,i:Bool)->Int{return v}','Type'],['fn p(v:Int,i:Int)->Bool{return true}','Type']
  ]) assert.throws(()=>map.lower(head+fn+' return N().map(p).size()'),e=>e.detail?.code===code);
  assert.throws(()=>map.lower(head+'fn p(v:Int,i:Int)->Int{return v} return if false {N().map(Small,p).size()}else{0}'),/Capacity/);
  for (const s of [t.nominal.replace('->B','->N'),t.nominal.replace('B,p','p'),t.nominal.replace('B,p','Missing,p')])
    assert.throws(()=>map.lower(s),/Type/);
  assert.throws(()=>filter.lower(t.nominal),/UnsupportedCollectionProfile/);
  assert.throws(()=>map.lower(require('./form-filter-cases').ordered),/Invalid form IR/);
});

test('malformed destination, handler, layout and source substitutions',()=>{
  const w=map.lower(t.nominal);
  for (const edit of [
    x=>x[0]='Filter1',x=>x[1][1][2]=7,x=>x[1][1][2]=9,x=>x[1][1][1]='Bool',
    x=>x[2][0][0][1]='Bool',x=>x[2][0][0].pop(),x=>x[2][0][1]='Bool',
    (x,n)=>n[1]='N',(x,n)=>n[2][0]='B',(x,n)=>n[2][1]=2,(x,n)=>n[2][1]=-1,
    (x,n)=>n[3].push(n[3][0]),(x,n)=>n[2].push(1)
  ]) {
    const x=JSON.parse(w);edit(x,x[2][2][2]);
    assert.throws(()=>map.verify(JSON.stringify(x)),/Invalid form IR/);
  }
  const changed=map.lower(t.nominal.replace('B,p','B,q'));
  map.verify(changed);
  assert.throws(()=>map.prepare(t.nominal,changed),/Invalid form IR/);
  const {plan,encode}=mapLayout(t.nominal,w);
  const read=b=>require('./form-wide-layout').decode(t.nominal,'B','B',b);
  const bytes=encode('B',7),owned=read(bytes);
  bytes.fill(0);
  assert.deepEqual(owned.items,[7]);
  for (const offset of [0,8,36,47]) {
    const bad=encode('B',7);bad[offset]=9;assert.throws(()=>read(bad));
  }
  for (const edit of [
    x=>x[3][2]-=48,x=>x[4][0][4]='N',x=>x[4][0][3].reverse(),x=>x[4][0][3].push([8,36]),
    x=>x[4][0][3][7][1]=36,x=>x[4][0][2]=1,x=>x[1][1][1][1]=7,x=>x[2][0][0].reverse()
  ]) {
    const bad=JSON.parse(plan);edit(bad);
    assert.throws(()=>validateMap(t.nominal,JSON.stringify(bad)),/Invalid wide collection layout/);
  }
});
