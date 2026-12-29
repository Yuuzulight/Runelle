'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const hex=s=>Buffer.from(s,'hex');
const prefix='system art f(a:Int,b:Int)->Int { return ';
const body=' } art g(c:Int)->Int { return c } art h(x:Int)->Int { bind y=x ';

// Independent source admission for just the fixed names and grammar.
function parse(text) {
  assert(text.startsWith(prefix));
  let at=prefix.length;
  const result=text[at++];
  assert(['a','b'].includes(result));
  function take(s) { assert(text.startsWith(s,at)); at+=s.length; }
  function literal() {
    const m=/^-?\d+/.exec(text.slice(at));
    assert(m);
    at+=m[0].length;
    const k=Number(m[0]);
    assert.equal(k|0,k);
    return k;
  }
  take(body);
  const published=at+2;
  function call() {
    const name=text[at++];
    assert(name==='f' || name==='g');
    take('(');
    const args=[],arity=name==='f' ? 2 : 1;
    for (let i=0;i<arity;i++) {
      const add=text.startsWith('add(',at);
      if (add) take('add(');
      const id=text[at++];
      assert(id==='x' || id==='y');
      let k;
      if (add) { take(','); k=literal(); take(')'); }
      take(i+1===arity ? ')' : ',');
      args.push({id,k,count:at+1});
    }
    return {name,args};
  }
  const first=call();
  take(' return ');
  const last=call();
  assert.notEqual(first.name,last.name);
  take(' } return h(');
  const patched=at;
  const x=literal();
  take(')');
  assert.equal(at,text.length);
  return {result,calls:[first,last],x,published,patched};
}

function assemble(cwd,{result,calls,x}) {
  const lines=['.intel_syntax noprefix','.text','mov r14d,512','{disp32} jmp .Lroot',
    '.Lf: push rbp','mov rbp,rsp',result==='a' ? 'mov eax,[rbp+24]' : 'mov eax,[rbp+16]',
    'pop rbp','ret 16','.Lg: push rbp','mov rbp,rsp','mov eax,[rbp+16]','pop rbp','ret 8',
    '.Lh: push rbp','mov rbp,rsp','mov eax,[rbp+16]','push rax'];
  function invoke(name) {
    lines.push('dec r14d','jns 1f','mov ecx,5','call [r15+32]','1: call .L'+name,'inc r14d');
  }
  function operand(arg) {
    if (arg.args) return emitCall(arg);
    if (arg.literal!==undefined) {
      assert.equal(arg.literal|0,arg.literal);
      lines.push('mov eax,'+arg.literal);
      return;
    }
    const {id,k,nested}=arg;
    lines.push(id==='x' ? 'mov eax,[rbp+16]' : 'mov eax,[rbp-8]');
    if (k!==undefined) lines.push('push rax','mov eax,'+k,'mov edx,eax','pop rax',
      'add eax,edx','jno 2f','mov ecx,3','call [r15+32]','2:');
    if (nested) { lines.push('push rax'); invoke('g'); }
  }
  function emitCall({name,args}) {
    if (['add','sub','mul','shr'].includes(name)) {
      operand(args[0]);
      lines.push('push rax');
      operand(args[1]);
      if (name==='shr') {
        lines.push('mov edx,eax','pop rax','mov ecx,edx','shr eax,cl');
        return;
      }
      lines.push('mov edx,eax','pop rax',({add:'add',sub:'sub',mul:'imul'})[name]+' eax,edx',
        'jno 2f','mov ecx,3','call [r15+32]','2:');
      return;
    }
    assert(name==='f'||name==='g');
    for (const arg of args) { operand(arg); lines.push('push rax'); }
    invoke(name);
  }
  calls.forEach(emitCall);
  lines.push('pop rcx','pop rbp','ret 8','.Lroot: mov eax,'+x,'push rax');
  invoke('h');
  lines.push('ret');
  const run=(tool,argv,input)=>execFileSync(tool,argv,{cwd,input,timeout:2000,maxBuffer:65536,
    env:{PATH:'/usr/bin:/bin',LC_ALL:'C'}});
  run('as',['--64','-o','ref.o'],lines.join('\n')+'\n');
  assert.match(run('readelf',['-r','ref.o']).toString(),/no relocations/);
  run('objcopy',['-O','binary','-j','.text','ref.o','ref.bin']);
  return fs.readFileSync(join(cwd,'ref.bin'));
}

// Build the complete byte and state oracle separately from GNU assembly.
// Continue modeling emission after a runtime overflow, preserving only
// the first trap. A returning sibling leaves no pending arguments.
function reference(cwd,text) {
  const plan=parse(text);
  const {result,calls,x,published,patched}=plan;
  const record=Buffer.alloc(313),targets=[];
  let pc=0,step=0,depth=0,site=0,answer;
  const trace=(at,v)=>record.writeInt32LE(v,197+at);
  function emit(s) { const b=hex(s); record.set(b,pc); pc+=b.length; }
  function word(v) { record.writeInt32LE(v,pc); pc+=4; }
  function invoke(dest) {
    emit('41ffce7909b90500000041ff5720e8');
    word(dest-(pc+4));
    emit('41ffc6');
  }
  emit('41be00020000e900000000554889e58b45');
  emit(result==='a' ? '18' : '10');
  emit('5dc21000554889e58b45105dc20800554889e58b451050');
  for (const [j,{name,args}] of calls.entries()) {
    const values=[];
    for (const [i,{id,k,count}] of args.entries()) {
      const v=BigInt(x)+BigInt(k??0);
      if (!site && BigInt.asIntN(32,v)!==v) { depth=48+i*8; site=pc+25; }
      values.push(Number(v));
      emit(id==='x' ? '8b4510' : '8b45f8');
      if (k!==undefined) { emit('50b8'); word(k); emit('89c25801d07109b90300000041ff5720'); }
      emit('50');
      [id==='x' ? 280 : 281,args.length-i-1,pc,count].forEach((v,p)=>trace(step*16+4*p,v));
      step++;
    }
    const dest=name==='f' ? 11 : 22;
    trace(108+4*j,name==='f' ? 262 : 263);
    targets.push([pc+14,'call',dest]);
    invoke(dest);
    answer=values[name==='f' && result==='b' ? 1 : 0];
  }
  emit('595dc20800');
  record.writeInt32LE(pc-11,7);
  [257,258,280,281,result==='a' ? 257 : 258,280,published,pc-4,
    pc,pc-11,4,patched,pc+6,259,259].forEach((v,i)=>trace(48+4*i,v));
  emit('b8'); word(x); emit('50'); invoke(33); emit('c3');
  const full=Buffer.from(record.subarray(0,pc));
  assert.deepEqual(assemble(cwd,plan),full);
  const output=Buffer.alloc(site ? 0 : 4);
  if (!site) output.writeInt32LE(answer);
  return {record,full,targets,depth,site,status:site ? 3 : 0,output};
}

function validate(record,base) {
  assert.equal(record.length,313);
  const trace=at=>record.readInt32LE(197+at);
  const start=11+record.readInt32LE(7);
  assert([102,124,146,168].includes(start));
  assert.equal(trace(80),start);
  assert.equal(trace(84),start-11);
  assert.equal(trace(88),4);
  assert.equal(trace(96),start+6);
  const names=[trace(108),trace(112)];
  assert.deepEqual(names.slice().sort(),[262,263]);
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
  expect('41be00020000e9');
  pc+=4;
  expect('554889e58b45');
  assert([257,258].includes(trace(64)));
  expect(trace(64)===257 ? '18' : '10');
  expect('5dc21000554889e58b45105dc20800554889e58b451050');
  for (const name of names) {
    for (let left=name===262 ? 2 : 1;left;left--) {
      const at=step++*16;
      assert([280,281].includes(trace(at)));
      expect(trace(at)===280 ? '8b4510' : '8b45f8');
      const add=record[pc+1]===184;
      assert(base+(add ? 5 : 4)<=128);
      if (add) { expect('50b8'); pc+=4; expect('89c25801d07109b90300000041ff5720'); }
      expect('50');
      assert.equal(trace(at+4),left-1);
      assert.equal(trace(at+8),pc);
      assert(trace(at+12)>count);
      count=trace(at+12);
    }
    invoke(name===262 ? 11 : 22);
  }
  expect('59');
  assert.equal(trace(76),pc);
  expect('5dc20800');
  assert.equal(pc,start);
  expect('b8'); pc+=4; expect('50'); invoke(33); expect('c3');
  assert(record.subarray(pc,197).every(v=>v===0));
  return record.subarray(0,pc);
}

module.exports=function fixtures(compile,interpret,execute) {
  const rows=[],trusted=new Map();
  const frame=(text,base=0,cap=197,error=false)=>{
    const wire=Buffer.alloc(8210);
    wire.set([base,cap,82,78,83,66,1,1,error ? 3 : 0]);
    wire.writeUInt16LE(text.length,10);
    wire.write(text,14,'ascii');
    return wire;
  };
  const cwd=fs.mkdtempSync('/tmp/runelle-graph-ref-');
  let corrupt=0;
  try {
    for (const [pair,single,x] of [
      ['x,y','y',-17],['add(x,1),y','x',0],
      ['add(y,1),add(x,-2)','add(y,7)',17],
      ['x,add(y,2147483647)','add(x,-2147483648)',0],
      ['add(y,1),add(x,2)','add(y,3)',2147483647],
      ['x,add(y,-1)','y',-2147483648],
      ['x,y','add(x,1)',2147483647],
    ]) for (const result of ['a','b']) for (const reverse of [false,true]) {
      const calls=['f('+pair+')','g('+single+')'];
      if (reverse) calls.reverse();
      const text=prefix+result+body+calls.join(' return ')+' } return h('+x+')';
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
      for (const base of [0,123]) rows.push({input:frame(text,base,full.length),status:0,bytes:record});
    }
  } finally { fs.rmSync(cwd,{recursive:true,force:true}); }
  const successes=rows.length;
  const sample=prefix+'a'+body+'f(add(x,1),add(y,-2)) return g(add(y,7)) } return h(17)';
  const reject=(input,status=2)=>rows.push({input,status,bytes:Buffer.alloc(0)});
  for (const [from,to] of [['art g','art f'],['art g','art z'],['art h','art g'],
    ['return a','return g(a)'],['return c','return g(c)'],['return c','return h(c)'],
    ['return c','return b'],['c:Int','c:Bool'],['c:Int','c:Int,d:Int'],['bind y=x','bind x=x'],
    ['bind y=x','bind y=c'],['bind y=x','bind y=y'],['f(add(x,1),add(y,-2))','g(x)'],
    ['f(add(x,1),add(y,-2))','f(x)'],['f(add(x,1),add(y,-2))','h(x)'],
    ['f(add(x,1),add(y,-2))','f(x,g(y))'],['g(add(y,7))','g(x,y)'],['g(add(y,7))','f(x,y)'],
    ['g(add(y,7))','z(x)'],['g(add(y,7))','h(y)'],['g(add(y,7))','g(c)'],
    ['g(add(y,7))','g(eq(x,y))'],['g(add(y,7))','g(add(y,2147483648))'],
    ['h(17)','f(1,2)'],['h(17)','g(1)'],['h(17)','h(1,2)'],['h(17)','h(read())']]) {
    const text=sample.replace(from,to);
    assert.throws(()=>parse(text),assert.AssertionError);
    assert.deepEqual(interpret(Buffer.from(text)),{status:2,bytes:Buffer.alloc(0)},text);
    reject(frame(text));
  }
  for (let cap=0;cap<197;cap++) reject(frame(sample,123,cap));
  for (const base of [124,125,126,127,128,129]) reject(frame(sample,base));
  reject(frame(sample,0,198));
  reject(frame(sample,0,197,true),3);
  reject(frame(sample.replace('17)','2147483648'),0,197,true));
  reject(frame(sample.replace('17)','2147483647'),0,197,true),3);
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
      assert.deepEqual([returns,traps],[16,12]);
      console.log('Graph runtime:',returns,'returns and',traps,'overflow traps,',corrupt,'unexecuted mutations');
      // The same fixture closure is replayed in a second fresh directory.
      returns=traps=0;
    }
  }};
};

module.exports.oracles={assemble,prefix,body};
