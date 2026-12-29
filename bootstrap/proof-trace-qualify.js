'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {instrument,K,SOURCE_COMMIT,SOURCE_BLOB}=require('./proof-trace');
const {parseTrace,validate}=require('./proof-trace-validator');
const fixtures=require('./fixtures/proof-trace.json');
function prepare({dir,compilerSource,baseline,baseline2,compile,build,run}){
  const source=compilerSource.toString('latin1');
  const start=()=>process.hrtime.bigint();
  const elapsed=t=>Number(process.hrtime.bigint()-t)/1e6;
  const buildRaw=(tag,raw)=>{
    const bin=path.join(dir,'trace-'+tag+'.bin'),exe=path.join(dir,'trace-'+tag+'.exe');
    fs.writeFileSync(bin,raw);build(bin,exe);return {bin,exe};
  };
  const make=(tag,options)=>{
    const sibling=instrument(source,options);
    const t=start(),raw=compile(baseline,sibling),ms=elapsed(t);
    return {...buildRaw(tag,raw),source:sibling,raw,ms};
  };
  const normal=make('normal-stage2',{});
  const t=start(),self=compile(normal.exe,normal.source),selfMs=elapsed(t);
  assert.deepEqual(self,normal.raw,'normal recorder sibling self-host raw parity');
  const normal3=buildRaw('normal-stage3',self);
  assert.deepEqual(fs.readFileSync(normal.exe),fs.readFileSync(normal3.exe),'normal recorder sibling linked PE parity');
  console.log('Proof trace pinned #86:',SOURCE_COMMIT,SOURCE_BLOB,
    'sibling raw='+self.length,
    'self-source compile ms base/instrumented='+normal.ms.toFixed(1)+'/'+selfMs.toFixed(1));
  let prior=0,normalMs=0,baseMs=0;
  function compare(src,invalid,raw,baseAverageMs){
    const t=start(),r=compile(normal3.exe,src,invalid);normalMs+=elapsed(t);
    assert.deepEqual(r,raw,'instrumented sibling altered prior compile output: '+src.slice(0,100));
    prior++;baseMs+=baseAverageMs;
  }
  function finish(){
    console.log('Proof trace prior raw/rejection parity:',prior+'/'+prior,
      'aggregate compile ms base mean of stages='+baseMs.toFixed(1),
      'instrumented one compile per fixture='+normalMs.toFixed(1),
      '(diagnostic instrumentation, not production performance)');
    const diagnostic=make('diagnostic',{diagnostic:true});
    const totals={events:0,arithmetic:0,guards:0,calls:0,controls:0};
    const active=[],disabled=[];
    for(const [i,f]of fixtures.entries()){
      const raw=compile(baseline,f.source,Boolean(f.invalid));
      const same=compile(normal3.exe,f.source,Boolean(f.invalid));
      assert.deepEqual(same,raw,'trace fixture raw parity '+i);
      const trace=compile(diagnostic.exe,f.source,Boolean(f.invalid));
      if(f.invalid)continue;
      const e=parseTrace(trace,f.source,raw,{expectedMode:f.mode??1});
      if(e){
        const stats=validate(f.source,raw,e);
        for(const k of Object.keys(totals))totals[k]+=stats[k];
        active.push({source:f.source,raw,events:e,trace,proofCase:f.proofCase,fixture:f});
      }else{disabled.push({source:f.source,raw});}
      const exe=buildRaw('case'+i,same).exe;
      const output=run(exe,[],Buffer.from(f.input||'','hex'),f.status);
      assert.equal(output.toString('hex'),f.output,'native trace fixture runtime case '+i);
      if(e){active.at(-1).baselineExe=exe;active.at(-1).baselineOutput=output;}
    }
    assert.ok(active.length>=15);
    console.log('Proof-trace active fixture validation:',active.length,
      'events='+totals.events,'arithmetic='+totals.arithmetic,'guards='+totals.guards,
      'calls='+totals.calls,'controls='+totals.controls);
    // Force actual maximum event arena and max+1. Fallback must not reject
    // source or perturb any emitted byte.
    for(const [writes,literals,want]of [[202,2,1],[201,4,-3]]){
      const src='system limit 0 mut art main()->Int{'+'write(0) '.repeat(writes)+'0 '.repeat(literals)+'return 0}';
      const raw=compile(baseline,src);
      assert.deepEqual(compile(normal3.exe,src),raw,'default event-arena fallback raw parity');
      const e=parseTrace(compile(diagnostic.exe,src),src,raw,{expectedMode:want});
      if(e){assert.equal(e.length,1024);validate(src,raw,e);}
      console.log('Proof-trace full arena case:',want===1?'1024 complete records':'1025 falls back',raw.length);
    }
    const demo=active[0];
    // Bounded test-only output cap variants exercise exact fit as well as
    // single-byte and complete four-byte word-write overlap. The normal
    // code path continues to use the original output buffer after disable.
    for(const [tag,cap,want]of [['fit',demo.raw.length,1],['byte',demo.raw.length-1,-4],['word',29,-4]]){
      const n=make('cap-'+tag,{outputCap:cap});
      const d=make('diag-cap-'+tag,{outputCap:cap,diagnostic:true});
      assert.deepEqual(compile(n.exe,demo.source),demo.raw,'output-cap fallback '+tag);
      const e=parseTrace(compile(d.exe,demo.source),demo.source,demo.raw,{expectedMode:want});
      if(e)validate(demo.source,demo.raw,e);
      console.log('Proof-trace output boundary:',tag,'cap='+cap,'mode='+want,'raw='+demo.raw.length);
    }
    // Mutations are trace records only, never native code and never
    // packaged/executed. The independent validator must reject all.
    const cases=[];
    for(const [kind,field]of [[K.LOCAL,5],[K.GUARD,3],[K.CONTROL_BODY,5],[K.CALL,5],[K.CALL,6]]){
      const f=active.find(x=>x.events.some(e=>e[0]===kind));assert.ok(f);
      const mutated=f.events.map(e=>[...e]);const index=mutated.findIndex(e=>e[0]===kind);
      mutated[index][field]++;
      cases.push([f,mutated,'alter '+kind+'/'+field]);
    }
    for(const kind of ['missing','duplicate','swap','span']){
      const e=demo.events.map(x=>[...x]);
      if(kind==='missing')e.splice(5,1);
      if(kind==='duplicate')e.splice(5,0,[...e[5]]);
      if(kind==='swap')[e[4],e[5]]=[e[5],e[4]];
      if(kind==='span')e[3][1]++;
      cases.push([demo,e,kind]);
    }
    for(const[f,e,kind]of cases)assert.throws(()=>validate(f.source,f.raw,e),'corrupt trace accepted: '+kind);
    assert.throws(()=>parseTrace(demo.trace.subarray(0,-1),demo.source,demo.raw),'truncated trace accepted');
    console.log('Proof-trace malformed event controls:',cases.length+1+'/'+(cases.length+1),'rejected');
    console.log('Proof trace Stage A validation complete.');
    require('./proof-flow-qualify').qualifyLoopProof(active,disabled);
    require('./proof-compact-qualify').qualifyCompaction(active,{dir,baseline2,compile,buildRaw,run});
    const summaryCases=require('./proof-summaries-qualify').qualifySummaries({baseline,baseline2,diagnostic:diagnostic.exe,normal3:normal3.exe,compile,buildRaw,run});
    require('./proof-summaries-compact-qualify').qualifySummaryCompaction(active,summaryCases,{dir,baseline,baseline2,diagnostic:diagnostic.exe,normal3:normal3.exe,compile,buildRaw,run});
  }
  return {compare,finish};
}
module.exports={prepare};
