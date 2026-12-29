'use strict';
const assert=require('node:assert/strict');
const {SOURCE_BLOB}=require('./proof-trace');
const {parseTrace,validate}=require('./proof-trace-validator');
const {createAnchor}=require('./proof-native-anchor');
const {solve,solveSummaries}=require('./proof-flow');
const {verify,verifySummaries}=require('./proof-flow-checker');
const fixtures=require('./fixtures/proof-summaries.json');
const clone=x=>JSON.parse(JSON.stringify(x));
const TOP=['-2147483648','2147483647'];
function qualifySummaries({baseline,baseline2,diagnostic,normal3,compile,buildRaw,run}){
  const cases=new Map();let candidates=0,edges=0,backedges=0;
  for(const f of fixtures){
    const raw=compile(baseline,f.source),raw2=compile(baseline2,f.source);
    assert.deepEqual(raw,raw2,'exact pinned compiler stage2/3 proof source');
    assert.deepEqual(compile(normal3,f.source),raw,'untouched sibling output');
    const events=parseTrace(compile(diagnostic,f.source),f.source,raw);
    const ir=validate(f.source,raw,events).ir;
    const anchor=createAnchor(SOURCE_BLOB,f.source,raw2,raw,events);
    const v1=solve(f.source,raw,events);
    verify(f.source,raw,events,v1);
    const cert=solveSummaries(f.source,raw,events);
    assert.equal(cert.status,'solved',cert.reason);
    const proof=verifySummaries(f.source,raw,events,cert,anchor);
    assert.deepEqual(solveSummaries(f.source,raw2,events),cert,'offline summary certificate determinism');
    assert.throws(()=>verify(f.source,raw,events,cert),'Stage C v1 checker must reject v2');
    // Execute ONLY the independently compiled unchanged baseline. A v2
    // certificate is proof-only and is not accepted by compaction API.
    const exe=buildRaw('summary-'+f.name,raw).exe;
    const out=run(exe,[],Buffer.from(f.input,'hex'),f.status);
    assert.equal(out.toString('hex'),f.output,'unchanged native summary fixture '+f.name);
    cases.set(f.name,{...f,raw,raw2,events,cert,anchor,ir,v1,baselineExe:exe,baselineOutput:out});
    candidates+=proof.candidates;edges+=proof.edges;backedges+=proof.backedges;
  }
  const need=n=>{assert.ok(cases.has(n));return cases.get(n)};
  const bounds=n=>need(n).cert.arts.map(a=>a.result);
  const loop=need('loop-returns');
  assert.deepEqual(bounds('loop-returns').slice(0,2),[['0','255'],['0','65535']]);
  assert.deepEqual(loop.cert.candidates.map(x=>loop.source.slice(x.start,x.end).trim()),
    ['mul(acc,31)','add(mul(acc,31),17)','sub(n,1)']);
  assert.ok(loop.cert.candidates.every(x=>x.start>loop.source.indexOf('while')));
  assert.equal(loop.v1.candidates.length,0,'v1 does not assume art ranges');
  assert.deepEqual(bounds('normal-join')[0],['10','20']);
  for(const n of ['param-unknown','self-recursive','terminal-art','fault-in-return'])
    assert.deepEqual(bounds(n)[0],TOP,n+' retains full uncertainty');
  assert.deepEqual(bounds('call-invalidation')[0],['0','255']);
  assert.equal(need('call-invalidation').cert.candidates.length,0,'do not preserve caller mutable range across call');
  assert.deepEqual(bounds('same-local-spelling').slice(0,2),[['3','3'],['5','5']]);
  const distinct=need('same-local-spelling').cert.arts;
  assert.notEqual(distinct[0].art,distinct[1].art);assert.notEqual(distinct[0].pc,distinct[1].pc);
  for(const opts of [{maxArts:1},{maxNodes:1},{maxTransfers:1}]){
    const result=solveSummaries(loop.source,loop.raw,loop.events,opts);
    assert.deepEqual(result.candidates,[]);assert.equal(result.status,'fallback');
    assert.throws(()=>verifySummaries(loop.source,loop.raw,loop.events,result,loop.anchor));
  }
  assert.equal(solveSummaries(loop.source,loop.raw,null).status,'fallback');
  const rejected=[];
  function bad(f,name,mutate){
    const bad=clone(f.cert);mutate(bad);
    assert.throws(()=>verifySummaries(f.source,f.raw,f.events,bad,f.anchor),name);rejected.push(name);
  }
  bad(loop,'too-narrow return',c=>{c.arts[0].result=['0','254']});
  bad(loop,'forged call-target PC',c=>{c.arts[0].pc++});
  bad(loop,'future/cyclic art identity',c=>{c.arts[0].art=c.arts[1].art});
  bad(loop,'reordered arts',c=>{[c.arts[0],c.arts[1]]=[c.arts[1],c.arts[0]]});
  bad(loop,'missing art',c=>{c.arts.shift()});
  bad(loop,'duplicate art',c=>{c.arts.push(clone(c.arts[0]))});
  bad(loop,'omitted reachable normal return',c=>{const k=c.arts[0].graph.nodes.find(k=>k.startsWith('r'));c.arts[0].states[k]=null});
  bad(loop,'missing normal backedge',c=>{const a=c.arts[2];a.graph.edges=a.graph.edges.filter(e=>e.kind!=='backward')});
  bad(loop,'missing guard',c=>{c.candidates.pop()});
  bad(loop,'forged guard',c=>{c.candidates[0].pc++});
  bad(need('self-recursive'),'invented recursive bound',c=>{c.arts[0].result=['1','1']});
  bad(need('terminal-art'),'invented terminal bound',c=>{c.arts[0].result=['1','1']});
  bad(need('param-unknown'),'argument-specific bound',c=>{c.arts[0].result=['3','3']});
  assert.throws(()=>verifySummaries(loop.source,loop.raw,loop.events,loop.cert,null));rejected.push('missing native anchor');
  const forgedEvents=loop.events.map(e=>[...e]);const e=forgedEvents.find(e=>e[0]===24);
  assert.ok(e,'fixture has call event');e[6]++;
  assert.throws(()=>verifySummaries(loop.source,loop.raw,forgedEvents,loop.cert,loop.anchor));rejected.push('wrong captured call event');
  const fakeRaw=Buffer.from(loop.raw);fakeRaw[0]^=1;
  assert.throws(()=>verifySummaries(loop.source,fakeRaw,loop.events,loop.cert,loop.anchor));rejected.push('wrong captured raw');
  const otherSource=loop.source+' ';
  assert.throws(()=>verifySummaries(otherSource,loop.raw,loop.events,loop.cert,loop.anchor));rejected.push('wrong captured source');
  console.log('Offline normal-return proof v2:',fixtures.length+'/'+fixtures.length,'candidate retained guards='+candidates,
    'verified edges='+edges,'verified backedges='+backedges,'unchanged native runtime and stage2/3 raw parity');
  console.log('Summary proof generic checksum: 3 retained hot guards eligible, params/self-recursive/terminal unknown and caller mut invalidation unchanged');
  console.log('Summary proof inert controls:',rejected.length+'/'+rejected.length,'rejected; caps and disabled trace no eligibility; v1 rejects all v2 certificates');
  console.log('Summary proof diagnostic only: no new candidate execution, byte compaction, production emitter change or timings.');
  return cases;
}
module.exports={qualifySummaries};
