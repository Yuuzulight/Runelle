'use strict';
// A routine whose entire body is an ordinary call has no live spill
// below its RBP at entry to argument evaluation. A unique constructor
// callee cannot itself be a second such forwarding routine.
const borrow=require('./form-borrow');
const {directTextLayout}=require('./form-wide-layout');
const resolve=require('./form-module-reference');
const json=JSON.stringify;
function check(ok) { if (!ok) throw Error('Invalid forwarded frame'); }

function plan(source,wire) {
  const [,,,roles]=JSON.parse(borrow.plan(source,wire));
  const [,,calls]=JSON.parse(directTextLayout(source,wire).plan);
  const [,defs,fs,digest]=JSON.parse(wire);
  const aggregates=new Set(defs.map(d=>d[0]));
  const uses=fs.map(()=>0),rows=fs.map(()=>null);
  function walk([op,,target,args]) {
    if (op==='call') uses[target]++;
    args.forEach(walk);
  }
  for (const [,,body] of fs) walk(body);
  for (const [caller,[,,[op,,target,args]]] of fs.entries()) {
    const role=roles[caller];
    if (op!=='call'||uses[target]!==1||fs[target][2][0]!=='construct'||
        (role && role[0]!=='repeat')) continue;
    const origins=args.map(([kind,t,k])=>kind==='param' && aggregates.has(t)?k:null);
    if (origins.every(k=>k===null)) continue;
    let cursor=16;
    const slots=calls[target][0].map(([t,,width],i)=>[t,origins[i],0,width]);
    for (const s of slots.slice().reverse()) if (s[1]===null) {
      s[2]=cursor;
      cursor+=s[3];
    }
    for (const s of slots) if (s[1]!==null) {
      const k=s[1];
      s[2]=cursor+(role?role[2][k][1]:calls[caller][0][k][1]);
    }
    rows[target]=[caller,cursor,slots,'read-only','detached'];
  }
  const text=json(['Forward1',digest,rows]);
  verify(source,wire,text);
  return text;
}

// Recover the unique edge and each incoming location from parser identity.
// Units are 16-byte blocks. Check every use, including inactive branches.
function verify(source,wire,text) {
  const [,digest,peaks,roles]=JSON.parse(borrow.plan(source,wire));
  const p=resolve(source),fs=[...p.functions.values(),{types:[],body:p.root}];
  const uses=new Map();
  const blocks=t=>{
    const d=p.data.get(t);
    if (d?.kind==='collection') return 5;
    const tail=d?.members && [...d.members.values()][1];
    return p.data.get(tail?.type)?.kind==='collection'?6:1;
  };
  function scan(n,owner) {
    if (n.fn) uses.set(n.fn,uses.has(n.fn)?null:[owner,n]);
    for (const child of n.args||[]) scan(child,owner);
  }
  fs.forEach(f=>scan(f.body,f));
  const expected=fs.map((f,id)=>{
    const edge=uses.get(f);
    if (!edge||f.body.kind!=='construct') return null;
    const [owner,n]=edge,caller=fs.indexOf(owner),role=roles[caller];
    if (owner.body!==n||n.kind!=='call'||(role&&role[0]!=='repeat')) return null;
    check(!roles[id] && caller>id && n.args.length===f.types.length);
    const incoming=owner.types.map((t,j)=>1+owner.types.slice(j+1).reduce((sum,x)=>sum+blocks(x),0));
    if (role) incoming[0]=1;
    const origins=n.args.map(a=>a.kind==='param'&&p.data.has(a.type)?a.index:null);
    if (!origins.some(j=>j!==null)) return null;
    const retained=f.types.map((t,j)=>origins[j]===null?blocks(t):0);
    const gap=1+retained.reduce((a,b)=>a+b,0);
    check(16*gap+peaks[id]<=peaks[caller]);
    const slots=f.types.map((t,j)=>{
      const from=origins[j],w=blocks(t);
      let start=1+retained.slice(j+1).reduce((a,b)=>a+b,0);
      if (from!==null) {
        check(owner.types[from]===t && (!role||from===0));
        start=gap+incoming[from];
        const extent=1+owner.types.reduce((s,x)=>s+blocks(x),0);
        check(start>=gap+1 && start+w<=gap+extent);
      } else check(start+w<=gap);
      check(16*(start+w)<=65536);
      return [t,from,16*start,16*w];
    });
    return [caller,16*gap,slots,'read-only','detached'];
  });
  check(text===json(['Forward1',digest,expected]));
}

module.exports={plan,verify};
