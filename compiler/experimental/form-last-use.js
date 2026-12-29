'use strict';
// A completion barrier, not an early kill at the last syntactic use.
// Every path must return through the same private repeat continuation.
const borrow=require('./form-borrow');
const forward=require('./form-forward');
const resolve=require('./form-module-reference');
const json=JSON.stringify;

function plan(source,wire) {
  const [,digest,,roles]=JSON.parse(borrow.plan(source,wire));
  const edges=JSON.parse(forward.plan(source,wire))[2];
  const fs=JSON.parse(wire)[2];
  const rows=roles.map((role,id)=>{
    if (role?.[0]!=='repeat'||role[4]!==6) return null;
    const root=fs[id][2],via=root[0]==='call';
    const leaf=via?root[2]:id,ctor=fs[leaf][2];
    if (ctor[0]!=='construct'||(via&&edges[leaf]?.[0]!==id)) return null;
    const aliases=via?edges[leaf][2].flatMap((s,i)=>s[1]===0?[i]:[]):[0];
    const tail=ctor[3][1],param=tail[3][0];
    if (tail[0]!=='field'||tail[2][1]!==1||param[0]!=='param'||!aliases.includes(param[2])) return null;
    const reads=[];
    function walk(fn,n,path,parent,live) {
      const [op,,k,args]=n;
      if (op==='param'&&live.includes(k)) {
        const pass=via && parent===root;
        if (!pass && parent[0]!=='field') return false;
        reads.push([fn,path,k,pass?'pass':parent[2][1]]);
      }
      return args.every((child,i)=>walk(fn,child,path.concat(i),n,live));
    }
    if (via && !walk(id,root,[],null,[0])) return null;
    if (!walk(leaf,ctor,[],null,aliases)) return null;
    return [leaf,ctor[1],aliases,reads,['return',id,'commit',0,16,'detach',96]];
  });
  const text=json(['LastUse1',digest,rows]);
  verify(source,wire,text);
  return text;
}

// Independent check over resolved source objects. Count even dead uses.
// Bind every argument of the one permitted forwarding edge by identity.
function verify(source,wire,text) {
  const [,digest]=JSON.parse(borrow.plan(source,wire));
  const p=resolve(source);
  const routines=[...p.functions.values(),{body:p.root}];
  const uses=new Map();
  function collect(n) {
    if (n.fn) {
      if (!uses.has(n.fn)) uses.set(n.fn,[]);
      uses.get(n.fn).push(n);
    }
    for (const child of n.args||[]) collect(child);
  }
  routines.forEach(f=>collect(f.body));
  const expected=routines.map((f,id)=>{
    const incoming=uses.get(f);
    if (!incoming||incoming.some(n=>n.kind!=='repeat')) return null;
    const type=f.types[0],tailType=[...p.data.get(type).members.values()][1].type;
    if (p.data.get(tailType)?.kind!=='collection') return null;
    const edge=f.body.kind==='call'?f.body:null;
    const callee=edge?edge.fn:f;
    if (edge&&uses.get(callee).length!==1) return null;
    const c=callee.body;
    if (c.kind!=='construct'||c.type!==type) return null;
    const tail=c.args[1];
    if (tail.kind!=='field'||tail.index!==1||tail.type!==tailType) return null;
    const aliases=[];
    if (edge) {
      for (const [i,arg] of edge.args.entries())
        if (arg.kind==='param'&&arg.index===0&&callee.types[i]===type) aliases.push(i);
    } else aliases.push(0);
    if (tail.args[0].kind!=='param'||!aliases.includes(tail.args[0].index)) return null;
    const leaf=routines.indexOf(callee),reads=[];
    const pending=[[leaf,c,[],undefined,aliases]];
    if (edge) pending.push([id,edge,[],undefined,[0]]);
    while (pending.length) {
      const [owner,n,path,parent,live]=pending.pop();
      if (n.kind==='param'&&live.includes(n.index)) {
        if (parent===edge && aliases.includes(path[0])) reads.push([owner,path,n.index,'pass']);
        else if (parent.kind==='field') reads.push([owner,path,n.index,parent.index]);
        else return null;
      }
      for (let i=(n.args||[]).length-1;i>=0;i--)
        pending.push([owner,n.args[i],[...path,i],n,live]);
    }
    return [leaf,type,aliases,reads,['return',id,'commit',0,16,'detach',96]];
  });
  if (text!==json(['LastUse1',digest,expected])) throw Error('Invalid last-use certificate');
}
module.exports={plan,verify};
