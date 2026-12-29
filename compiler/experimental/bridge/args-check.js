'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {join} = require('node:path');
const {execFileSync} = require('node:child_process');
const prefix='system art f(a:Int,b:Int)->Int { return a } art g(x:Int)->Int { bind y=x return ';
const hex=s=>Buffer.from(s,'hex');

// Assemble complete fixed programs from fixture descriptors only.
function assemble(cwd,args,second=false,inputValue) {
  const lines=['.intel_syntax noprefix','.text','mov r14d,512','{disp32} jmp 2f',
    '1: push rbp','mov rbp,rsp',second ? 'mov eax,[rbp+16]' : 'mov eax,[rbp+24]','pop rbp','ret 16',
    '5: push rbp','mov rbp,rsp','mov eax,[rbp+16]','push rax'];
  for (const [name,k] of args) {
    lines.push(name==='x' ? 'mov eax,[rbp+16]' : 'mov eax,[rbp-8]');
    if (k!==undefined) lines.push('push rax','mov eax,'+k,'mov edx,eax','pop rax',
      'add eax,edx','jno 3f','mov ecx,3','call [r15+32]','3:');
    lines.push('push rax');
  }
  lines.push('dec r14d','jns 4f','mov ecx,5','call [r15+32]','4: call 1b','inc r14d',
    'pop rcx','pop rbp','ret 8');
  if (inputValue===undefined) lines.push('2: mov eax,0','ret');
  else {
    assert.equal(inputValue|0,inputValue);
    lines.push('2: mov eax,'+inputValue,'push rax','dec r14d','jns 6f','mov ecx,5',
      'call [r15+32]','6: call 5b','inc r14d','ret');
  }
  function run(tool,argv,input) {
    return execFileSync(tool,argv,{cwd,input,timeout:2000,maxBuffer:65536,
      env:{PATH:'/usr/bin:/bin',LC_ALL:'C'}});
  }
  run('as',['--64','-o','fixture.o'],lines.join('\n')+'\n');
  assert.match(run('readelf',['-r','fixture.o']).toString(),/no relocations/);
  run('objcopy',['-O','binary','-j','.text','fixture.o','fixture.bin']);
  return fs.readFileSync(join(cwd,'fixture.bin'));
}

function reference(args,pad) {
  let text='f(';
  const record=Buffer.alloc(127);
  let pc=0;
  function emit(s) { const b=hex(s); record.set(b,pc); pc+=b.length; }
  for (const [i,[name,k]] of args.entries()) {
    text+=(k===undefined ? name : 'add('+name+','+k+')')+(i ? ')' : ',');
    emit(name==='x' ? '8b4510' : '8b45f8');
    if (k!==undefined) {
      emit('50b8');
      record.writeInt32LE(k,pc);
      pc+=4;
      emit('89c25801d07109b90300000041ff5720');
    }
    emit('50');
    const next=i ? ' ' : args[1].length===2 ? 'a' : args[1][0];
    const trace=[name==='x' ? 280 : 281,1-i,30+pc,text.length+1,i ? 41 : 44,next.charCodeAt(0)];
    trace.forEach((v,j)=>record.writeInt32LE(v,79+24*i+4*j));
  }
  text+=' }';
  if (pad) text=text.padEnd(8193);
  emit('41ffce7909b90500000041ff5720e8');
  record.writeInt32LE(11-(30+pc+4),pc);
  pc+=4;
  emit('41ffc6595dc20800');
  const header=hex('41be00020000e900000000554889e58b45185dc21000554889e58b451050');
  header.writeInt32LE(19+pc,7);
  const bytes=record.subarray(0,pc);
  return {text,bytes,record,full:Buffer.concat([header,bytes,hex('b800000000c3')])};
}

// Decode only the two known shapes. This is a data inspection, including
// depth and overflow trap destinations. No returned code runs here.
function validate(record,base) {
  assert.equal(record.length,127);
  let pc=0,count=0;
  const constants=[];
  function expect(s) {
    assert.deepEqual(record.subarray(pc,pc+s.length/2),hex(s));
    pc+=s.length/2;
  }
  for (let i=0;i<2;i++) {
    const at=79+24*i;
    const token=record.readInt32LE(at);
    assert([280,281].includes(token));
    expect(token===280 ? '8b4510' : '8b45f8');
    const add=record[pc+1]===184;
    assert(base+(add ? 5 : 4)<=128);
    if (add) {
      expect('50b8');
      constants.push(record.readInt32LE(pc));
      pc+=4;
      expect('89c25801d07109b90300000041ff5720');
    } else constants.push(0);
    expect('50');
    assert.equal(record.readInt32LE(at+4),1-i);
    assert.equal(record.readInt32LE(at+8),30+pc);
    assert(record.readInt32LE(at+12)>count);
    count=record.readInt32LE(at+12);
    assert.equal(record.readInt32LE(at+16),i ? 41 : 44);
  }
  expect('41ffce7909b90500000041ff5720e8');
  assert.equal(30+pc+4+record.readInt32LE(pc),11);
  pc+=4;
  expect('41ffc6595dc20800');
  assert(record.subarray(pc,79).every(v=>!v));
  return constants;
}

// y is bound to x. Compare the decoded Int32 overflow condition with
// exact source arithmetic, including both additions competing with depth.
function faults(record,args,second=false,offset=24) {
  assert(offset===16 || offset===24);
  const constants=validate(record,0);
  for (const x of [-2147483648,-1,0,1,2147483647]) for (const depth of [0,1,512]) {
    const sums=args.map(([,k])=>BigInt(x)+BigInt(k??0));
    const first=sums.findIndex(v=>BigInt.asIntN(32,v)!==v);
    const expected=first>=0 ? [3,first] : depth ? [0,Number(sums[second ? 1 : 0]),depth] : [5];
    const stack=[];
    for (const k of constants) {
      const result=(x+k)|0;
      if (((x^result)&(k^result))<0) break;
      stack.push(result);
    }
    const observed=stack.length<2 ? [3,stack.length] : depth ? [0,stack[(24-offset)/8],depth] : [5];
    assert.deepEqual(observed,expected);
  }
}

module.exports=function fixtures(compile,interpret) {
  const rows=[];
  function frame(text,base=0,cap=109,error=false) {
    const wire=Buffer.alloc(8210);
    wire.set([base,cap,82,78,83,66,1,1,error ? 3 : 0]);
    wire.writeUInt16LE(text.length,10);
    wire.write(text,14,'ascii');
    return wire;
  }
  const cwd=fs.mkdtempSync('/tmp/runelle-args-');
  try {
    function positive(args,pad=false) {
      const {text,bytes,record,full}=reference(args,pad);
      assert.deepEqual(compile(Buffer.from(prefix+text+' return 0')),{status:0,bytes:full});
      assert.deepEqual(interpret(Buffer.from(text)),{status:0,bytes});
      assert.deepEqual(assemble(cwd,args),full);
      faults(record,args);
      for (const base of [0, args.every(a=>a.length===1) ? 124 : 123]) {
        validate(record,base);
        rows.push({input:frame(text,base,30+bytes.length),status:0,bytes:record});
      }
    }
    const choices=[['x',1],['y',-1],['x'],['y'],['x',-2147483648],['y',2147483647],['y',0]];
    for (const left of choices) for (const right of choices) positive([left,right]);
    positive([choices[0],choices[1]],true);
  } finally { fs.rmSync(cwd,{recursive:true,force:true}); }
  const successes=rows.length;
  for (const p of [2,3,12,13,14,19,25,28,39,51,54,57,66,67,70,73,74,76,77,79,83,87,91,95,103,107,111,115,119]) {
    const copy=Buffer.from(rows[0].bytes);
    copy[p]^=128;
    if (p===91 || p===115) copy.writeInt32LE(-1,p);
    assert.throws(()=>validate(copy,0),assert.AssertionError);
  }
  const reject=(input,status=2)=>rows.push({input,status,bytes:Buffer.alloc(0)});
  for (const call of ['f()','f(x)','f(x,y,x)','f(,y)','f(x,)','f(x y)','g(x,y)','h(x,y)',
    'f(z,y)','f(x,a)','f(x,f(x,y))','f(x,1)','f(x,read())','f(eq(x,1),y)','f(add(x,),y)',
    'f(add(y,2147483648),x)','f(x,add(y,-2147483649))','f(x,add(z,1))','f(add(x,y),x)',
    'f(add(add(x,1),1),x)','f(x.y,y)','f(x,y).a','f(x,y) x','f(x,y))']) {
    const text=call+' }';
    assert.deepEqual(interpret(Buffer.from(text)),{status:2,bytes:Buffer.alloc(0)},text);
    reject(frame(text));
  }
  for (const call of ['f()','f(x)','f(x,y,x)','f(z,y)','f(eq(x,1),y)','f(x,add(y,2147483648))'])
    assert.deepEqual(compile(Buffer.from(prefix+call+' } return 0')),{status:2,bytes:Buffer.alloc(0)});
  const longest='f(add(x,-2147483648),add(y,2147483647)) }';
  for (let cap=0;cap<109;cap++) reject(frame(longest,123,cap));
  for (let i=0;i<longest.length;i++) reject(frame(longest.slice(0,i)));
  for (const base of [124,125,126,127,128,129]) reject(frame(longest,base));
  reject(frame('f(x,y) }',125));
  reject(frame(longest,0,110));
  reject(frame(longest.padEnd(8194)));
  for (const [partial,status] of [['f(add(x,2147483648',2],['f(add(x,2147483647',3],
    ['f(x,add(y,-2147483649',2],['f(x,add(y,-2147483648',3],['f(z,y',2],
    ['f(x,y,1',2],['f(x,y)',3],[longest,3]]) reject(frame(partial,0,109,true),status);
  const failures=rows.length-successes;
  rows.push(...rows.slice(0,successes));
  return {rows,successes:successes*2,failures,validate};
};

module.exports.oracles = {assemble,reference,validate,faults};
