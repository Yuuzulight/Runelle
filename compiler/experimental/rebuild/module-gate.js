'use strict';
// Standalone test process only. Trusted fixed sources, no native execution.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const pure=require('../../../runelle/pure');
const {lower}=require('../../scalar');
const api=require('../linux-x64');
const corpus=require('./corpus');
const standalone=api.compilePairInline;
const target='linux-x64';
let calls=0,probe,createSession;
try {
  api.compilePairInline=(s,t)=>{
    calls++;
    if(probe) probe();
    return standalone(s,t);
  };
  ({createSession}=require('./session'));
} finally {api.compilePairInline=standalone;}
const read=k=>fs.readFileSync(join(__dirname,'../../../examples/modules',k+'.runelle'),'utf8');
const main=read('main'),arithmetic=read('arithmetic'),scoring=read('scoring');
const entry='program import scoring.score fn key(x:Int,y:Int)->Int{return score(x,eq(y,0))} return key(0,0)';
const themed=entry.replace('program import','system access').replace('fn key','art key');
const domain=s=>s.replace('module','domain').replace('import','access').replaceAll('fn ','art ');
const variants=[
  [scoring,arithmetic,41,1],
  [scoring.replace('scale(n),1','scale(n),2'),arithmetic,42,2],
  [scoring,arithmetic.replace('add(n,n)','add(n,3)'),24,4]
];
function fault(code) {return e=>e.detail?.code===code;}
function cli(dir,mode,...names) {
  return execFileSync(process.execPath,[join(__dirname,'../../../cli.js'),mode,...names],{
    cwd:dir,timeout:5000,env:{LC_ALL:'C',PATH:process.env.PATH}
  }).toString().trim();
}
function graphs() {
  const dir=fs.mkdtempSync('/tmp/runelle-graph-');
  try {
    for(const [s,a,example,pair] of variants) {
      for(const [name,text] of Object.entries({main,entry,scoring:s,arithmetic:a}))
        fs.writeFileSync(join(dir,name+'.runelle'),text);
      const libs=['scoring.runelle','arithmetic.runelle'];
      for(const [name,want] of [['main',example],['entry',pair]]) {
        assert.equal(cli(dir,'check-modules',name+'.runelle',...libs),'OK');
        assert.equal(cli(dir,'run-modules',name+'.runelle',...libs),String(want));
      }
      assert.equal(pure.run(themed,undefined,[domain(s),domain(a)]),pair);
      assert.equal(pure.run(entry,undefined,[a,s]),pair);
      // Unit-local IDs collide. The entry map is not a flattened call graph.
      const {functions}=pure.parse(entry,[s,a]);
      assert.equal(functions.get('score').index,functions.get('key').index);
      assert(!functions.has('scale')&&!functions.has('twice'));
    }
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
}
graphs();
for(const [code,modules] of [
  ['MissingModule',[scoring]],
  ['DuplicateModule',[scoring,arithmetic,arithmetic]],
  ['UnusedModule',[scoring,arithmetic,'module unused']],
  ['PrivateExport',[scoring,arithmetic.replace('export ','')]],
  ['MissingExport',[scoring,arithmetic.replace('scale','typo')]],
  ['ModuleCycle',[scoring,arithmetic.replace('module arithmetic','module arithmetic import scoring.score')]],
  ['ModuleLimit',Array(17).fill(scoring)],
  ['ModuleLimit',[scoring,arithmetic,...Array.from({length:4},(_,i)=>('module pad'+i).padEnd(8192))]]
]) assert.throws(()=>pure.parse(entry,modules),fault(code));
const unsupported=[main,entry,themed,scoring,arithmetic,domain(scoring),domain(arithmetic)];
for(const s of unsupported) {
  assert.throws(()=>lower(s),fault('UnsupportedModules'));
  assert.throws(()=>standalone(s,target),fault('UnsupportedModules'));
}
const extras=[undefined,null,[],{},...variants.map(([s,a])=>[s,a]),
  {modules:[arithmetic,scoring]},{sources:[scoring]},{target:'win32-x64'},
  {profile:'shift'},{encoder:'compilePairProduct'},{fuel:9999},
  {toolchain:'changed'},{version:2},{abi:'execute'},{options:{optimize:false}}];
let rejected=0,parity=0;
function noLookup(op,reason) {
  calls=0;
  assert.throws(op,reason);
  assert.equal(calls,0);
  rejected++;
}
for(const extra of extras)
  noLookup(()=>createSession(target,extra),/Unsupported session arguments/);
for(const n of [1,4,16]) {
  const compile=createSession(target);
  const a=corpus.slice(0,n).map(c=>c.a),b=corpus.slice(0,n).map(c=>c.b);
  function check(xs,misses) {
    calls=0;
    const result=compile(xs);
    assert.equal(calls,misses);
    assert.deepEqual(result,xs.map(s=>standalone(s,target)));
    parity+=xs.length;
  }
  probe=()=>assert.throws(()=>compile(a),/Busy session/);
  check(a,n);
  probe=null;
  for(const extra of extras) {
    noLookup(()=>compile(a,extra),/Unsupported session arguments/);
    noLookup(()=>compile(b,extra),/Unsupported session arguments/);
  }
  for(const key of ['modules','sources','options','profile','version','target',Symbol('config')]) {
    const decorated=a.slice();
    Object.defineProperty(decorated,key,{get(){assert.fail('metadata accessed');}});
    noLookup(()=>compile(decorated),/Unsupported batch metadata/);
  }
  noLookup(()=>compile(new Proxy(a,{get(){assert.fail('proxy read');}})),/Invalid batch/);
  noLookup(()=>compile(Object.setPrototypeOf(a.slice(),{modules:[]})),/Invalid batch/);
  noLookup(()=>compile([{source:a[0],modules:[scoring,arithmetic]}]),/Invalid source/);
  check(Object.freeze(a.slice()),0);
  for(const s of unsupported) {
    const bad=b.slice();bad[n-1]=s;
    calls=0;
    assert.throws(()=>compile(bad),fault('UnsupportedModules'));
    assert.equal(calls,n); // all staged misses followed by the refused unit
    rejected++;
    check(a,0);
  }
  check(b,n); // failed generations never published a staged hit
  check(b.slice().reverse(),0);
  const changed=b.slice();
  changed[n-1]=a[n-1];
  check(changed,1);
  changed[n-1]+=' ';
  check(changed,1); // same standalone bytes, different exact source
  check(changed,0);
}
console.log('12 CLI checks, 8 linker faults, 7 unsupported forms,',rejected,
  'session refusals,',parity,'parity rows');
