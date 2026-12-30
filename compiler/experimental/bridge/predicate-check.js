'use strict';
// The two closed scanner images are the only executable fixtures.
// Standalone signed comparisons are byte and type checks only.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const execute=require('./snapshot-witness');
const env={PATH:'/usr/bin:/bin',LC_ALL:'C'};
const budgets=[0,256];

function program(lines,n) {
  return ['system limit '+n,lines[2],lines[12],
    'art main()->Int { put(0,read()) return space() }'].join('\n');
}
function frame(text) {
  assert(text.length<=256);
  const b=Buffer.alloc(264);
  b.write('LST4');
  b.writeUInt32LE(text.length,4);
  b.write(text,8,'ascii');
  return b;
}
function snapshot(data,error) {
  assert(Buffer.isBuffer(data) && data.length<=256 && typeof error==='boolean');
  const wire=Buffer.alloc(264);
  wire.writeUInt32LE(data.length);
  wire.writeUInt32LE(Number(error),4);
  data.copy(wire,8);
  return wire;
}
function validateSnapshot(b) {
  assert.equal(b.length,264);
  const len=b.readUInt32LE();
  assert(len<=256 && b.readUInt32LE(4)<=1);
  assert(b.subarray(8+len).every(v=>v===0));
}

function model(n,data,error) {
  if (!data.length && error) return [3,Buffer.alloc(0)];
  const ch=data.length ? data[0] : -1;
  const output=Buffer.alloc(16);
  [ch,Number([9,10,13,32].includes(ch)),Number(data.length>0),n]
    .forEach((v,i)=>output.writeInt32LE(v,4*i));
  return [0,output];
}
function reference(dir,n,pair,trailing=false) {
  const run=(cmd,...args)=>execFileSync(cmd,args,{cwd:dir,env,timeout:3000,maxBuffer:131072}).toString();
  const service=k=>['push r14','push r13','.byte 0x41,0xff,0x57,'+k,'pop r13','pop r14'];
  const invoke=label=>['dec r14d','jns 1f','mov ecx,5','call [r15+32]','1: call '+label,'inc r14d'];
  const eq=(lhs,rhs)=>[...lhs,'push rax','mov eax,'+rhs,'mov edx,eax','pop rax','cmp eax,edx','sete al','movzx eax,al'];
  const add=(lhs,rhs)=>[...lhs,'push rax',...rhs,'mov edx,eax','pop rax','add eax,edx',
    'jno 2f','mov ecx,3','call [r15+32]','2:'];
  const test=v=>eq(invoke('look'),v);
  const asm=['.intel_syntax noprefix','.text','mov r13d,'+n,'mov r14d,512','{disp32} jmp main'];
  if (pair) asm.push('main:',...eq(['mov eax,'+pair[0]],pair[1]),'ret');
  else asm.push('look:','mov eax,0','mov ecx,eax',...service(16),'ret',
    'space:',...add(add(test(32),test(9)),add(test(13),test(10))),'ret',
    'main:','mov eax,0','push rax',...service(0),'mov edx,eax','pop rax','mov ecx,eax',
    ...service(24),...invoke('space'),'ret');
  if (trailing) asm.push('look:','mov eax,0','mov ecx,eax',...service(16),'ret');
  fs.writeFileSync(join(dir,'ref.S'),asm.join('\n')+'\n');
  run('as','--64','-o','ref.o','ref.S');
  assert.match(run('readelf','-r','ref.o'),/no relocations/);
  run('objcopy','-O','binary','-j','.text','ref.o','ref.bin');
  const full=fs.readFileSync(join(dir,'ref.bin'));
  assert.equal(full.length,trailing ? 60 : pair ? 40 : 303);
  const report=Buffer.alloc(832);
  // Names, PCs, signatures, finished count, patched bytes, final tag and extent.
  const fields=trailing ? [[0,427566],[4,360],[12,17],[16,40],[36,2]] :
    pair ? [[0,427566],[12,17],[36,1],[52,63]] :
    [[0,360],[4,20448613],[8,427566],[12,17],[16,37],[20,245],[36,3]];
  for (const [at,value] of [...fields,[40,4],[56,full.length]]) report.writeUInt32LE(value,at);
  return Buffer.concat([report,full]);
}

module.exports=function fixtures(compile,lines) {
  const rows=[];
  const dir=fs.mkdtempSync('/tmp/runelle-predicate-');
  try {
    function match(text,bytes) {
      assert.deepEqual(compile(Buffer.from(text)),{status:0,bytes:bytes.subarray(832)});
      rows.push({input:frame(text),status:0,bytes});
    }
    for (const n of budgets) match(program(lines,n),reference(dir,n));
    for (const pair of [[-2147483648,-2147483648],[-2147483648,0],[-1,255],
      [0,0],[2147483647,-1],[2147483647,2147483647]]) {
      match('system limit 0 art main()->Int { return eq('+pair+') }',reference(dir,0,pair));
    }
    // The final declaration is not necessarily the entry point.
    match('system limit 0 art main()->Int { return eq(-1,-1) } '+lines[2],
      reference(dir,0,[-1,-1],true));
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
  const n=rows.length;
  const validate=(b,_,i)=>assert.deepEqual(b,rows[i].bytes);
  for (let i=0;i<rows[0].bytes.length;i++) {
    const copy=Buffer.from(rows[0].bytes);
    copy[i]^=1;
    assert.throws(()=>validate(copy,null,0),assert.AssertionError);
  }
  for (const [at,value] of [[0,257],[4,2],[9,1],[260,255]]) {
    const damaged=snapshot(Buffer.of(9),false);
    damaged.writeUInt32LE(value,at);
    assert.throws(()=>validateSnapshot(damaged),assert.AssertionError);
  }
  const reject=input=>rows.push({input,status:2,bytes:Buffer.alloc(0)});
  const base=program(lines,0);
  for (const text of [program(lines,257),base.replace('limit 0',''),base.replace('get(0)','get(1)'),
    base.replace('read()','write(1)'),base.replaceAll('eq(','lt('),base.replace('art main','art f()->Int{return 1} art main'),
    base.replace('art main','art other'),base.replace('return space()','return main()'),
    base.replace('return get(0)','return space()')]) reject(frame(text));
  for (const text of [program(lines,-1),program(lines,2147483648),base.replace('main()','main(x:Int)'),
    base+' art main()->Int{return 1}',base+' return 0',base.replace('32','2147483648'),
    base.replace('32','-2147483649'),base.replace('32',''),base.replace('32','32,0'),
    base.replace('32','unknown()'),base.replace('read()','read(1)'),base.replace('space() }','space(1) }'),
    base.replace('return get(0)','return eq(0,0)'),base.replace('main()','ch()')]) {
    assert.equal(compile(Buffer.from(text)).status,2,text);
    reject(frame(text));
  }
  const input=frame(base);
  for (const i of [0,7,263]) reject(input.subarray(0,i));
  reject(Buffer.concat([input,Buffer.of(0)]));
  for (const [at,value] of [[0,0x3354534c],[4,0],[4,257],[260,1]]) {
    const b=Buffer.from(input);
    b.writeUInt32LE(value,at);
    reject(b);
  }
  const failures=rows.length-n;
  rows.push(...rows.slice(0,n));
  return {rows,validate,failures,successes:2*n,witness(i,record) {
    if (i>=budgets.length) return;
    const samples=i ? [0,8,9,10,11,12,13,14,31,32,33,127,128,255] : Array.from({length:256},(_,j)=>j);
    const inputs=samples.map(v=>[Buffer.of(v),false]);
    inputs.push([Buffer.alloc(0),false],[Buffer.alloc(0),true],[Buffer.of(32,65),true],[Buffer.alloc(256,255),true]);
    let hits=0,errors=0;
    for (const [data,error] of inputs) {
      const result=model(budgets[i],data,error);
      execute(record,rows[i].bytes,snapshot(data,error),result,validateSnapshot,'predicate');
      if (result[0]) errors++;
      else hits+=result[1].readInt32LE(4);
    }
    assert.deepEqual([hits,errors],[5,1]);
    console.log(inputs.length,'native space() outcomes at budget',budgets[i]);
  }};
};
