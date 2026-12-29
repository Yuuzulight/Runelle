'use strict';
// Independent Stage B certificate checker. It revalidates exact source /
// native bytes / trace, reconstructs CFG edges in forward source order, and
// checks a post-fixpoint by separately evaluating every reachable transfer.
// No solver imports and no native-code emission or patching.
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {validate}=require('./proof-trace-validator');
const LOW=-2147483648n,HIGH=2147483647n;
const whole=()=>[LOW,HIGH];
const hash=x=>createHash('sha256').update(x).digest('hex');
const order=(a,b)=>{const l=JSON.stringify(a),r=JSON.stringify(b);return l<r?-1:l>r?1:0;};
function reconstruct(ir){
  const nodes=new Map(),edges=[],entries=[],mutable=new Set(),declarations=new Set();
  function put(id,record){assert.ok(!nodes.has(id),'duplicate source CFG identity');nodes.set(id,record);}
  function edge(from,to,kind='normal'){edges.push({from,to,kind});}
  const sid=s=>'s'+s.id;
  const first=(block,continuation)=>block.stmts.length?sid(block.stmts[0]):continuation;
  function scan(block,continuation,{outer=false,back=false}={}){
    const exit=outer?continuation:'k'+block.exit;
    if(!outer){put(exit,{kind:'scopeEnd',kills:block.kills});edge(exit,continuation,back?'backward':'normal');}
    for(let i=0;i<block.stmts.length;i++){
      const s=block.stmts[i],id=sid(s),next=i+1<block.stmts.length?sid(block.stmts[i+1]):exit;
      if(s.kind==='if'){
        put(id,{kind:'condition',expr:s.condition});
        edge(id,first(s.first,'k'+s.first.exit),'true');edge(id,first(s.second,'k'+s.second.exit),'false');
        scan(s.first,next);scan(s.second,next);
      }else if(s.kind==='while'){
        put(id,{kind:'condition',expr:s.condition});
        edge(id,first(s.first,'k'+s.first.exit),'true');edge(id,next,'false');
        scan(s.first,id,{back:true});
      }else{
        assert.ok(['decl','set','expr'].includes(s.kind),'unsupported CFG construct');
        if(s.kind==='decl'){assert.ok(!declarations.has(s.id));declarations.add(s.id);if(s.mutable)mutable.add(s.id);}
        put(id,{kind:s.kind,statement:s});edge(id,next);
      }
    }
  }
  for(const art of ir.arts){
    const start='a'+art.id,ret='r'+art.return.id;
    entries.push(start);put(start,{kind:'entry'});put(ret,{kind:'return',expr:art.return.value});
    edge(start,first(art.body,ret));scan(art.body,ret,{outer:true});
  }
  assert.ok(nodes.size<=512,'checker node cap');
  for(const e of edges)assert.ok(nodes.has(e.from)&&nodes.has(e.to),'invalid reconstructed edge');
  return{nodes,edges,entries,mutable,declarations};
}
const clone=s=>Object.fromEntries(Object.entries(s).map(([k,r])=>[k,[r[0],r[1]]]));
const loOf=xs=>xs.reduce((x,y)=>x<y?x:y),hiOf=xs=>xs.reduce((x,y)=>x>y?x:y);
function expression(e,memory,mut,claims,summaries){
  if(e.kind==='literal')return {normal:true,range:[BigInt(e.value),BigInt(e.value)]};
  if(e.kind==='param')return{normal:true,range:whole()};
  if(e.kind==='local'){
    assert.ok(Object.hasOwn(memory,e.decl),'proof reads absent lexical slot');return{normal:true,range:memory[e.decl]};
  }
  assert.ok(e.kind==='builtin'||e.kind==='call','unknown expression in checker');
  const values=[];
  for(const arg of e.args){const v=expression(arg,memory,mut,claims,summaries);if(!v.normal)return{normal:false};values.push(v.range);}
  if(e.kind==='call'){
    // Unknown user art is not a terminal path and does not convey any
    // argument-specific normal-return range. Erase mutable caller facts.
    for(const id of Object.keys(memory))if(mut.has(Number(id)))memory[id]=whole();
    return{normal:true,range:[...(summaries?.get(e.target)||whole())]};
  }
  const op=e.op;
  if(op==='abort')return{normal:false};
  if(op==='read')return{normal:true,range:[-1n,255n]};
  if(op==='band'){
    const nonnegative=values.filter(r=>r[0]>=0n).map(r=>r[1]);
    return{normal:true,range:nonnegative.length?[0n,loOf(nonnegative)]:whole()};
  }
  if(op==='eq'||op==='lt'){
    const [a,b]=values,answers=[];
    for(const x of a)for(const y of b)answers.push(op==='eq'?(x===y?1n:0n):(x<y?1n:0n));
    // Endpoint equality alone cannot rule out interior equality.
    if(op==='eq'&&a[0]<=b[1]&&b[0]<=a[1])answers.push(1n);
    return{normal:true,range:[loOf(answers),hiOf(answers)]};
  }
  if(op==='add'||op==='sub'||op==='mul'){
    // Independent Cartesian endpoint arithmetic (solver uses different
    // bound formulas for add/sub). BigInt cannot overflow during checking.
    const products=[];
    for(const x of values[0])for(const y of values[1])products.push(op==='add'?x+y:op==='sub'?x-y:x*y);
    const low=loOf(products),high=hiOf(products),safe=low>=LOW&&high<=HIGH;
    if(safe&&e.guard?.present)claims.push({guard:e.guard.id,expr:e.id,art:e.art,pc:e.guard.pc,op:e.op,start:e.start,end:e.end});
    return{normal:true,range:safe?[low,high]:whole()};
  }
  assert.ok(['write','get','put','shr'].includes(op),'unknown builtin in checker');
  return{normal:true,range:whole()};
}
function intersect(mem,id,range){
  assert.ok(Object.hasOwn(mem,id),'edge refinement missing local');
  const a=mem[id],lo=hiOf([a[0],range[0]]),hi=loOf([a[1],range[1]]);
  if(lo>hi)return null;
  return{...mem,[id]:[lo,hi]};
}
function edgeState(mem,e,value,truth){
  const lo=value[0],hi=value[1];
  if(truth?lo===0n&&hi===0n:lo>0n||hi<0n)return null;
  if(e.kind==='local'){
    if(!truth)return intersect(mem,e.decl,[0n,0n]);
    const r=mem[e.decl];assert.ok(r);
    if(r[0]>=0n)return intersect(mem,e.decl,[1n,HIGH]);
    if(r[1]<=0n)return intersect(mem,e.decl,[LOW,-1n]);
  }
  if(e.kind==='builtin'&&e.op==='lt'){
    const a=e.args[0],b=e.args[1];
    if(a.kind==='local'&&b.kind==='literal'){
      const v=BigInt(b.value);
      return intersect(mem,a.decl,truth?[LOW,v-1n]:[v,HIGH]);
    }
    if(a.kind==='literal'&&b.kind==='local'){
      const v=BigInt(a.value);
      return intersect(mem,b.decl,truth?[v+1n,HIGH]:[LOW,v]);
    }
  }
  return mem;
}
function execute(node,input,g,claims){
  let mem=clone(input);
  if(node.kind==='entry')return{normal:mem};
  if(node.kind==='scopeEnd'){
    for(const k of node.kills){assert.ok(Object.hasOwn(mem,k.decl),'proof kills absent local');delete mem[k.decl];}
    return{normal:mem};
  }
  if(node.kind==='condition'){
    const r=expression(node.expr,mem,g.mutable,claims,g.summaries);
    if(!r.normal)return{};
    return {true:edgeState(mem,node.expr,r.range,true),false:edgeState(mem,node.expr,r.range,false)};
  }
  const value=node.kind==='return'?node.expr:node.statement.value;
  const r=expression(value,mem,g.mutable,claims,g.summaries);
  if(!r.normal)return{};
  if(node.kind==='return')return{result:r.range};
  if(node.kind==='decl'){
    assert.ok(!Object.hasOwn(mem,node.statement.id),'duplicate live proof slot');mem[node.statement.id]=r.range;
  }else if(node.kind==='set'){
    const id=node.statement.decl;assert.ok(Object.hasOwn(mem,id)&&g.mutable.has(id),'invalid proof assignment');mem[id]=r.range;
  }
  return{normal:mem};
}
function decodeStates(g,certificate){
  assert.ok(certificate.states&&typeof certificate.states==='object'&&!Array.isArray(certificate.states),'invalid certificate states');
  const result=new Map(),keys=Object.keys(certificate.states);assert.ok(keys.length<=512,'state cap');
  assert.deepEqual(keys.sort(),[...g.nodes.keys()].sort(),'certificate state IDs mismatch');
  for(const id of keys){
    const input=certificate.states[id];
    if(input===null){result.set(id,null);continue;}
    assert.ok(input&&typeof input==='object'&&!Array.isArray(input),'invalid state');
    const mem={};
    for(const [k,v]of Object.entries(input)){
      assert.match(k,/^[1-9][0-9]*$/);assert.ok(g.declarations.has(Number(k)),'unknown lexical declaration in state');
      assert.ok(Array.isArray(v)&&v.length===2&&v.every(x=>typeof x==='string'&&x.length<=11&&/^(0|-?[1-9][0-9]*)$/.test(x)),'invalid serialized bound');
      const a=BigInt(v[0]),b=BigInt(v[1]);
      assert.ok(a>=LOW&&a<=b&&b<=HIGH,'invalid interval');
      mem[k]=[a,b];
    }
    assert.ok(Object.keys(mem).length<=16,'too many live locals');result.set(id,mem);
  }
  return result;
}
function included(out,entry,id){
  assert.ok(entry!==null&&entry!==undefined,'missing reachable state '+id);
  assert.deepEqual(Object.keys(out).sort(),Object.keys(entry).sort(),'incompatible live sets at '+id);
  for(const [key,r]of Object.entries(out)){
    const q=entry[key];
    assert.ok(q[0]<=r[0]&&q[1]>=r[1],'not a post-fixpoint at '+id+' declaration '+key);
  }
}
function verify(source,raw,events,certificate){
  assert.ok(events&&certificate?.status==='solved'&&certificate.version===1,'no eligible solved certificate');
  assert.ok(typeof source==='string'&&source.length<=65536&&raw&&raw.length<=262144&&Array.isArray(events)&&events.length<=1024,'checker trace bounds');
  assert.ok(Array.isArray(certificate.candidates)&&certificate.candidates.length<=events.length,'candidate cap');
  assert.ok(Array.isArray(certificate.graph?.nodes)&&certificate.graph.nodes.length<=512&&Array.isArray(certificate.graph.edges)&&certificate.graph.edges.length<=1024&&Array.isArray(certificate.graph.entries)&&certificate.graph.entries.length<=512,'graph cap');
  assert.deepEqual(certificate.identity,{source:hash(source),raw:hash(raw),trace:hash(JSON.stringify(events))},'trace/source/raw identity mismatch');
  const ir=validate(source,raw,events).ir,g=reconstruct(ir);
  const expected={nodes:[...g.nodes.keys()].sort(),edges:[...g.edges].sort(order),entries:[...g.entries].sort()};
  assert.deepEqual(certificate.graph,expected,'CFG mismatch against source/trace');
  const states=decodeStates(g,certificate),work=[],visited=new Set(),claims=[];
  for(const id of g.entries){included({},states.get(id),id);work.push(id);}
  let verifiedEdges=0,verifiedBackedges=0;
  while(work.length){
    const id=work.shift();if(visited.has(id))continue;
    visited.add(id);const input=states.get(id);assert.ok(input,'missing visited state');
    const out=execute(g.nodes.get(id),input,g,claims);
    for(const e of g.edges.filter(x=>x.from===id)){
      const value=e.kind==='true'||e.kind==='false'?out[e.kind]:out.normal;
      if(!value)continue; // No normal flow, e.g. explicit abort.
      included(value,states.get(e.to),e.to);verifiedEdges++;if(e.kind==='backward')verifiedBackedges++;
      if(!visited.has(e.to))work.push(e.to);
    }
  }
  for(const [id,s]of states)if(s!==null)assert.ok(visited.has(id),'spurious disconnected proof state '+id);
  claims.sort((a,b)=>a.guard-b.guard);
  assert.equal(new Set(claims.map(x=>x.guard)).size,claims.length,'duplicate verified guard');
  assert.deepEqual(certificate.candidates,claims,'candidate list differs from independently proved retained guards');
  return{nodes:visited.size,edges:verifiedEdges,backedges:verifiedBackedges,candidates:claims.length};
}
// Independent v2 checker derives prior summaries from verified CFG
// post-fixpoints, never consumes a claimed interval as an assumption.
// Keep verify() v1-only; Stage C cannot accept these new certificates.
function verifySummaries(source,raw,events,cert,anchor){
  require('./proof-native-anchor').checkAnchor(anchor,source,raw,events);
  assert.ok(cert?.status==='solved'&&cert.version===2,'no solved summary certificate');
  assert.ok(typeof source==='string'&&source.length<=65536&&raw&&raw.length<=262144&&Array.isArray(events)&&events.length<=1024,'summary trace bounds');
  assert.deepEqual(cert.identity,{source:hash(source),raw:hash(raw),trace:hash(JSON.stringify(events))},'exact summary identity');
  const ir=validate(source,raw,events).ir;
  assert.ok(ir.arts.length<=32&&Array.isArray(cert.arts)&&cert.arts.length===ir.arts.length,'art cap / certificate topology');
  assert.ok(Array.isArray(cert.candidates)&&cert.candidates.length<=events.length,'candidate cap');
  const complete=new Map(),claims=[];let nodes=0,verifiedEdges=0,verifiedBackedges=0,reachable=0;
  for(let i=0;i<ir.arts.length;i++){
    const a=ir.arts[i],p=cert.arts[i],g=reconstruct({arts:[a]});g.summaries=complete;
    nodes+=g.nodes.size;assert.ok(nodes<=512,'summary graph cap');
    const pc=a.name==='!root'?events[a.id-1][3]:events[a.id-1][6];
    assert.equal(p.art,a.id,'ordered exact art identity');assert.equal(p.pc,pc,'actual art entry PC');
    const graph={nodes:[...g.nodes.keys()].sort(),edges:[...g.edges].sort(order),entries:[...g.entries].sort()};
    assert.ok(Array.isArray(p.graph?.nodes)&&p.graph.nodes.length<=512&&Array.isArray(p.graph.edges)&&p.graph.edges.length<=1024&&Array.isArray(p.graph.entries)&&p.graph.entries.length<=512,'summary topology cap');
    assert.ok(Array.isArray(p.result)&&p.result.length===2&&p.result.every(v=>typeof v==='string'&&v.length<=11),'summary bound shape');
    assert.deepEqual(p.graph,graph,'summary CFG topology');
    const states=decodeStates(g,p),work=[],seen=new Set(),results=[];
    for(const e of g.entries){included({},states.get(e),e);work.push(e);}
    while(work.length){
      const id=work.shift();if(seen.has(id))continue;seen.add(id);reachable++;
      const input=states.get(id);assert.ok(input,'summary missing reachable input');
      const out=execute(g.nodes.get(id),input,g,claims);
      if(out.result)results.push(out.result);
      for(const e of g.edges.filter(x=>x.from===id)){
        const result=e.kind==='true'||e.kind==='false'?out[e.kind]:out.normal;
        if(!result)continue;
        included(result,states.get(e.to),e.to);verifiedEdges++;if(e.kind==='backward')verifiedBackedges++;
        if(!seen.has(e.to))work.push(e.to);
      }
    }
    for(const [id,s]of states)if(s!==null)assert.ok(seen.has(id),'summary spurious disconnected state');
    // Walk the independent source/trace IR, not claimed call graph.
    const stack=[a.body,a.return],called=new Set();
    while(stack.length){
      const x=stack.pop();if(!x||typeof x!=='object')continue;
      if(x.kind==='call')called.add(x.target);
      stack.push(...Object.values(x));
    }
    for(const id of called)assert.ok(id===a.id||complete.has(id),'nonprior/cyclic call summary');
    const result=called.has(a.id)||!results.length?whole():
      [loOf(results.map(x=>x[0])),hiOf(results.map(x=>x[1]))];
    assert.deepEqual(p.result,result.map(String),'forged art normal-return summary');
    if(a.name!=='!root')complete.set(a.id,result);
  }
  claims.sort((a,b)=>a.guard-b.guard);
  assert.equal(new Set(claims.map(x=>x.guard)).size,claims.length,'duplicate verified summary guard');
  assert.deepEqual(cert.candidates,claims,'independently proved summary candidate list');
  return {arts:ir.arts.length,nodes:reachable,edges:verifiedEdges,backedges:verifiedBackedges,candidates:claims.length};
}
module.exports={verify,verifySummaries};
