'use strict';
// Stage B: offline, proof-only interval candidate solver. No code emitter
// or patching API. Every result is checked against the validated trace by
// proof-flow-checker.js before qualification may report eligibility.
const {createHash}=require('node:crypto');
const assert=require('node:assert/strict');
const {validate}=require('./proof-trace-validator');
const MIN=-2147483648n,MAX=2147483647n;
const full=()=>[MIN,MAX];
const lower=(a,b)=>a<b?a:b,upper=(a,b)=>a>b?a:b;
const copy=s=>new Map([...s].map(([id,r])=>[id,[...r]]));
const digest=(x)=>createHash('sha256').update(x).digest('hex');
const bind=(source,raw,events)=>({source:digest(source),raw:digest(raw),trace:digest(JSON.stringify(events))});
function fallback(reason){return{status:'fallback',reason,candidates:[]};}
function graph(IR){
  const nodes=new Map(),edges=[],entries=[],mut=new Set();
  const node=(id,kind,info={})=>{assert.ok(!nodes.has(id),'duplicate CFG semantic node '+id);nodes.set(id,{id,kind,...info});return id};
  const link=(from,to,kind='normal')=>edges.push({from,to,kind});
  function build(body,next,edgeKind='normal',top=false){
    let tail=next;
    if(!top){
      tail=node('k'+body.exit,'kill',{kills:body.kills.map(k=>k.decl)});link(tail,next,edgeKind);
    }
    for(const s of [...body.stmts].reverse()){
      const id='s'+s.id;
      if(s.kind==='decl'||s.kind==='set'||s.kind==='expr'){
        if(s.kind==='decl'&&s.mutable)mut.add(s.id);
        node(id,s.kind,{statement:s});link(id,tail);
      }else if(s.kind==='if'){
        node(id,'branch',{condition:s.condition,loop:false});
        link(id,build(s.first,tail),'true');link(id,build(s.second,tail),'false');
      }else if(s.kind==='while'){
        node(id,'branch',{condition:s.condition,loop:true});
        link(id,build(s.first,id,'backward'),'true');link(id,tail,'false');
      }else throw Error('unsupported statement '+s.kind);
      tail=id;
    }
    return tail;
  }
  for(const a of IR.arts){
    const entry=node('a'+a.id,'entry'),ret=node('r'+a.return.id,'return',{value:a.return.value});
    link(entry,build(a.body,ret,'normal',true));entries.push(entry);
  }
  return{nodes,edges,entries,mut};
}
function canonicalGraph(g){
  return {nodes:[...g.nodes.keys()].sort(),
    edges:[...g.edges].sort((a,b)=>JSON.stringify(a)<JSON.stringify(b)?-1:JSON.stringify(a)>JSON.stringify(b)?1:0),
    entries:[...g.entries].sort()};
}
function expression(e,st,mut,claims,summaries){
  if(e.kind==='literal')return{st,b:[BigInt(e.value),BigInt(e.value)]};
  if(e.kind==='param')return{st,b:full()};
  if(e.kind==='local'){assert.ok(st.has(e.decl),'unknown lexical state');return{st,b:[...st.get(e.decl)]};}
  assert.ok(e.kind==='call'||e.kind==='builtin','unsupported proof expression');
  const bs=[];
  for(const a of e.args){
    const r=expression(a,st,mut,claims,summaries);
    if(!r.st)return{st:null,b:full()};
    st=r.st;bs.push(r.b);
  }
  if(e.kind==='call'){for(const id of st.keys())if(mut.has(id))st.set(id,full());return{st,b:[...(summaries?.get(e.target)||full())]};}
  const [a,b]=bs,op=e.op;
  if(op==='abort')return{st:null,b:full()};
  if(op==='read')return{st,b:[-1n,255n]};
  if(op==='band'){
    let hi=MAX;if(a[0]>=0n)hi=lower(hi,a[1]);if(b[0]>=0n)hi=lower(hi,b[1]);
    return{st,b:a[0]>=0n||b[0]>=0n?[0n,hi]:full()};
  }
  if(op==='lt')return{st,b:a[1]<b[0]?[1n,1n]:a[0]>=b[1]?[0n,0n]:[0n,1n]};
  if(op==='eq')return{st,b:a[0]===a[1]&&b[0]===b[1]&&a[0]===b[0]?[1n,1n]:a[1]<b[0]||b[1]<a[0]?[0n,0n]:[0n,1n]};
  if(['add','sub','mul'].includes(op)){
    let lo,hi;
    if(op==='add'){lo=a[0]+b[0];hi=a[1]+b[1];}
    else if(op==='sub'){lo=a[0]-b[1];hi=a[1]-b[0];}
    else{const p=[a[0]*b[0],a[0]*b[1],a[1]*b[0],a[1]*b[1]];lo=p.reduce(lower);hi=p.reduce(upper);}
    const safe=lo>=MIN&&hi<=MAX;
    if(safe&&claims&&e.guard?.present)claims.push({guard:e.guard.id,expr:e.id,art:e.art,pc:e.guard.pc,op,start:e.start,end:e.end});
    return{st,b:safe?[lo,hi]:full()};
  }
  assert.ok(['get','put','write','shr'].includes(op),'unsupported builtin '+op);
  return{st,b:full()};
}
function narrow(st,e,b,truth){
  if(truth&&b[0]===0n&&b[1]===0n)return null;
  if(!truth&&(b[0]>0n||b[1]<0n))return null;
  const r=copy(st);
  function clamp(id,l,h){assert.ok(r.has(id),'refine lexical identity');
    const old=r.get(id),lo=upper(old[0],l),hi=lower(old[1],h);
    if(lo>hi)return false;r.set(id,[lo,hi]);return true;}
  if(e.kind==='local'){
    const [lo,hi]=r.get(e.decl);
    if(!truth)return clamp(e.decl,0n,0n)?r:null;
    if(lo>=0n)return clamp(e.decl,1n,MAX)?r:null;
    if(hi<=0n)return clamp(e.decl,MIN,-1n)?r:null;
  }else if(e.kind==='builtin'&&e.op==='lt'){
    const [x,y]=e.args;
    if(x.kind==='local'&&y.kind==='literal'){
      const k=BigInt(y.value);return (truth?clamp(x.decl,MIN,k-1n):clamp(x.decl,k,MAX))?r:null;
    }
    if(x.kind==='literal'&&y.kind==='local'){
      const k=BigInt(x.value);return (truth?clamp(y.decl,k+1n,MAX):clamp(y.decl,MIN,k))?r:null;
    }
  }
  return r;
}
function transfer(g,node,input,claims){
  const st=copy(input);if(node.kind==='entry')return {normal:st};
  if(node.kind==='kill'){for(const id of node.kills){assert.ok(st.has(id),'kill dead slot');st.delete(id);}return{normal:st};}
  if(node.kind==='branch'){
    const r=expression(node.condition,st,g.mut,claims,g.summaries);
    if(!r.st)return{};
    return {true:narrow(r.st,node.condition,r.b,true),false:narrow(r.st,node.condition,r.b,false)};
  }
  const e=node.kind==='return'?node.value:node.statement.value;
  const r=expression(e,st,g.mut,claims,g.summaries);
  if(!r.st)return {};
  if(node.kind==='return')return {result:r.b};
  if(node.kind==='decl'){
    const id=node.statement.id;assert.ok(!r.st.has(id),'duplicate live declaration');r.st.set(id,r.b);
  }else if(node.kind==='set'){
    const id=node.statement.decl;assert.ok(r.st.has(id)&&g.mut.has(id),'set invalid live slot');r.st.set(id,r.b);
  }
  return{normal:r.st};
}
function join(old,inc,widen){
  if(!old)return copy(inc);
  assert.equal(old.size,inc.size,'incompatible live sets');
  const r=new Map();
  for(const [id,a]of old){
    assert.ok(inc.has(id),'incompatible lexical identity');
    const b=inc.get(id);
    r.set(id,[widen&&b[0]<a[0]?MIN:lower(a[0],b[0]),widen&&b[1]>a[1]?MAX:upper(a[1],b[1])]);
  }
  return r;
}
function equal(a,b){if(!a||!b)return a===b;if(a.size!==b.size)return false;
  for(const [id,v]of a){const q=b.get(id);if(!q||q[0]!==v[0]||q[1]!==v[1])return false;}return true;}
function serialize(states){
  return Object.fromEntries([...states].map(([id,s])=>[id,s===null?null:Object.fromEntries([...s].map(([k,v])=>[k,v.map(String)]))]));
}
function solve(source,raw,events,{maxNodes=512,maxTransfers=10000,widenAfter=8}={}){
  assert.ok(Number.isInteger(maxNodes)&&maxNodes>=0&&maxNodes<=512);
  assert.ok(Number.isInteger(maxTransfers)&&maxTransfers>=0&&maxTransfers<=10000);
  assert.ok(Number.isInteger(widenAfter)&&widenAfter>=0&&widenAfter<=32);
  if(!events)return fallback('no validated proof trace');
  if(typeof source!=='string'||source.length>65536||!raw||raw.length>262144||!Array.isArray(events)||events.length>1024)return fallback('trace bounds');
  const IR=validate(source,raw,events).ir;
  let g;
  try{g=graph(IR);}catch(e){return fallback('unsupported CFG: '+e.message);}
  return solveGraph(source,raw,events,g,{maxNodes,maxTransfers,widenAfter});
}
function solveGraph(source,raw,events,g,{maxNodes,maxTransfers,widenAfter}){
  if(g.nodes.size>maxNodes)return fallback('node cap');
  const states=new Map([...g.nodes.keys()].map(id=>[id,null])),updates=new Map();
  const queue=[],pending=new Set();
  const enqueue=id=>{if(!pending.has(id)){pending.add(id);queue.push(id);}};
  for(const id of g.entries){states.set(id,new Map());enqueue(id);}
  let transfers=0,widenings=0;
  try{
    while(queue.length){
      if(transfers++>=maxTransfers)return fallback('transfer cap');
      const id=queue.shift();pending.delete(id);
      const input=states.get(id),out=transfer(g,g.nodes.get(id),input,null);
      for(const e of g.edges.filter(x=>x.from===id)){
        const inc=e.kind==='true'||e.kind==='false'?out[e.kind]:out.normal;
        if(!inc)continue;
        const old=states.get(e.to);
        const count=updates.get(e.to)||0;
        const useWiden=e.kind==='backward'&&count>=widenAfter;
        const merged=join(old,inc,useWiden);
        if(!equal(old,merged)){
          if(useWiden&&old)widenings++;
          states.set(e.to,merged);updates.set(e.to,count+1);enqueue(e.to);
        }
      }
    }
    const candidates=[];
    for(const [id,input]of states)if(input)transfer(g,g.nodes.get(id),input,candidates);
    candidates.sort((a,b)=>a.guard-b.guard);
    assert.equal(new Set(candidates.map(x=>x.guard)).size,candidates.length,'duplicate guard candidate');
    return{status:'solved',version:1,identity:bind(source,raw,events),graph:canonicalGraph(g),
      states:serialize(states),candidates,transfers,widenings};
  }catch(e){return fallback('unsupported transfer: '+e.message);}
}
// Version 2 is a proof-only experiment. Keep v1 default and the Stage C
// compactor's certificate format untouched. Each art is solved in prior
// definition order with parameters at Top and no self-recursive summary.
function solveSummaries(source,raw,events,{maxNodes=512,maxTransfers=10000,widenAfter=8,maxArts=32}={}){
  assert.ok(Number.isInteger(maxNodes)&&maxNodes>=0&&maxNodes<=512);
  assert.ok(Number.isInteger(maxTransfers)&&maxTransfers>=0&&maxTransfers<=10000);
  assert.ok(Number.isInteger(widenAfter)&&widenAfter>=0&&widenAfter<=32);
  assert.ok(Number.isInteger(maxArts)&&maxArts>=0&&maxArts<=32);
  if(!events||typeof source!=='string'||source.length>65536||!raw||raw.length>262144||!Array.isArray(events)||events.length>1024)return fallback('summary trace bounds');
  const IR=validate(source,raw,events).ir;
  if(IR.arts.length>maxArts)return fallback('summary art cap');
  const complete=new Map(),arts=[],candidates=[];
  let transfers=0,widenings=0,nodes=0;
  for(const a of IR.arts){
    const g=graph({arts:[a]});g.summaries=complete;
    const p=solveGraph(source,raw,events,g,{maxNodes:maxNodes-nodes,maxTransfers:maxTransfers-transfers,widenAfter});
    if(p.status!=='solved')return fallback(p.reason);
    nodes+=g.nodes.size;transfers+=p.transfers;widenings+=p.widenings;
    // Recursive arts cannot publish a bounded summary. All call nodes
    // were validated against the exact compiled destination by Stage A.
    const hasSelf=x=>x&&typeof x==='object'&&(x.kind==='call'&&x.target===a.id||Object.values(x).some(hasSelf));
    let result=full();
    const ret='r'+a.return.id,serialized=p.states[ret];
    if(!hasSelf(a)&&serialized!==null){
      const st=new Map(Object.entries(serialized).map(([k,v])=>[Number(k),v.map(BigInt)]));
      result=transfer(g,g.nodes.get(ret),st,null).result||full();
    }
    const pc=a.name==='!root'?events[a.id-1][3]:events[a.id-1][6];
    arts.push({art:a.id,pc,result:result.map(String),graph:p.graph,states:p.states});
    if(a.name!=='!root')complete.set(a.id,result);
    candidates.push(...p.candidates);
  }
  candidates.sort((a,b)=>a.guard-b.guard);
  return{status:'solved',version:2,identity:bind(source,raw,events),arts,candidates,transfers,widenings};
}
module.exports={solve,solveSummaries};
