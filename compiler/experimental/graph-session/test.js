'use strict';
// Isolated test process. Count real compiler calls, restoring exports before
// testing. There is no injection point in the public session API.
const assert=require('node:assert/strict');
const api=require('../linux-x64');
const {original,sequence,request}=require('./fixtures');
const {cases,score,arithmetic}=require('../graph/cases');
const clean=api.compilePairModules,execute=api.compileModules;
let misses=0,session,hook;
try {
  const counted=fn=>(...args)=>{misses++;if(hook) hook();return fn(...args);};
  api.compilePairModules=counted(clean);
  api.compileModules=counted(execute);
  session=require('./session');
} finally {
  api.compilePairModules=clean;
  api.compileModules=execute;
}
const {createGraphSession,pair,closed}=session;
const build=createGraphSession(pair);
const compare=(rs,fn=clean)=>rs.map(r=>fn(r.entry,r.libraries,pair.target));
let checks=0,refusals=0;
function check(input,count,run=build,fn=clean) {
  misses=0;
  const output=run(input);
  assert.equal(misses,count);
  assert.deepEqual(output,compare(input,fn));
  checks+=input.length;
  return output;
}
function reject(fn,expected) {
  assert.throws(fn,expected);
  refusals++;
}
function fault(code) {return e=>e.detail?.code===code;}
for(const key of Object.keys(pair)) {
  const options={...pair};
  delete options[key];
  reject(()=>createGraphSession(options),/Invalid record/);
  reject(()=>createGraphSession({...pair,[key]:null}),/Unsupported configuration/);
}
for(const options of [{target:'darwin-arm64'},{profile:'inline'},{toolchain:'alternate'},
    {fuel:9999},{abi:'execute64'},{optimization:true},{version:1},{[Symbol()]:1}])
  reject(()=>createGraphSession({...pair,...options}),/configuration|record/);
reject(()=>createGraphSession(pair,{}),/session arguments/);
reject(()=>createGraphSession(new Proxy(pair,{})),/Invalid record/);
const withGetter=(obj,key)=>Object.defineProperty(obj,key,{get(){assert.fail('getter ran');}});
reject(()=>createGraphSession(withGetter({...pair},'abi')),/Data field/);
hook=()=>reject(()=>build(original),/Busy session/);
const first=check(original,8);
hook=null;
for(const item of first) {new Uint8Array(item.object.buffer).fill(0);item.type='wrong';}
check(original.slice().reverse(),0);
check(original,8,createGraphSession(pair));
const other=createGraphSession(closed);
check(original,8,other,execute);
check(original,0);
for(const r of [null,{},[],Array(9).fill(original[0]),new Proxy(original,{})])
  reject(()=>build(r),/Invalid array|ModuleLimit/);
for(const r of [undefined,{abi:'execute'},[arithmetic]]) reject(()=>build(original,r),/session arguments/);
const a=original[0],libs=a.libraries;
for(const rs of [withGetter([a],0),[withGetter({...a},'entry')],[{...a,options:{}}],
  [{...a,libraries:withGetter(libs.slice(),0)}],[{...a,libraries:withGetter(libs.slice(),'flags')}],
  [{...a,libraries:new Proxy(libs,{})}],withGetter([a],'target'),[{...a,libraries:Array(2)}]])
  reject(()=>build(rs),/Invalid array|Invalid record|Data field/);
check(original,0);
const {entry,direct,transitive,all}=sequence(8);
const invalid=[
  ['MissingModule',[score]],['ModuleLimit',[]],['ModuleLimit',Array(17).fill(score)],
  ['DuplicateModule',[...libs,arithmetic]],['UnusedModule',[...libs,'module extra']],
  ['ModuleCycle',[score,arithmetic.replace('module arithmetic','module arithmetic import scoring.score')]],
  ['PrivateExport',[score,arithmetic.replace('export ','')]],
  ['MissingExport',[score,arithmetic.replace('scale','other')]],
  ['UnsupportedGraphFeature',[score,arithmetic+' struct X(n:Int)']],
  ['Type',[score,arithmetic.replace('scale(n:Int)','scale(n:Bool)')]],
  ['Source',[score,arithmetic.padEnd(8193)]],
  ['ModuleLimit',Array.from({length:4},(_,i)=>('module p'+i).padEnd(8192))]
];
for(const [code,libraries] of invalid) {
  reject(()=>build([entry[0],{...a,libraries}]),fault(code));
  check(original,0);
}
reject(()=>build([entry[0],{...a,entry:a.entry.replace('key(0,0)','key(1,0)')}]),/Invalid pair/);
check(original,0);
check(entry,1); // no publication of staged results on failure
check(direct,1);
check(transitive,2);
check(all,8);
check(original,8);
const swapped={...a,libraries:libs.slice().reverse()};
check([swapped],1);
check([a],1);
check([{...a,entry:a.entry+' '}],1);
const dup=check([a,a],1);
dup[0].object.fill(0);
assert.deepEqual(dup[1],compare([a])[0]);
const mutable={...a,libraries:libs.slice()};
check([mutable],0);
mutable.libraries[1]=transitive[0].libraries[1];
check([mutable],1);
mutable.libraries[1]=arithmetic;
check([mutable],1);
const pressure=original.map(({entry,libraries})=>({
  entry:entry.padEnd(8192),libraries:libraries.map(t=>t.padEnd(7900))
}));
check(pressure,8);
check(pressure,6); // first two fit, third exceeds the payload ceiling
for(const abi of [pair,closed]) {
  const rows=cases.filter(c=>c.pair===(abi===pair)).map(request);
  const run=createGraphSession(abi),fn=abi===pair?clean:execute;
  check(rows,rows.length,run,fn);
  check(rows,0,run,fn);
}
console.log(checks,'exact object/type comparisons,',refusals,'refusals, 6/8 pressure misses');
