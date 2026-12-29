'use strict';
const {check}=require('./bytes-explicit-v3');
const {createHash}=require('node:crypto');
const tag=p=>createHash('sha256').update(p).digest('hex');
const wide=[-2147483648,2147483647], bool=[0,1];
const cap=n=>Math.min(n,10001);

// Produce a certificate from the explicit schedule. Partition on the
// immutable input length, never on sampled contents. Both arms contribute.
function analyze(wire,plan) {
  check(wire,plan);
  const rows=JSON.parse(plan)[1];
  const result=(visits,reads,sites)=>JSON.stringify([1,tag(plan),visits,reads,sites]);
  if (rows.length>2048 || !rows.some(r=>r[0]==='loop')) return result(null,null,[]);
  const seen=new Map(), unsafe=new Set();
  let visits=0,reads=0;
  for (let length=0;length<=256;length++) {
    const values=new Map(), scopes=[];
    let steps=0,loads=0,active=true,depth=0;
    for (const [op,id,t,k,args,acc,index] of rows) {
      const a=args && values.get(args[0]), b=args && values.get(args[1]);
      function candidate(ok) {
        if (!depth || !active) return;
        seen.set(id,op);
        if (!ok) unsafe.add(id);
      }
      switch (op) {
        case 'visit': steps++; break;
        case 'bind': case 'input': break;
        case 'const': values.set(id,[k,k]); break;
        case 'length': values.set(id,[length,length]); break;
        case 'param': case 'call': values.set(id,a); break;
        case 'eq': case 'lt': values.set(id,bool); break;
        case 'branch':
          scopes.push({steps,loads});
          steps=loads=0;
          break;
        case 'yield': {
          const frame=scopes.at(-1);
          if (t===0) {
            frame.yes=values.get(k);
            frame.cost=steps;
            frame.reads=loads;
            steps=loads=0;
          } else {
            const no=values.get(k);
            values.set(id,[Math.min(frame.yes[0],no[0]),Math.max(frame.yes[1],no[1])]);
          }
          break;
        }
        case 'merge': {
          const frame=scopes.pop();
          steps=cap(frame.steps+Math.max(frame.cost,steps));
          loads=cap(frame.loads+Math.max(frame.reads,loads));
          break;
        }
        case 'loop': {
          const n=Math.max(0,Math.min(10000,a[1]));
          scopes.push({steps,loads,n,active});
          depth++;
          active=active && n>0;
          values.set(acc,t==='Int'?wide:bool);
          values.set(index,[0,Math.max(n-1,0)]);
          steps=loads=0;
          break;
        }
        case 'next': break;
        case 'exit': {
          const frame=scopes.pop();
          steps=cap(frame.steps+frame.n*steps);
          loads=cap(frame.loads+frame.n*loads);
          active=frame.active;
          depth--;
          values.set(id,t==='Int'?wide:bool);
          break;
        }
        case 'byte':
          candidate(b[0]>=0 && b[1]<length);
          loads++;
          values.set(id,[0,255]);
          break;
        case 'div':
          // Only positive singleton divisors refine subsequent ranges.
          values.set(id,b[0]===b[1] && b[0]>0?a.map(x=>Math.trunc(x/b[0])):wide);
          break;
        case 'add': case 'sub': case 'mul': {
          const ends=op==='add'?[a[0]+b[0],a[1]+b[1]]:
            op==='sub'?[a[0]-b[1],a[1]-b[0]]:a.flatMap(x=>b.map(y=>x*y));
          const lo=Math.min(...ends), hi=Math.max(...ends);
          const fits=lo>=wide[0] && hi<=wide[1];
          candidate(fits);
          values.set(id,fits?[lo,hi]:wide);
          break;
        }
        default: throw Error('Unsupported range operation');
      }
    }
    visits=cap(Math.max(visits,steps));
    reads=cap(Math.max(reads,loads));
  }
  return result(visits,reads,[...seen].filter(([id])=>!unsafe.has(id)).sort(([x],[y])=>x-y));
}

// Reconstruct the full allowable set from checked typed trees and BigInt
// endpoint products, independently of producer events, facts and costs.
function verifyRanges(wire,plan,certificate) {
  check(wire,plan);
  const reject=()=>{throw Error('Invalid range certificate');};
  if (typeof certificate!=='string'||certificate.length>65536) reject();
  const rows=JSON.parse(plan)[1];
  if (rows.length>2048 || !rows.some(row=>row[0]==='loop')) {
    if (certificate!==JSON.stringify([1,tag(plan),null,null,[]])) reject();
    return {fuel:false,omit:new Map()};
  }
  const fs=JSON.parse(wire)[1], proofs=new Map();
  const min=-2147483648n,max=2147483647n;
  const full=t=>t==='Bool'?[0n,1n]:[min,max];
  const hull=xs=>[xs.reduce((x,y)=>x<y?x:y),xs.reduce((x,y)=>x>y?x:y)];
  let maxFuel=0n,maxReads=0n;
  for (let n=256n;n>=0n;n--) {
    let next=0;
    function walk([op,type,k,children],env,inside,possible) {
      const id=next++;
      let fuel=1n,reads=0n;
      const done=range=>({range,fuel,reads});
      const child=node=>walk(node,env,inside,possible);
      const include=(x,times=1n)=>{
        fuel+=x.fuel*times;
        reads+=x.reads*times;
        return x.range;
      };
      function prove(ok) {
        if (inside && possible && proofs.get(id)!==false) proofs.set(id,ok?op:false);
      }
      if (op==='if') {
        include(child(children[0]));
        const left=child(children[1]),right=child(children[2]);
        fuel+=left.fuel>right.fuel?left.fuel:right.fuel;
        reads+=left.reads>right.reads?left.reads:right.reads;
        return done(hull([...left.range,...right.range]));
      }
      const actuals=children.map(x=>include(child(x)));
      const [a,b]=actuals;
      switch (op) {
        case 'input': return done(null);
        case 'param': return done(env[k]);
        case 'const': return done([BigInt(k),BigInt(k)]);
        case 'length': return done([n,n]);
        case 'lt': case 'eq': return done([0n,1n]);
        case 'call': return done(include(walk(fs[k][2],actuals,inside,possible)));
        case 'repeat': {
          const trips=a[1]<1n?0n:a[1]>10000n?10000n:a[1];
          const params=[full(type),[0n,trips?trips-1n:0n]];
          include(walk(fs[k][2],params,true,possible && trips!==0n),trips);
          return done(full(type));
        }
        case 'byte':
          prove(b.every(i=>0n<=i && i<n));
          reads++;
          return done([0n,255n]);
        case 'div':
          if (b[0]!==b[1] || b[0]<=0n) return done(full(type));
          return done(hull(a.map(x=>x/b[0])));
        case 'add': case 'sub': case 'mul': {
          const corners=[];
          for (const x of a) for (const y of b)
            corners.push(op==='mul'?x*y:op==='sub'?x-y:x+y);
          const ok=corners.every(v=>min<=v && v<=max);
          prove(ok);
          return done(ok?hull(corners):full(type));
        }
        default: reject();
      }
    }
    const cost=walk(fs.at(-1)[2],[],false,true);
    if (cost.fuel>maxFuel) maxFuel=cost.fuel;
    if (cost.reads>maxReads) maxReads=cost.reads;
  }
  const limit=x=>x>10000n?10001:Number(x);
  const sites=[...proofs].filter(([,op])=>op).sort(([a],[b])=>a-b);
  if (certificate!==JSON.stringify([1,tag(plan),limit(maxFuel),limit(maxReads),sites])) reject();
  return {fuel:maxFuel<=10000n,omit:new Map(sites)};
}
module.exports={analyze,verifyRanges};
