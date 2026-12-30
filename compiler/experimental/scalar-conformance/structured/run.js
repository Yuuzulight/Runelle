'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {join} = require('node:path');
const {spawnSync,execFileSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const {examples,observe} = require('./examples');
const {snapshot} = require('./snapshot');
const {profiles,budgets:ranges} = require('../manifest');

assert.equal(process.platform+'-'+process.arch,'linux-x64','Requires Linux x64');
const args = process.argv.slice(2);
const key = args[0]==='--local-match' ? 'match' : args[0]==='--local-forms' ? 'forms' : 'repeats';
const profile = profiles[key];
if (key!=='repeats') assert.equal(args.shift(),profile.flag);
const extended = args[0]==='--extended';
assert.deepEqual(args,extended?['--extended']:[]);
const mode = extended?'extended':'quick';
const rows = {forms:require('./forms').forms,match:require('./matches').matches,repeats:examples}[key](extended);
const budgets = ranges[mode].flatMap(([start,end])=>Array.from({length:end-start+1},(_,i)=>start+i));
const stats = {sources:rows.length,cli:0,unsupported:0,refusals:0,builds:0,typed:0,linux:0,wasm:0};
const hash = x => createHash('sha256').update(x).digest('hex');
const raw = value => ({Overflow:2147483648n,Division:2147483649n,Limit:2147483650n})[value] ?? BigInt(value);
function actual(fn) {
  try { return fn(); }
  catch (e) { if (!e.detail?.code) throw e; return e.detail.code; }
}
function command(root,args,input,status) {
  const r = spawnSync(process.execPath,args,{cwd:root,input,timeout:10000,
    env:{PATH:'/usr/bin:/bin',LC_ALL:'C'}});
  if (r.error) throw r.error;
  assert.equal(r.status,status,args[0]+' '+r.stderr);
  if (!status) assert.equal(r.stderr.length,0);
  return r;
}
function compiler(root,dir,target,row,opt) {
  const args = ['compiler/experimental/'+dir+'/source.js',target,profile.flag];
  if (opt) args.push('--optimize');
  const r = command(root,args,row.source,row.unsupported?1:0);
  if (row.unsupported) {
    assert.equal(r.stdout.length,0);
    assert.equal(r.stderr.toString().trim(),row.unsupported);
    stats.refusals++;
  }
  return r.stdout;
}
// Same fixed two-word Linux ABI as #258 linux-proof.js. No input or imports
// from a supplied object. Only the generated and checked compiler output.
const probe = `
#include <stdint.h>
#include <stdio.h>
typedef struct { int64_t result; uint64_t remaining; } observation;
extern observation runelle_slots(uint32_t);
int main(void) {
  for (uint32_t budget=0; budget<=10000; ++budget) {
    ${extended?'':'if (budget>250 && budget!=5000 && budget<9998) continue;'}
    observation o=runelle_slots(budget);
    if (fwrite(&o,sizeof o,1,stdout)!=1) return 1;
  }
  return 0;
}
`;
function linux(cwd,slots) {
  const run = (cmd,args,input) => execFileSync(cmd,args,{input,cwd,timeout:10000,
    env:{PATH:'/usr/bin:/bin',LC_ALL:'C',TMPDIR:cwd}});
  const read = f => fs.readFileSync(join(cwd,f));
  const {assembly} = require(join(slots,'linux-assembly'));
  const {validate} = require(join(slots,'linux-object-check'));
  run('/usr/bin/cc',['-std=c11','-Wall','-Werror','-O2','-x','c','-c','-','-o','host.o'],probe);
  return (mod,object) => {
    run('/usr/bin/as',['--64','-o','ref.o'],assembly(mod,true));
    assert.match(run('/usr/bin/readelf',['-r','ref.o']).toString(),/There are no relocations/);
    run('/usr/bin/objcopy',['-O','binary','-j','.text','ref.o','code']);
    const code = read('code');
    validate(object,code);
    fs.writeFileSync(join(cwd,'slots.o'),object);
    assert.match(run('/usr/bin/readelf',['-r','slots.o']).toString(),/There are no relocations/);
    // Match section alignment and remove symbol-name differences for
    // a complete stripped link comparison against the independent object.
    run('/usr/bin/objcopy',['--set-section-alignment','.text=16','ref.o','check.o']);
    function stripped(obj) {
      run('/usr/bin/cc',['host.o',obj,'-Wl,-s,--build-id=none,-z,noexecstack,--fatal-warnings','-o','check']);
      return read('check');
    }
    assert(stripped('check.o').equals(stripped('slots.o')));
    run('/usr/bin/cc',['host.o','slots.o','-Wl,-z,noexecstack,--fatal-warnings','-o','probe']);
    const exe = read('probe');
    const info = run('/usr/bin/readelf',['-WSs','probe']).toString();
    const f = info.match(/^\s*\d+:\s+([0-9a-f]+)\s+(\d+)\s+FUNC\s+GLOBAL\s+DEFAULT\s+(\d+)\s+runelle_slots$/m);
    const s = info.match(/^\s*\[\s*(\d+)\]\s+\.text\s+PROGBITS\s+(\w+)\s+(\w+)\s+(\w+)\s+\w+\s+AX\s/m);
    assert(f && s && f[3]===s[1] && Number(f[2])===code.length);
    const delta = parseInt(f[1],16)-parseInt(s[2],16);
    assert(delta>=0 && delta+code.length<=parseInt(s[4],16));
    const at = parseInt(s[3],16)+delta;
    assert(exe.subarray(at,at+code.length).equals(code));
    assert(read('probe').equals(exe));
    const records = run('./probe',[]);
    assert.equal(records.length,16*budgets.length);
    return records;
  };
}

function main(cwd) {
  const root = snapshot(cwd,key);
  const slots = join(root,'compiler/experimental/typed-slots');
  const {run} = require(join(root,'runelle/pure'));
  const {fromScalarIR} = require(join(root,'ir/schema'));
  const {lower} = require(join(root,'compiler/scalar'));
  const {optimizeModule} = require(join(root,'ir/optimizer'));
  const {evaluateModule} = require(join(root,'ir/evaluator'));
  const sourceAPI = require(join(slots,'source'));
  const wasmAPI = require(join(slots,'../typed-wasm'));
  const local = key==='repeats' ? {} : require(join(slots,'local-form'));
  const [compileLinux,wasmProfile,toIR] = {
    repeats:[sourceAPI.compilePairSource,wasmAPI.twoRepeats,s=>fromScalarIR(lower(s))],
    forms:[sourceAPI.compileLocalSource,wasmAPI.localForms,local.lowerLocal],
    match:[sourceAPI.compileMatchSource,wasmAPI.localMatch,local.lowerMatch]
  }[key];
  const target = 'wasm32-unknown-unknown';
  const builds = [], receipts = [];
  for (const row of rows) {
    const [want] = observe(row,10000);
    const result = actual(()=>run(row.source));
    assert.equal(raw(result),want,row.id);
    if (typeof result!=='string') assert.equal(typeof result,row.type==='Bool'?'boolean':'number');
    const file = join(cwd,'case.runelle');
    fs.writeFileSync(file,row.source);
    const cmd = row.source.startsWith('system')?'invoke':'run';
    const cli = command(root,['cli.js',cmd,file,'--format=json'],undefined,typeof result==='string'?1:0);
    const reply = JSON.parse(cli.stdout);
    assert.equal(reply.ok?reply.result:reply.diagnostic.code,result,row.id);
    stats.cli++;
    receipts.push([row.id,hash(row.source),row.type,row.visits,String(row.result),row.unsupported]);
    if (row.unsupported) stats.unsupported++;
    const original = row.unsupported ? null : toIR(row.source);
    for (const opt of [false,true]) {
      // Quick mode samples both real builders. Extended checks every CLI.
      const stdin = extended || row===rows[0] || row.unsupported;
      const obj = stdin && compiler(root,'typed-slots','linux-x64',row,opt);
      const wasm = stdin && compiler(root,'typed-wasm',target,row,opt);
      if (row.unsupported) continue;
      const {object,type} = compileLinux(row.source,'linux-x64',opt);
      const {bytes,type:wasmType} = wasmProfile.compileSource(row.source,target,opt);
      assert.equal(type,row.type);
      assert.equal(wasmType,type);
      if (stdin) { assert.deepEqual(obj,object); assert.deepEqual(wasm,bytes); }
      const mod = opt ? optimizeModule(original).module : original;
      receipts.push([opt,hash(object),hash(bytes)]);
      builds.push({row,mod,object:stdin?obj:object,bytes:stdin?wasm:bytes,opt});
    }
  }
  const digest = hash(JSON.stringify(receipts));
  assert.equal(digest,profile[mode].digest,'Review source, outcome and artifact drift');
  const native = linux(cwd,slots);
  for (const {row,mod,object,bytes,opt} of builds) {
    const label = row.id+' optimized='+opt;
    const module = new WebAssembly.Module(bytes);
    assert.deepEqual(WebAssembly.Module.imports(module),[]);
    assert.deepEqual(WebAssembly.Module.exports(module).map(e=>e.name),['execute','observe']);
    const api = new WebAssembly.Instance(module).exports;
    const records = native(mod,object);
    const samples = new Set([0,1,2,5000,9998,9999,10000,row.visits-1,row.visits,row.visits+1]);
    for (const n of [row.visits-1,row.visits,row.visits+1])
      if (n<=10000) assert(budgets.includes(n),label);
    if (extended) for (let i=0;i<=Math.min(row.visits,250);i++) samples.add(i);
    for (const [index,fuel] of budgets.entries()) {
      const [value,left] = observe(row,fuel);
      const where = label+' fuel='+fuel;
      assert.equal(records.readBigInt64LE(16*index),value,where);
      assert.equal(records.readBigUInt64LE(16*index+8),BigInt(left),where);
      stats.linux++;
      assert.equal(api.observe(fuel),(value<<16n)|BigInt(left),where);
      stats.wasm++;
      if (samples.has(fuel)) {
        const t = evaluateModule(mod,{fuel});
        assert.equal(raw(t.ok?t.value:t.fault),value,where);
        assert.equal(t.fuelRemaining,left,where);
        stats.typed++;
      }
    }
    assert.equal(api.execute(),observe(row,10000)[0],label);
    stats.builds++;
  }
  assert.deepEqual({digest,...stats},profile[mode]);
  console.log(JSON.stringify({digest,...stats}));
}
const cwd = fs.mkdtempSync('/tmp/runelle-structured-');
try { main(cwd); } finally { fs.rmSync(cwd,{recursive:true,force:true}); }
