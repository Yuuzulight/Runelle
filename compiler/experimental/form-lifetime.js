'use strict';
// Private, non-executable ownership schedule for the checked ModuleText1 subset.
const {directTextLayout}=require('./form-wide-layout');
const resolve=require('./form-module-reference');
const {decode}=require('./form-input');
const json=JSON.stringify;
function check(ok) { if (!ok) throw Error('Invalid lifetime'); }
const abi=['Lifetime1','stack-only','read-only','copy-out',16,16,40,65536];
const iterations=['repeat','map','filter','fold'];

function plan(source,wire) {
  directTextLayout(source,wire);
  const [,defs,functions,digest]=JSON.parse(wire);
  const widths=new Map([['String',80]]);
  for (const [name,fields,cap] of defs)
    widths.set(name,cap?80:fields.length===2 && widths.get(fields[1][1])===80?96:16);
  const rows=[];
  for (const [types,,body] of functions) {
    const nodes=[];
    let end=16+16*types.length,deep=0;
    function reserve(n) { const at=end; end+=n; return [at,n]; }
    function walk([op,t,k,args]) {
      const loop=iterations.includes(op);
      const target=op==='repeat'||op==='call'?k:loop?k[1]:-1;
      const dst=op==='param'?['borrow',k]:op==='input'?['snapshot']:reserve(widths.get(t)||16);
      const index=loop?reserve(16):null;
      const next=loop?reserve(op==='repeat'?widths.get(t):16):null;
      if (target!==-1) deep=Math.max(deep,rows[target][2]);
      nodes.push([op,t,dst,target,index,next]);
      args.forEach(walk);
    }
    walk(body);
    rows.push([types,end,end+deep,nodes]);
  }
  const text=json([abi,digest,rows]);
  verify(source,wire,text);
  return text;
}

// Independent source walk in blocks, including the inactive arm. No slot
// reuse inside an activation except the explicitly owned loop temporaries.
function verify(source,wire,text) {
  directTextLayout(source,wire);
  check(typeof text==='string' && text.length<=131072);
  const parsed=JSON.parse(text),[contract,digest,rows]=parsed;
  check(json([contract,digest,rows])===text && json(contract)===json(abi) &&
    digest===JSON.parse(wire)[3]);
  const p=resolve(source),fs=[...p.functions.values(),{types:[],body:p.root}];
  check(rows.length===fs.length);
  const peaks=[];
  for (const [id,f] of fs.entries()) {
    let blocks=1+f.types.length,callee=0;
    const expected=[];
    function take(count) { blocks+=count; return [16*(blocks-count),16*count]; }
    function audit(n) {
      const d=p.data.get(n.type);
      const second=d?.members && [...d.members.values()][1];
      const size=n.type==='String'||d?.kind==='collection'?5:
        p.data.get(second?.type)?.kind==='collection'?6:1;
      const loc=n.kind==='param'?['borrow',n.index]:n.kind==='input'?['snapshot']:take(size);
      const target=n.fn?fs.indexOf(n.fn):-1;
      if (n.fn) {
        check(target>=0 && target<id);
        callee=Math.max(callee,peaks[target]);
      }
      const iter=n.fn && n.kind!=='call';
      expected.push([n.kind,n.type,loc,target,iter?take(1):null,
        iter?take(n.kind==='repeat'?size:1):null]);
      for (const a of n.args||[]) audit(a);
    }
    audit(f.body);
    peaks.push(blocks+callee);
    check(40+16*peaks[id]<=65536 &&
      json(rows[id])===json([f.types,16*blocks,16*peaks[id],expected]));
  }
}

// A capability is object identity, never an address supplied by the program.
// Only the current activation may install/retire slots. Generations are
// distinct even after popping and re-entering at the same offset.
class Stack {
  #frames=[];
  #live=new Map();
  #top=0;
  high=0;
  enter(size,arity=0) {
    check(Number.isInteger(arity) && arity>=0 && arity<=16 && 16*(1+arity)<=size);
    check(Number.isInteger(size) && size>=16 && !(size%16) && this.#top+size<=65536-40);
    this.#frames.push({base:this.#top,first:16*(1+arity)});
    this.#top+=size;
    this.high=Math.max(this.high,this.#top);
  }
  put([offset,width],type,value) {
    const {base,first}=this.#frames.at(-1),start=base+offset;
    check(Number.isInteger(offset) && offset>=first && !(offset%16) &&
      [16,80,96].includes(width) && start+width<=this.#top && Object.isFrozen(value));
    const ref=Object.freeze({start,width,type});
    for (let i=start;i<start+width;i+=16) check(!this.#live.has(i));
    for (let i=start;i<start+width;i+=16) this.#live.set(i,{ref,value});
    return ref;
  }
  get(ref,type) {
    const slot=this.#live.get(ref.start);
    check(slot && slot.ref===ref && ref.type===type);
    return slot.value;
  }
  lane(r,d) {
    const a=this.get(r.owner,r.owner.type);
    check(a.type===r.owner.type && r.owner.width===80 && d.item===r.type &&
      Number.isInteger(r.i) && r.i>=0 && r.i<a.items.length && a.items.length<=d.cap &&
      4*r.i+8<=r.owner.width);
    return a.items[r.i];
  }
  drop(ref) {
    this.get(ref,ref.type);
    check(ref.start>=this.#frames.at(-1).base);
    for (let i=ref.start;i<ref.start+ref.width;i+=16) this.#live.delete(i);
  }
  leave() {
    const {base}=this.#frames.pop();
    check(base!==undefined);
    while (this.#top>base) this.#live.delete(this.#top-=16);
  }
  empty() { return !this.#top && !this.#live.size; }
}

const seq=(type,items)=>Object.freeze({type,items:Object.freeze(items)});
const form=(type,fields)=>Object.freeze({type,fields:Object.freeze(fields)});
function copy(x) {
  if (x.items) return seq(x.type,x.items.map(copy));
  if (x.fields) return form(x.type,x.fields.map(copy));
  return x;
}
class Fault extends Error {}
function prepare(source,wire,text,frame) {
  verify(source,wire,text);
  const snapshot=decode(frame);
  const [,defs,fs]=JSON.parse(wire),rows=JSON.parse(text)[2];
  const collections=new Map(defs.filter(d=>d.length===3).map(([t,item,cap])=>[t,{item,cap}]));
  const slots=new WeakMap();
  for (const [id,[,,body]] of fs.entries()) {
    let i=0;
    function bind(n) {
      const row=rows[id][3][i++];
      check(n[0]===row[0] && n[1]===row[1]);
      slots.set(n,row);
      n[3].forEach(bind);
    }
    bind(body);
    check(i===rows[id][3].length);
  }
  return function run(fuel=10000) {
    check(Number.isInteger(fuel) && fuel>=0 && fuel<=10000);
    const stack=new Stack(),trace=[];
    let spent=0,storage=4096,aggregateBorrows=0,lanes=0;
    function fail(code) { throw new Fault(code); }
    function debit(n) { if (storage<n) fail('Storage'); storage-=n; }
    // Packed lanes depend on the generation of their entire immutable owner.
    function read(r,t=r.type) {
      if (r===snapshot) { check(t==='Bytes'); return snapshot; }
      check(r.type===t);
      return r.owner?stack.lane(r,collections.get(r.owner.type)):stack.get(r,t);
    }
    function invoke(id,env) {
      const [types,ret,body]=fs[id];
      check(types.length===env.length);
      env.forEach((r,i)=>{
        read(r,types[i]);
        if (r.owner) lanes++;
        else if (r.width>=80) aggregateBorrows++;
      });
      stack.enter(rows[id][1],types.length);
      try {
        const out=visit(body,env);
        return copy(read(out,ret)); // detach even if the body returns a parameter
      } finally { stack.leave(); }
    }
    function visit(n,env) {
      if (spent===fuel) fail('Limit');
      spent++;
      const [op,t,k,args]=n,[,,dst,target,index,temp]=slots.get(n);
      const write=x=>stack.put(dst,t,x);
      if (op==='param') return env[dst[1]];
      if (op==='input') return snapshot;
      if (op==='const') return write(t==='Bool'?!!k:BigInt(k));
      if (op==='if') {
        const yes=read(visit(args[0],env),'Bool');
        trace.push(['if',yes,spent]);
        return write(copy(read(visit(args[yes?1:2],env),t)));
      }
      const refs=args.map(a=>visit(a,env));
      if (op==='call') {
        trace.push(['call',target,spent]);
        return write(invoke(target,refs));
      }
      const values=refs.map((r,i)=>read(r,args[i][1]));
      const [a,b]=values;
      if (index) {
        const repeat=op==='repeat',carry=repeat||op==='fold';
        if (repeat && (a<0n||a>10000n)) fail('Limit');
        const count=repeat?Number(a):a.items.length;
        let old=refs[1];
        const kept=[];
        for (let i=0;i<count;i++) {
          const idx=stack.put(index,'Int',BigInt(i));
          const item=repeat?null:Object.freeze({owner:refs[0],i,type:collections.get(a.type).item});
          const params=repeat?[old,idx]:carry?[old,item,idx]:[item,idx];
          trace.push([op,target,i,spent]);
          const result=invoke(target,params);
          stack.drop(idx);
          if (carry) {
            const next=stack.put(i%2?dst:temp,t,result);
            if (i) stack.drop(old); // seed belongs to its original owner
            old=next;
          } else {
            const staged=stack.put(temp,fs[target][1],result);
            const v=read(staged);
            if (op==='map'||v) {
              debit(1);
              kept.push(copy(op==='map'?v:read(item)));
            }
            stack.drop(staged);
          }
        }
        if (!carry) {
          check(kept.length<=collections.get(t).cap);
          return write(seq(t,kept));
        }
        return count && !(count%2)?old:write(copy(read(old,t)));
      }
      let v;
      switch (op) {
        case 'construct': return write(form(t,values.map(copy)));
        case 'field': return write(copy(a.fields[k[1]]));
        case 'empty': return write(seq(t,[]));
        case 'push':
          if (a.items.length>=collections.get(t).cap) fail('Capacity');
          debit(a.items.length+1);
          return write(seq(t,[...a.items,b].map(copy)));
        case 'at':
          if (b<0n||b>=a.items.length) fail('Bounds');
          return write(copy(a.items[Number(b)]));
        case 'size': return write(BigInt(a.items.length));
        case 'length': return write(BigInt(a.length));
        case 'byte':
          if (b<0n||b>=a.length) fail('Bounds');
          trace.push(['read',Number(b),spent]);
          return write(BigInt(a[Number(b)]));
        case 'not': return write(!a);
        case 'eq': return write(a===b);
        case 'lt': return write(a<b);
        case 'add': v=a+b;break;
        case 'mul': v=a*b;break;
        case 'sub': v=a-b;break;
        case 'div': if (!b) fail('Division'); v=a/b;break;
        case 'string': {
          let s='';
          k.forEach((hex,i)=>{s+=Buffer.from(hex,'hex').toString()+(values[i]??'');});
          const bytes=Buffer.byteLength(s);
          if (spent+bytes>fuel) fail('Limit');
          spent+=bytes;
          return write(s);
        }
        default: check(false);
      }
      if (v< -2147483648n || v>2147483647n) fail('Overflow');
      return write(v);
    }
    let result;
    try { result={value:invoke(fs.length-1,[]),spent}; }
    catch (e) { if (!(e instanceof Fault)) throw e; result={fault:e.message,spent}; }
    check(stack.empty() && stack.high<=rows.at(-1)[2]);
    return {result,trace,storage,aggregateBorrows,lanes,high:stack.high};
  };
}
module.exports={plan,verify,prepare,Stack};
