'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {run,parse}=require('../../runelle/pure');
const {moduleFold:m,fold}=require('./form-ir');
const {moduleFoldLayout}=require('./form-wide-layout');
const {cases,pack,statistics,ascii,bounds,entry,lib,direct,digits,diamond,collision}=require('./form-module-cases');

test('statistics imports and scalar callback agree with original module interpreter',()=>{
  assert(statistics.includes('import ascii.isDigit\n'));
  assert(statistics.includes(require('./form-fold-cases').plus));
  assert.equal(run(statistics,Buffer.from('/09:'),[ascii,bounds]),'bytes=4 digits=2 digitSum=9');
  assert.throws(()=>m.lower(pack(statistics,ascii,bounds)),/ModuleFoldProfile/);
  assert.throws(()=>fold.lower(entry),/MissingModule/);
  let comparisons=0;
  for (const [text,want] of cases) {
    const [source,units]=JSON.parse(text),wire=m.lower(text),evaluate=m.prepare(text,wire);
    const [,,functions]=JSON.parse(wire);
    const {spent,...result}=evaluate();
    assert.deepEqual(result,typeof want==='string'?{fault:want}:{value:want});
    const at=source.lastIndexOf('return'),other=functions.at(-1)[1]==='Bool'?'false':'0';
    const budgets=spent===10000?[0,9996,10000]:[...Array.from({length:spent+2},(_,i)=>i),10000];
    for (const fuel of budgets) {
      const padded=fuel===10000?source:source.slice(0,at)+
        'fn pad(v:Bool,i:Int)->Bool{return v} return if repeat('+(9996-fuel)+',true,pad){'+
        source.slice(at+6)+'}else{'+other+'}';
      let actual;
      try { actual={value:run(padded,undefined,units)}; }
      catch (err) { actual={fault:err.detail.code}; }
      assert.deepEqual(actual,fuel<spent?{fault:'Limit'}:result);
      assert.deepEqual(evaluate(fuel),{...actual,spent:Math.min(fuel,spent)});
      comparisons++;
    }
    assert.throws(()=>evaluate(10001));
    assert.throws(()=>require('../pure').emitPure(source),/UnsupportedModules/);
    assert.throws(()=>require('../pure').emitPureModules(source,units),/UnsupportedCollection/);
  }
  console.log({modulePrograms:cases.length,comparisons});
});

test('independent scalar remapping, shared imports and same-spelling private bodies',()=>{
  for (const [text] of cases) {
    const [source,units]=JSON.parse(text),wire=m.lower(text);
    assert.equal(m.lower(pack(source,...units.reverse())),wire);
    moduleFoldLayout(text,wire);
    const ref=require('./form-module-reference')(text);
    const routines=Array.from(ref.functions.values());
    const ids=new Map(routines.map((fn,i)=>[fn,i]));
    function tree(n) {
      const k=n.kind==='fold'?[n.args[0].type,ids.get(n.fn)]:
        ['push','size','at'].includes(n.kind)?n.args[0].type:
        n.kind==='call'?ids.get(n.fn):n.index??n.value??null;
      return [n.kind,n.type,k,(n.args||[]).map(tree)];
    }
    assert.deepEqual(JSON.parse(wire)[2],[...routines,{types:[],body:ref.root}]
      .map(f=>[f.types,f.body.type,tree(f.body)]));
  }
  const functions=text=>JSON.parse(m.lower(text))[2];
  assert.equal(functions(diamond).length,5);
  assert.deepEqual(functions(collision).slice(0,5).map(f=>f[2][0]),['add','add','mul','sub','mul']);
  assert.equal(functions(digits)[1][2][2],0);
});

test('canonical module identity binds even equivalent bodies and well-typed redirections',()=>{
  const w=m.lower(direct);
  for (const edit of [x=>x.pop(),x=>x[3]='',x=>x[3]=[],x=>x[0]='Fold1',
    x=>x[2][1][2][2][1]=1,x=>x[2][0][0][2]='Bool',x=>x[1][0][2]=9]) {
    const x=JSON.parse(w); edit(x);
    assert.throws(()=>m.verify(JSON.stringify(x)),/Invalid form IR/);
  }
  for (const other of [pack(entry,lib+' '),pack(entry.replace('sums','sum2'),lib.replace('sums','sum2')),
    pack(entry,lib.replace('add','sub'))]) assert.throws(()=>m.prepare(other,w),/Invalid form IR/);
  const bad=JSON.parse(m.lower(collision));
  bad[2][3][2][3][1][2]=0; // right.own redirected to left.own
  const redirected=JSON.stringify(bad);
  m.verify(redirected);
  assert.throws(()=>moduleFoldLayout(collision,redirected),/Invalid form IR/);
  for (const x of [null,{},'{}','[]',JSON.stringify([entry,[null]]),' '.repeat(65537)])
    assert.throws(()=>m.lower(x));
});

test('module resolution errors preserve source scope and first failure',()=>{
  const cycle='module sums import b.f export fn plus(a:Int,v:Int,i:Int)->Int{return a}';
  const rows=[
    ['MissingModule',entry],['ModuleLimit',entry,...Array(17).fill(lib)],
    ['DuplicateModule',entry,lib,lib],['MissingModule',entry,'module other'],
    ['MissingExport',entry,'module sums'],['PrivateExport',entry,lib.replace('export ','')],
    ['DuplicateImport',entry.replace('collection','import sums.plus collection'),lib],
    ['Duplicate',entry,lib+' '+require('./form-fold-cases').plus],
    ['ModuleCycle',entry,cycle,'module b import sums.plus export fn f()->Int{return 1}'],
    ['UnusedModule',entry,lib,'module dead'],['ModuleHeader',entry,'program return 0'],
    ['Type',entry,lib.replace('i:Int','i:Bool')],['Type',entry,lib.replace(',i:Int','')],
    ['Type',entry,lib.replace('v:Int','v:Bool').replace('add(total,v)','total')],
    ['Type',entry,lib.replace('->Int','->Bool').replace('add(total,v)','true')],
    ['ExportType',entry,'module sums collection C(Int,8) export fn plus(x:C)->Int{return 0}'],
    ['Unknown',entry.replace('fold(1','fold(hidden()'),lib+' fn hidden()->Int{return 1}'],
    ['PrivateExport',entry,'module sums import other.plus',lib.replace('sums','other')],
    ['Type',entry.replace('return N()', 'collection M(Int,8) fn f(x:M)->Int{return 1} return N()')
      .replace('fold(1','fold(f(N())'),lib],
    ['MissingModule',entry.replace('collection','import absent.g collection'),'module dummy'],
    ['MissingModule',entry.replace('import sums.plus','import absent.g import sums.plus'),'module dummy']
  ];
  for (const [code,s,...units] of rows) {
    let detail;
    assert.throws(()=>parse(s,units),e=>{detail=e.detail;return detail?.code===code;},code);
    assert.throws(()=>m.lower(pack(s,...units)),e=>{assert.deepEqual(e.detail,detail);return true;});
  }
  assert.throws(()=>m.lower(pack(entry,lib+' collection C(Int,8)')));
  assert.throws(()=>m.lower(pack(entry,lib.replace('module sums','module sums collection C(Int,8)'))),
    /UnsupportedCollection/);
  assert.throws(()=>m.lower(pack(entry.replace('Int,8','Int,9'),lib)),/UnsupportedCollectionProfile/);
  const defs=n=>Array.from({length:n},(_,i)=>' fn unused'+i+'()->Int{return 0}').join('');
  m.lower(pack(entry,lib+defs(31)));
  assert.throws(()=>m.lower(pack(entry,lib+defs(32))),/ModuleFoldProfile/);
  console.log({moduleSourceFaults:rows.length});
});
