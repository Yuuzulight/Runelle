'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {assemble,prefix,body}=require('./graph-check').oracles;
const capacity=248, size=capacity+212;

// A recursive source oracle independent of the iterative compiler.
// Only fixed fixtures constructed below reach it.
function parse(text) {
  let at=0,nodes=0,peak=0;
  function take(s) { assert(text.startsWith(s,at)); at+=s.length; }
  function literal() {
    const m=/^-?\d+/.exec(text.slice(at));
    assert(m);
    const v=Number(m[0]);
    assert.equal(v|0,v);
    at+=m[0].length;
    return v;
  }
  function node(depth) {
    assert(++nodes<=7);
    const name=text[at];
    if (name==='f'||name==='g') {
      assert(depth<4);
      take(name+'(');
      const args=[];
      for (let i=name==='f' ? 2 : 1;i;i--) {
        const arg=node(depth+1);
        take(i===2 ? ',' : ')');
        arg.count=at+1; // scan already owns one lookahead byte
        args.push(arg);
      }
      return {name,args};
    }
    assert(depth);
    const add=text.startsWith('add(',at);
    if (add) take('add(');
    const id=text[at++];
    assert(id==='x'||id==='y');
    let k;
    if (add) { take(','); k=literal(); take(')'); }
    peak=Math.max(peak,3*depth+1+Number(add));
    return {id,k};
  }
  take(prefix);
  const result=text[at++];
  assert(result==='a'||result==='b');
  take(body+'return ');
  const published=at;
  const calls=[node(0)];
  take(' } return h(');
  const patched=at,x=literal();
  take(')');
  assert.equal(at,text.length);
  return {calls,x,result,published,patched,nodes,peak};
}

// Model active machine pushes separately from the compiler's three
// cells per pending call. After a fault keep emitting static bytes but
// never replace the first failing PC or report a value.
function reference(cwd,text) {
  const plan=parse(text);
  const {x,result,published,patched,nodes,peak}=plan;
  const record=Buffer.alloc(size),targets=[];
  let pc=0,steps=0,depth=0,site=0,guards=0,live=0;
  const trace=(a,v)=>record.writeInt32LE(v,capacity+a);
  function emit(hex) {
    const b=Buffer.from(hex,'hex');
    assert(pc+b.length<=capacity);
    record.set(b,pc); pc+=b.length;
  }
  function word(v) { assert(pc+4<=capacity); record.writeInt32LE(v,pc); pc+=4; }
  function call(dest) {
    guards++;
    if (dest!==33) targets.push([pc+14,'call',dest]);
    emit('41ffce7909b90500000041ff5720e8'); word(dest-pc-4); emit('41ffc6');
  }
  function visit(node) {
    if (!node.args) {
      emit(node.id==='x' ? '8b4510' : '8b45f8');
      if (node.k===undefined) return x;
      const sum=BigInt(x)+BigInt(node.k);
      if (!site && BigInt.asIntN(32,sum)!==sum) {
        depth=48+live*8;
        site=pc+22;
      }
      assert(48+live*8<=88);
      emit('50b8'); word(node.k); emit('89c25801d07109b90300000041ff5720');
      guards++;
      return Number(sum);
    }
    const before=live,dest=node.name==='f' ? 11 : 22;
    const values=[];
    for (const arg of node.args) {
      values.push(visit(arg));
      emit('50'); live++;
      const left=node.args.length-values.length;
      [dest,left,pc,arg.count].forEach((v,i)=>trace(116+16*steps+4*i,v));
      steps++;
    }
    assert(40+live*8+16<=88);
    call(dest);
    live-=dest===11 ? 2 : 1;
    assert.equal(live,before);
    return values[dest===11 && result==='b' ? 1 : 0];
  }
  emit('41be00020000e900000000554889e58b45');
  emit(result==='a' ? '18' : '10');
  emit('5dc21000554889e58b45105dc20800554889e58b451050');
  const value=visit(plan.calls[0]);
  assert.equal(steps,nodes-1);
  assert.equal(live,0);
  emit('595dc20800');
  record.writeInt32LE(pc-11,7);
  [257,258,280,281,result==='a' ? 257 : 258,280,published,pc-4,
    pc,pc-11,4,patched,pc+6,259,259,peak,nodes].forEach((v,i)=>trace(48+4*i,v));
  emit('b8'); word(x); emit('50'); call(33); emit('c3');
  const full=Buffer.from(record.subarray(0,pc));
  assert.deepEqual(assemble(cwd,plan),full);
  const output=Buffer.alloc(site ? 0 : 4);
  if (!site) output.writeInt32LE(value);
  return {tree:true,record,full,targets,depth,site,guards,peak,status:site ? 3 : 0,output};
}

module.exports=function fixtures(compile,interpret,execute) {
  const rows=[],trusted=new Map(),allowed=new Map();
  function frame(text,base=0,cap=capacity,error=false) {
    const wire=Buffer.alloc(8210);
    wire.set([base,cap,82,78,83,66,1,1,error ? 3 : 0]);
    wire.writeUInt16LE(text.length,10);
    wire.write(text,14,'ascii');
    return wire;
  }
  function validate(record,base) {
    assert.equal(record.length,size);
    const expected=allowed.get(record.toString('hex'));
    assert(expected);
    assert(base>=0 && base+expected.peak<=128);
    return record.subarray(0,expected.full.length);
  }
  const source=(s,x,r='a')=>prefix+r+body+'return '+s+' } return h('+x+')';
  const cwd=fs.mkdtempSync('/tmp/runelle-tree-ref-');
  let corrupt=0,longest='';
  try {
    for (const [expr,x] of [
      ['g(x)',-2147483648],['f(y,x)',2147483647],['g(g(g(g(add(y,7)))))',-9],
      ['g(f(g(x),g(add(y,-1))))',5],['f(f(x,add(y,2)),g(g(add(x,3))))',8],
      ['f(g(g(add(x,4))),g(g(add(y,-2))))',17],
      ['f(add(x,1),f(add(y,2),f(add(x,3),add(y,4))))',0],
      ['f(f(add(x,-5),add(y,-4)),f(add(y,-3),add(x,-2)))',1],
      ['f(x,f(y,g(g(add(x,1)))))',2147483647],
      ['f(y,f(x,f(y,add(x,-1))))',-2147483648],
      ['f(g(add(x,1)),f(add(y,2),g(x)))',2147483647],
      ['g(f(g(add(y,1)),g(add(x,-1))))',-2147483648],
      ['f(f(add(x,0),add(y,1)),f(add(x,1),y))',2147483647],
    ]) for (const result of ['a','b']) {
      const text=source(expr,x,result);
      const expected=reference(cwd,text);
      const {record,full,peak}=expected;
      if (full.length===247) longest=text;
      for (const host of [compile,interpret])
        assert.deepEqual(host(Buffer.from(text)),{status:0,bytes:full},text);
      allowed.set(record.toString('hex'),expected);
      trusted.set(rows.length,expected);
      for (const base of [0,128-peak])
        rows.push({input:frame(text,base,full.length),status:0,bytes:record});
    }
    for (const {record,full} of trusted.values()) {
      for (let j=0;j<full.length;j++) {
        const copy=Buffer.from(record);
        copy[j]^=1;
        assert.throws(()=>assert.deepEqual(validate(copy,0),full),assert.AssertionError);
        corrupt++;
      }
    }
  } finally { fs.rmSync(cwd,{recursive:true,force:true}); }
  assert(longest);
  const successes=rows.length;
  const reject=(input,status=2)=>rows.push({input,status,bytes:Buffer.alloc(0)});
  for (const bad of ['x','h(x)','z(x)','g(h(x))','g(g(g(g(g(x)))))',
    'f(f(g(x),y),f(x,y))','g()','f()','g(x,y)','f(x)','f(x,y,x)','f(g(),y)',
    'g(f(x,y)','f(g(x),)','g(g(x),)','f(g(x)y)','g(c)','g(a)','g(z)',
    'g(read())','f(g(x),eq(x,y))','g(add(g(x),1))','g(add(x,y))','g(add(x,2147483648))',
    'g(add(y,-2147483649))','g(x).a','g(x) g(y)','g(1)']) {
    const text=source(bad,1);
    assert.throws(()=>parse(text),assert.AssertionError);
    assert.deepEqual(interpret(Buffer.from(text)),{status:2,bytes:Buffer.alloc(0)},text);
    reject(frame(text));
  }
  for (let cap=0;cap<247;cap++) reject(frame(longest,0,cap));
  for (let i=1;i<successes;i+=2) {
    const wire=Buffer.from(rows[i].input);
    wire[0]++;
    reject(wire);
  }
  reject(frame(longest,0,249));
  reject(frame(longest,0,capacity,true),3);
  reject(frame(source('g(g(g(g(g(x)))))',0),0,capacity,true));
  const failures=rows.length-successes;
  rows.push(...rows.slice(0,successes));
  let returns=0,traps=0;
  return {rows,successes:2*successes,failures,validate,witness(i,record) {
    if (trusted.has(i)) {
      const expected=trusted.get(i);
      execute(expected,record,validate);
      if (expected.status) traps++; else returns++;
    }
    if (i===rows.length-1) {
      assert.deepEqual([returns,traps],[16,10]);
      console.log('Tree runtime:',returns,'returns and',traps,'overflow traps,',corrupt,'unexecuted mutations');
      returns=traps=0;
    }
  }};
};
