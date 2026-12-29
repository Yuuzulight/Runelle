'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {join} = require('node:path');
const {execFileSync} = require('node:child_process');
const {model,program} = require('./param-check');

// Assemble fixed literals, not any input text or returned bytes. Neither
// object nor fragment is passed to a linker or an execution entry point.
function assemble(cwd,names,source,result,args) {
  const load = name=>'mov eax,DWORD PTR [rbp+'+(name==='tmp' ? -8 : 8*(1+names.length-names.indexOf(name)))+']';
  const lines = ['.intel_syntax noprefix','.text','mov r14d,512','{disp32} jmp 2f',
    '1: push rbp','mov rbp,rsp'];
  if (source) lines.push(load(source),'push rax');
  lines.push(load(result));
  if (source) lines.push('pop rcx');
  lines.push('pop rbp','ret '+(8*args.length),'2:');
  for (const x of args) lines.push('mov eax,'+x,'push rax');
  lines.push('dec r14d','jns 3f','mov ecx,5','call [r15+32]','3: call 1b','inc r14d','ret');
  function run(tool,argv,input) {
    return execFileSync(tool,argv,{cwd,input,timeout:2000,maxBuffer:65536,
      env:{PATH:'/usr/bin:/bin',LC_ALL:'C'}});
  }
  run('as',['--64','-o','fixture.o'],lines.join('\n')+'\n');
  assert.match(run('readelf',['-r','fixture.o']).toString(),/no relocations/);
  run('objcopy',['-O','binary','-j','.text','fixture.o','fixture.bin']);
  return fs.readFileSync(join(cwd,'fixture.bin'));
}

// Rebase the callee observations, then derive the caller cursor from
// the known source spelling. Only the final scan reads the EOF sentinel.
function reference(names,source,result,args,base,pad) {
  const inner=model(names,source,result,base);
  const suffix=' return f('+args.join(',')+')';
  let prefix='system art f';
  if (pad) prefix=prefix.padStart(8193-inner.text.length-suffix.length);
  const text=prefix+inner.text+suffix;
  const bytes=program(inner.bytes,args);
  const record=Buffer.alloc(1930);
  record.set(bytes);
  inner.record.copy(record,74,16);
  let at=74;
  while (record.readInt32LE(at+4)) {
    record.writeInt32LE(record.readInt32LE(at+8)+11,at+8);
    if (record.readInt32LE(at+16)===-1) record.writeInt32LE(32,at+16);
    record.writeInt32LE(record.readInt32LE(at+20)+prefix.length,at+20);
    at+=24;
  }
  if (source) for (const p of [1614,1622]) record.writeInt32LE(record.readInt32LE(p)+11,p);
  let pc=11+inner.bytes.length, pos=text.lastIndexOf('(');
  function event(depth,slot,tok) {
    for (const x of [base+depth,slot,pc,tok,text.charCodeAt(pos)||-1,pos+1]) {
      record.writeInt32LE(x,at);
      at+=4;
    }
  }
  event(1,262,262);
  pos++;
  const first=args[0]<0 ? 45 : 0;
  if (first) pos++;
  event(2,11,first);
  event(3,args.length,first);
  for (let i=0;i<args.length;i++) {
    pc+=6;
    pos=i+1===args.length ? text.length : text.indexOf(',',pos)+1;
    const offset=1874+12*i;
    record.writeInt32LE(args.length-i-1,offset);
    record.writeInt32LE(pc,offset+4);
    record.writeInt32LE(pos+1,offset+8);
  }
  event(2,0,41);
  pc+=22;
  event(1,11,41);
  event(0,0,-1);
  return {text,record,bytes};
}

function validate(record,base) {
  assert.equal(record.length,1930);
  const start=11+record.readInt32LE(7);
  assert(start===22 || start===27);
  const n=record.readUInt16LE(start-2)/8;
  assert(Number.isInteger(n) && n>=1 && n<=4);
  assert.deepEqual([...record.subarray(start-4,start-2)],[93,194]);
  const guard=start+6*n;
  assert.equal(record.subarray(guard,guard+15).toString('hex'),'41ffce7909b90500000041ff5720e8');
  assert.equal(guard+19+record.readInt32LE(guard+15),11);
  assert.equal(record.subarray(guard+19,guard+23).toString('hex'),'41ffc6c3');
  let count=0;
  for (let i=0;i<n;i++) {
    const p=1874+12*i;
    assert.equal(record[start+i*6],184);
    assert.equal(record[start+i*6+5],80);
    assert.equal(record.readInt32LE(p),n-i-1);
    assert.equal(record.readInt32LE(p+4),start+6*(i+1));
    assert(record.readInt32LE(p+8)>count);
    count=record.readInt32LE(p+8);
  }
  let at=74+48*(n+(start===22 ? 1 : 3));
  for (const [d,v] of [[1,262],[2,11],[3,n],[2,0],[1,11],[0,0]]) {
    assert(base+d<=128);
    assert.equal(record.readInt32LE(at),base+d);
    assert.equal(record.readInt32LE(at+4),v);
    at+=24;
  }
}

module.exports = function fixtures(compile,interpret) {
  const rows=[];
  function frame(text,base=0,capacity=74,error=false) {
    const wire=Buffer.alloc(8210);
    wire.set([base,capacity,82,78,83,66,1,1,error ? 3 : 0]);
    wire.writeUInt16LE(text.length,10);
    wire.write(text,14,'ascii');
    return wire;
  }
  const cwd=fs.mkdtempSync('/tmp/runelle-caller-');
  let longest;
  try {
    function positive(names,source,result,args,pad=false) {
      const {text,bytes}=reference(names,source,result,args,0,pad);
      if (bytes.length===74 && !pad) longest=text;
      assert.deepEqual(compile(Buffer.from(text)),{status:0,bytes});
      assert.deepEqual(interpret(Buffer.from(text)),{status:0,bytes});
      assert.deepEqual(assemble(cwd,names,source,result,args),bytes);
      for (const base of [0,125]) {
        const {record}=reference(names,source,result,args,base,pad);
        validate(record,base);
        rows.push({input:frame(text,base,bytes.length),status:0,bytes:record});
      }
    }
    for (let n=1;n<=4;n++) {
      const names=['a','aa','b','c'].slice(0,n);
      const args=[-2147483648,17,-3,2147483647].slice(0,n);
      for (const name of names) {
        positive(names,null,name,args);
        positive(names,name,'tmp',args);
      }
      positive(names,names[0],names[n-1],args);
      positive(names,null,names[0],[0,2147483647,-1,-2147483648].slice(0,n));
    }
    positive(['a','b','c','d'],'d','tmp',[-2147483648,17,-3,2147483647],true);
  } finally { fs.rmSync(cwd,{recursive:true,force:true}); }
  const successes=rows.length;
  const sample=rows[0].bytes;
  for (const [pos,value] of [[7,0],[20,40],[27,0],[28,0],[44,0],[43,2147483647],
    [43,-2147483648],[47,0],[74+24*5+4,12],[74+24*6,129],[1874,1],[1878,1],[1882,-1]]) {
    const copy=Buffer.from(sample);
    copy.writeInt32LE(value,pos);
    assert.throws(()=>validate(copy,0),assert.AssertionError);
  }
  const def='system art f(a:Int,b:Int)->Int { return a } return ';
  const reject=(input,status=2)=>rows.push({input,status,bytes:Buffer.alloc(0)});
  for (const call of ['g(1,2)','f()','f(1)','f(1,2,3)','f(1,)','f(,2)','f(1 2)',
    'f(1,2','f(1,2))','f(1,2) x','f(-,1)','f(2147483648,1)','f(1,-2147483649)',
    'f(1,a)','f(f(1,2),2)','f(1,read())','f(eq(1,1),2)','f(1,2).x']) {
    const text=def+call;
    assert.deepEqual(interpret(Buffer.from(text)),{status:2,bytes:Buffer.alloc(0)},text);
    reject(frame(text));
  }
  for (const call of ['g(1,2)','f()','f(1)','f(1,2,3)','f(eq(1,1),2)'])
    assert.deepEqual(compile(Buffer.from(def+call)),{status:2,bytes:Buffer.alloc(0)});
  for (let cap=0;cap<74;cap++) reject(frame(longest,125,cap));
  for (let i=0;i<longest.length;i++) reject(frame(longest.slice(0,i)));
  for (const base of [126,127,128,129]) reject(frame(longest,base));
  reject(frame(longest,0,75));
  reject(frame(longest.padStart(8194)));
  for (const [partial,status] of [['f(2147483648',2],['f(2147483647',3],
    ['f(1,-2147483649',2],['f(1,-2147483648',3],['g(1',2],['g(',3],
    ['f(1,2)',3],['f(1,2,3',2]]) reject(frame(def+partial,0,74,true),status);
  const failures=rows.length-successes;
  rows.push(...rows.slice(0,successes));
  return {rows,successes:successes*2,failures,validate};
};
