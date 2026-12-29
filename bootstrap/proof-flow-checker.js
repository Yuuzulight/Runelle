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
function expression(e,memory,mut,claims){
  if(e.kind==='literal')return {normal:true,range:[BigInt(e.value),BigInt(e.value)]};
  if(e.kind==='param')return{normal:true,range:whole()};
  if(e.kind==='local'){
    assert.ok(Object.hasOwn(memory,e.decl),'proof reads absent lexical slot');return{normal:true,range:memory[e.decl]};
  }
  assert.ok(e.kind==='builtin'||e.kind==='call','unknown expression in checker');
  const values=[];
  for(const arg of e.args){const v=expression(arg,memory,mut,claims);if(!v.normal)return{normal:false};values.push(v.range);}
  if(e.kind==='call'){
    // Unknown user art is not a terminal path and does not convey any
    // argument-specific normal-return range. Erase mutable caller facts.
    for(const id of Object.keys(memory))if(mut.has(Number(id)))memory[id]=whole();
    return{normal:true,range:whole()};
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
    const r=expression(node.expr,mem,g.mutable,claims);
    if(!r.normal)return{};
    return {true:edgeState(mem,node.expr,r.range,true),false:edgeState(mem,node.expr,r.range,false)};
  }
  const value=node.kind==='return'?node.expr:node.statement.value;
  const r=expression(value,mem,g.mutable,claims);
  if(!r.normal||node.kind==='return')return{};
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
module.exports={verify};
