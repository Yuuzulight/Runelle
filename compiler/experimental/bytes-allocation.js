'use strict';

const {createHash}=require('node:crypto');
const {check}=require('./bytes-explicit-v3');
const fingerprint=plan=>createHash('sha256').update(plan).digest('hex');

// Linear scan over a conservative serialization of both arms. Definitions
// follow operand loads. Alias reads extend the original owner's interval.
function allocate(wire,plan) {
  check(wire,plan);
  const [,rows,root]=JSON.parse(plan);
  const owner=new Map(), intervals=[];
  let point=0;
  function read(id) {
    const range=owner.get(id);
    if (range) range.end=point;
  }
  function define(id,stack=false) {
    const range={id,start:point+1,end:point+1,stack};
    intervals.push(range);
    owner.set(id,range);
  }
  for (const [op,id,a,b,args,acc,index] of rows) {
    point+=2;
    switch (op) {
      case 'visit': case 'const': case 'input': break;
      case 'param': case 'call':
        read(args[0]);
        owner.set(id,owner.get(args[0]));
        break;
      case 'bind': b.forEach(read); break;
      case 'branch': read(a); break;
      case 'yield': read(b); break;
      case 'merge': define(id); break;
      case 'loop':
        args.forEach(read);
        define('n'+id,true);
        define(acc);
        define(index);
        break;
      case 'next': read(a); break;
      case 'exit':
        // Reserve the entire carried triple across every nested body.
        read('n'+id);
        read(b);
        read(b-1);
        define(id);
        break;
      default: args.forEach(read); define(id);
    }
  }
  point+=2;
  read(root);
  const pool=['r10d','r11d','esi',...Array.from({length:224},(_,i)=>i)];
  const until=new Map();
  const records=intervals.map(({id,start,end,stack})=>{
    const home=pool.find(x=>(!stack || typeof x==='number') && (until.get(x)??0)<start);
    if (home===undefined) throw Error('Allocation capacity');
    until.set(home,end);
    return [id,home];
  });
  return JSON.stringify([1,fingerprint(plan),records]);
}

// Independent forward symbolic execution. No interval construction or
// reliance on the producer's choice of a free location. A read must find
// its precise owner on every incoming path, including across inlined calls.
function verifyAllocation(wire,plan,allocation) {
  check(wire,plan);
  const reject=()=>{throw Error('Invalid allocation');};
  if (typeof allocation!=='string'||allocation.length>4*1024*1024) reject();
  let parsed;
  try { parsed=JSON.parse(allocation); } catch { reject(); }
  if (!Array.isArray(parsed)||parsed.length!==3||parsed[0]!==1||
      parsed[1]!==fingerprint(plan)||!Array.isArray(parsed[2])) reject();
  const [,rows,root]=JSON.parse(plan);
  const homes=new Map(), aliases=new Map(), branches=[], loops=[];
  let state=new Map(), cursor=0;
  function write(id,stackOnly=false) {
    const row=parsed[2][cursor++];
    if (!Array.isArray(row)||row.length!==2||row[0]!==id||homes.has(id)) reject();
    const loc=row[1];
    const spill=Number.isInteger(loc)&&loc>=0&&loc<224;
    if (!spill && (stackOnly || !['esi','r10d','r11d'].includes(loc))) reject();
    homes.set(id,loc);
    state.set(loc,id);
  }
  function consume(id) {
    const key=aliases.has(id)?aliases.get(id):id;
    if (key!==null && (!homes.has(key)||state.get(homes.get(key))!==key)) reject();
    return key;
  }
  function intersect(left,right) {
    const both=new Map();
    for (const [loc,id] of left) if (right.get(loc)===id) both.set(loc,id);
    return both;
  }
  for (const row of rows) {
    const [op,id]=row;
    switch (op) {
      case 'visit': break;
      case 'input': case 'const': aliases.set(id,null); break;
      case 'bind': row[3].forEach(consume); break;
      case 'param': case 'call': aliases.set(id,consume(row[4][0])); break;
      case 'branch':
        consume(row[2]);
        branches.push({entry:new Map(state)});
        break;
      case 'yield': {
        consume(row[3]);
        const branch=branches.at(-1);
        if (row[2]===0) {
          branch.yes=state;
          state=branch.entry;
        }
        break;
      }
      case 'merge':
        state=intersect(branches.pop().yes,state);
        write(id);
        break;
      case 'loop': {
        row[4].forEach(consume);
        const carried=['n'+id,row[5],row[6]];
        write(carried[0],true);
        write(carried[1]);
        write(carried[2]);
        carried.forEach(consume);
        loops.push({entry:new Map(state),carried});
        break;
      }
      case 'next': {
        const {entry,carried}=loops.at(-1);
        consume(row[2]);
        carried.forEach(consume);
        // The latch writes only the carried pair, with the same identities
        // and fresh contents. Discard all other body definitions. The
        // zero-trip edge and any number of completed trips must agree.
        state=intersect(entry,state);
        break;
      }
      case 'exit':
        loops.pop().carried.forEach(consume);
        write(id);
        break;
      case 'length': case 'byte': case 'lt': case 'eq':
      case 'add': case 'sub': case 'mul': case 'div':
        row[4].forEach(consume);
        write(id);
        break;
      default: reject();
    }
  }
  consume(root);
  if (branches.length||loops.length||cursor!==parsed[2].length||
      JSON.stringify(parsed)!==allocation) reject();
  return homes;
}
module.exports={allocate,verifyAllocation};
