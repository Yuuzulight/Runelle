'use strict';
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {validate}=require('./proof-trace-validator');
const {solve}=require('./proof-flow');
const {verify}=require('./proof-flow-checker');
const hash=x=>createHash('sha256').update(x).digest('hex');
const clone=x=>JSON.parse(JSON.stringify(x));
function qualifyLoopProof(active,disabled){
  const byName=new Map(),records=[];
  let nodes=0,edges=0,backedges=0,candidates=0,widenings=0;
  for(const f of active){
    const cert=solve(f.source,f.raw,f.events);
    assert.equal(cert.status,'solved',cert.reason);
    const proof=verify(f.source,f.raw,f.events,cert);
    nodes+=proof.nodes;edges+=proof.edges;backedges+=proof.backedges;candidates+=proof.candidates;widenings+=cert.widenings;
    const result={...f,cert,proof};records.push(result);if(f.proofCase)byName.set(f.proofCase,result);
  }
  const need=n=>{const r=byName.get(n);assert.ok(r,'missing proof case '+n);return r;};
  const checksum=need('checksum');
  assert.deepEqual(checksum.cert.candidates.map(x=>x.op).sort(),['add','mul','sub'],'generic checksum induction candidates');
  assert.equal(checksum.proof.backedges,1,'checksum every normal backedge');
  assert.ok(checksum.cert.candidates.every(x=>x.start>checksum.source.indexOf('while')),'checksum loop arithmetic only');
  // Later arithmetic overflow in both signs must remain guarded; only the
  // independently bounded loop decrement may become a proof candidate.
  for(const n of ['later-max','later-min']){
    const x=need(n);
    assert.equal(x.cert.candidates.length,1,n);
    assert.equal(x.source.slice(x.cert.candidates[0].start,x.cert.candidates[0].end).trim(),'sub(n,1)',n);
  }
  assert.equal(need('unknown-call').cert.candidates.length,0,'unknown call cannot preserve mutable induction facts');
  const unknown=need('unknown-get');
  assert.ok(unknown.cert.candidates.every(x=>unknown.source.slice(x.start,x.end).trim()==='sub(n,1)'),'unknown get and checksum result remain checked');
  assert.equal(need('zero-loop').proof.backedges,0,'zero loop has no reachable backedge');
  assert.equal(need('zero-unreachable').proof.backedges,0,'zero-entry unreachable body');
  assert.equal(need('zero-unreachable').cert.candidates.length,0,'do not claim a guard in unreachable loop body');
  assert.equal(need('abort-loop').proof.backedges,0,'explicit abort has no normal backedge');
  assert.equal(need('abort-loop').cert.candidates.length,0,'terminal body no eligibility');
  assert.ok(need('multiple').proof.backedges>=2&&need('nested').proof.backedges>=2,'multiple and nested backedges checked');
  // Resource caps are eligibility fallbacks, not source/compile failures.
  for(const options of [{maxNodes:1},{maxTransfers:1}]){
    const r=solve(checksum.source,checksum.raw,checksum.events,options);
    assert.equal(r.status,'fallback');assert.deepEqual(r.candidates,[]);
    assert.throws(()=>verify(checksum.source,checksum.raw,checksum.events,r),'fallback accepted as certificate');
  }
  for(const f of disabled){
    const r=solve(f.source,f.raw,null);assert.equal(r.status,'fallback');assert.deepEqual(r.candidates,[]);
    assert.throws(()=>verify(f.source,f.raw,null,r),'disabled trace accepted');
  }
  const b=need('backedge-constant');
  const widened=solve(b.source,b.raw,b.events,{widenAfter:0});
  assert.equal(widened.status,'solved');assert.ok(widened.widenings>0,'forced widening not exercised');
  verify(b.source,b.raw,b.events,widened);
  assert.ok(widened.candidates.every(x=>b.source.slice(x.start,x.end).trim()==='sub(n,1)'),'widening must discard unsafe optimism');
  // Mutate certificates/trace inertly. No altered native bytes are ever
  // packaged or executed. Independent checker must reject stale topology,
  // optimistic/incomplete reachable states and incorrect guard identity.
  const rejects=[];
  function bad(f,label,mutate){
    const cert=clone(f.cert);mutate(cert);
    assert.throws(()=>verify(f.source,f.raw,f.events,cert),label+' accepted');
    rejects.push(label);
  }
  bad(checksum,'missing initial state',c=>{c.states[c.graph.entries[0]]=null;});
  bad(checksum,'missing backedge',c=>{c.graph.edges=c.graph.edges.filter(e=>e.kind!=='backward');});
  bad(checksum,'missing reachable loop latch state',c=>{const e=c.graph.edges.find(x=>x.kind==='backward');c.states[e.from]=null;});
  bad(b,'optimistic loop invariant',c=>{
    const loop=c.graph.edges.find(x=>x.kind==='backward').to;
    const art=validate(b.source,b.raw,b.events).ir.arts[0];
    const acc=art.body.stmts.find(s=>s.kind==='decl'&&s.value.kind==='literal'&&s.value.value===1);
    assert.ok(acc);c.states[loop][acc.id]=['1','1']; // includes initial, excludes a normal backedge
  });
  bad(checksum,'candidate guard ID',c=>{c.candidates[0].guard++;});
  bad(checksum,'candidate native PC',c=>{c.candidates[0].pc++;});
  bad(checksum,'candidate op',c=>{c.candidates[0].op='sub';});
  bad(checksum,'candidate source span',c=>{c.candidates[0].start++;});
  bad(checksum,'duplicate candidate',c=>{c.candidates.push(clone(c.candidates[0]));});
  bad(checksum,'missing candidate',c=>{c.candidates.pop();});
  bad(checksum,'stale source identity',c=>{c.identity.source='00';});
  bad(checksum,'invalid signed bound',c=>{
    const id=c.graph.edges.find(x=>x.kind==='backward').to;
    const k=Object.keys(c.states[id])[0];c.states[id][k]=['-2147483649','0'];
  });
  const badTrace=checksum.events.map(e=>[...e]);const local=badTrace.find(e=>e[0]===5);local[5]++;
  const forged=clone(checksum.cert);forged.identity.trace=hash(JSON.stringify(badTrace));
  assert.throws(()=>verify(checksum.source,checksum.raw,badTrace,forged),'forged trace digest accepted');rejects.push('forged trace');
  const raw=Buffer.from(checksum.raw),guard=checksum.cert.candidates[0].pc;
  assert.equal(raw.subarray(guard,guard+2).toString('hex'),'0f80');
  raw.writeInt32LE(0,guard+2);
  const forgedRaw=clone(checksum.cert);forgedRaw.identity.raw=hash(raw);
  assert.throws(()=>verify(checksum.source,raw,checksum.events,forgedRaw),'forged raw guard target accepted');rejects.push('forged raw');
  const fall=solve(checksum.source,checksum.raw,null);fall.candidates=[clone(checksum.cert.candidates[0])];
  assert.throws(()=>verify(checksum.source,checksum.raw,null,fall),'fallback with stale candidate accepted');rejects.push('fallback claims');
  console.log('Offline loop proof Stage B:',records.length+'/'+records.length,
    'reachable nodes='+nodes,'normal edges='+edges,'verified backedges='+backedges,
    'eligible retained guards='+candidates,'widenings='+widenings);
  console.log('Generic checksum: independently verified',checksum.proof.candidates,
    'eligible retained loop guards; later signed MAX/MIN and unknown calls remain checked');
  console.log('Offline proof malformed/cap controls:',rejects.length+'/'+rejects.length,
    'rejected; separate forced widening verified');
  console.log('Stage B only; source and emitted native bytes unchanged, no check removal or timing.');
}
module.exports={qualifyLoopProof};
