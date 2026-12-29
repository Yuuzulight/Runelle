'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {assemble,prefix,body}=require('./graph-check').oracles;

// Independent admission for return f(g(leaf),leaf) or its mirror.
// The first delimiter consumed by scan has one character of lookahead.
function parse(text) {
  let at=0;
  function take(s) { assert(text.startsWith(s,at)); at+=s.length; }
  function literal() {
    const m=/^-?\d+/.exec(text.slice(at));
    assert(m);
    const n=Number(m[0]);
    assert.equal(n|0,n);
    at+=m[0].length;
    return n;
  }
  take(prefix);
  const result=text[at++];
  assert(result==='a'||result==='b');
  take(body+'return ');
  const published=at;
  take('f(');
  const args=[];
  for (const separator of [',',')']) {
    const nested=text.startsWith('g(',at);
    if (nested) take('g(');
    const add=text.startsWith('add(',at);
    if (add) take('add(');
    const id=text[at++];
    assert(id==='x'||id==='y');
    let k;
    if (add) { take(','); k=literal(); take(')'); }
    if (nested) take(')');
    const innerCount=at+1;
    take(separator);
    args.push({nested,id,k,innerCount,count:at+1});
  }
  assert.notEqual(args[0].nested,args[1].nested);
  take(' } return h(');
  const patched=at,x=literal();
  take(')');
  assert.equal(at,text.length);
  return {result,published,patched,x,calls:[{name:'f',args}]};
}

function reference(cwd,text) {
  const plan=parse(text);
  const {result,published,patched,x}=plan;
  const record=Buffer.alloc(300),targets=[],values=[];
  let pc=0,step=0,depth=0,site=0;
  const trace=(at,n)=>record.writeInt32LE(n,172+at);
  function emit(s) { const b=Buffer.from(s,'hex'); record.set(b,pc); pc+=b.length; }
  function word(n) { record.writeInt32LE(n,pc); pc+=4; }
  function push(id,remaining,count) {
    emit('50');
    [id,remaining,pc,count].forEach((v,j)=>trace(16*step+4*j,v));
    step++;
  }
  function call(dest) {
    if (dest!==33) targets.push([pc+14,'call',dest]);
    emit('41ffce7909b90500000041ff5720e8');
    word(dest-pc-4);
    emit('41ffc6');
  }
  emit('41be00020000e900000000554889e58b45');
  emit(result==='a' ? '18' : '10');
  emit('5dc21000554889e58b45105dc20800554889e58b451050');
  for (const [i,{nested,id,k,innerCount,count}] of plan.calls[0].args.entries()) {
    // The outer guard has not yet been charged. If the second argument
    // fails, exactly one earlier result remains on the runtime stack.
    const v=BigInt(x)+BigInt(k??0);
    if (!site && BigInt.asIntN(32,v)!==v) { depth=48+i*8; site=pc+25; }
    values.push(Number(v));
    const token=id==='x' ? 280 : 281;
    emit(id==='x' ? '8b4510' : '8b45f8');
    if (k!==undefined) { emit('50b8'); word(k); emit('89c25801d07109b90300000041ff5720'); }
    if (nested) {
      push(token,0,innerCount);
      trace(116,2-i);
      trace(120,pc);
      trace(124,k===undefined ? 7 : 8);
      call(22);
    }
    push(nested ? 263 : token,1-i,count);
  }
  call(11);
  emit('595dc20800');
  record.writeInt32LE(pc-11,7);
  [257,258,280,281,result==='a' ? 257 : 258,280,published,pc-4,
    pc,pc-11,4,patched,pc+6,259,259,262,263].forEach((v,i)=>trace(48+4*i,v));
  emit('b8'); word(x); emit('50'); call(33); emit('c3');
  const full=Buffer.from(record.subarray(0,pc));
  assert.deepEqual(assemble(cwd,plan),full);
  const output=Buffer.alloc(site ? 0 : 4);
  if (!site) output.writeInt32LE(values[result==='a' ? 0 : 1]);
  return {record,full,targets,depth,site,status:site ? 3 : 0,output,nested:true};
}

function validate(record,base) {
  assert.equal(record.length,300);
  const trace=at=>record.readInt32LE(172+at);
  const root=11+record.readInt32LE(7);
  assert([99,121,143].includes(root));
  assert.deepEqual([trace(80),trace(84),trace(88),trace(96)],[root,root-11,4,root+6]);
  assert.deepEqual([trace(108),trace(112)],[262,263]);
  assert([1,2].includes(trace(116)));
  let pc=0,step=0,count=trace(72);
  function expect(s) {
    assert.equal(record.toString('hex',pc,pc+s.length/2),s);
    pc+=s.length/2;
  }
  function invoke(dest) {
    expect('41ffce7909b90500000041ff5720e8');
    assert.equal(pc+4+record.readInt32LE(pc),dest);
    pc+=4;
    expect('41ffc6');
  }
  function push(id,left) {
    expect('50');
    const at=step++*16;
    assert.deepEqual([trace(at),trace(at+4),trace(at+8)],[id,left,pc]);
    assert(trace(at+12)>count);
    count=trace(at+12);
  }
  expect('41be00020000e9');
  pc+=4;
  expect('554889e58b45');
  assert([257,258].includes(trace(64)));
  expect(trace(64)===257 ? '18' : '10');
  expect('5dc21000554889e58b45105dc20800554889e58b451050');
  for (let left=2;left>0;left--) {
    const id=trace(16*step);
    assert([280,281].includes(id));
    expect(id===280 ? '8b4510' : '8b45f8');
    const add=record[pc+1]===184;
    if (add) { expect('50b8'); pc+=4; expect('89c25801d07109b90300000041ff5720'); }
    if (trace(116)===left) {
      assert.equal(trace(124),add ? 8 : 7);
      assert(base+trace(124)<=128);
      push(id,0);
      assert.equal(trace(120),pc);
      invoke(22);
      push(263,left-1);
    } else push(id,left-1);
  }
  invoke(11);
  expect('59');
  assert.equal(trace(76),pc);
  expect('5dc20800');
  assert.equal(pc,root);
  expect('b8'); pc+=4; expect('50'); invoke(33); expect('c3');
  assert(record.subarray(pc,172).every(v=>v===0));
  return record.subarray(0,pc);
}

module.exports=function fixtures(compile,interpret,execute) {
  const rows=[],trusted=new Map();
  function frame(text,base=0,cap=172,error=false) {
    const wire=Buffer.alloc(8210);
    wire.set([base,cap,82,78,83,66,1,1,error ? 3 : 0]);
    wire.writeUInt16LE(text.length,10);
    wire.write(text,14,'ascii');
    return wire;
  }
  const cwd=fs.mkdtempSync('/tmp/runelle-nest-ref-');
  let corrupt=0;
  try {
    for (const [inner,plain,x] of [
      ['x','y',-17],['y','add(x,7)',0],['add(y,1)','x',-1],
      ['add(x,1)','add(y,-2)',17],['add(y,-2147483648)','add(x,2147483647)',0],
      ['add(y,1)','add(x,2)',2147483647],['x','add(y,-1)',-2147483648],
      ['add(x,1)','y',2147483647],
    ]) for (const result of ['a','b']) for (const reverse of [false,true]) {
      const args=['g('+inner+')',plain];
      if (reverse) args.reverse();
      const text=prefix+result+body+'return f('+args.join(',')+') } return h('+x+')';
      const expected=reference(cwd,text);
      const {record,full}=expected;
      for (const host of [compile,interpret]) assert.deepEqual(host(Buffer.from(text)),{status:0,bytes:full});
      assert.deepEqual(validate(record,0),full);
      for (let i=0;i<full.length;i++) {
        const copy=Buffer.from(record);
        copy[i]^=1;
        assert.throws(()=>assert.deepEqual(validate(copy,0),full),assert.AssertionError);
        corrupt++;
      }
      trusted.set(rows.length,expected);
      const limit=128-record.readInt32LE(296);
      for (const base of [0,limit]) rows.push({input:frame(text,base,full.length),status:0,bytes:record});
    }
  } finally { fs.rmSync(cwd,{recursive:true,force:true}); }
  const successes=rows.length;
  const sample=prefix+'a'+body+'return f(g(add(x,1)),add(y,-2)) } return h(17)';
  const reject=(input,status=2)=>rows.push({input,status,bytes:Buffer.alloc(0)});
  for (const bad of ['f(x,y)','f(g(x),g(y))','f(g(g(x)),y)','g(f(x,y))','f(g(),y)',
    'f(g(x,y),x)','f(g(x))','f(x,g(y),x)','f(x,h(y))','f(f(x,y),y)','f(z(x),y)',
    'f(g(c),y)','f(g(a),x)','f(g(eq(x,y)),y)','f(g(read()),x)','f(g(x).a,x)',
    'f(g(add(x,2147483648)),y)','f(g(x),add(y,-2147483649))','f(g(x),)','f(x,g(y)']) {
    const text=prefix+'a'+body+'return '+bad+' } return h(17)';
    assert.throws(()=>parse(text),assert.AssertionError);
    assert.deepEqual(interpret(Buffer.from(text)),{status:2,bytes:Buffer.alloc(0)},text);
    reject(frame(text));
  }
  for (const [from,to] of [['return a','return g(a)'],['return c','return h(c)'],
    ['art g','art f'],['bind y=x','bind x=x'],['h(17)','h(g(1))']]) {
    const text=sample.replace(from,to);
    assert.throws(()=>parse(text),assert.AssertionError);
    assert.deepEqual(interpret(Buffer.from(text)),{status:2,bytes:Buffer.alloc(0)},text);
    reject(frame(text));
  }
  for (let cap=0;cap<172;cap++) reject(frame(sample,120,cap));
  for (let i=0;i<successes;i+=2) {
    const wire=Buffer.from(rows[i+1].input);
    wire[0]++;
    reject(wire);
  }
  reject(frame(sample,0,173));
  reject(frame(sample,0,172,true),3);
  reject(frame(sample.split('x,1')[0]+'x,2147483648',0,172,true));
  reject(frame(sample.split('x,1')[0]+'x,2147483647',0,172,true),3);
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
      assert.deepEqual([returns,traps],[20,12]);
      console.log('Nested runtime:',returns,'returns and',traps,'overflow traps,',corrupt,'unexecuted mutations');
      returns=traps=0;
    }
  }};
};
