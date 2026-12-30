'use strict';
// Fixed five-declaration scanner closure. Source and runtime data have
// independent limits. No supplied instruction bytes or caller pointers.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const execute=require('./snapshot-witness');
const env={PATH:'/usr/bin:/bin',LC_ALL:'C'};
const budgets=[0,1,4,255,256];
const capacity=349;
function program(lines,n) {
  return ['system limit '+n,lines[1],lines[2],...lines.slice(4,10),lines[12],
    'art main()->Int { bump()',lines[29],'return ch() }'].join('\n');
}
function frame(text) {
  assert(/^[\x00-\x7f]*$/.test(text) && text.length<=capacity);
  const b=Buffer.alloc(8+capacity);
  b.write('LST5');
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

// Closed form for the first non-space. The initial read is free.
// A missing tick prevents the next read, including a terminal error.
function model(n,data,error) {
  const at=data.findIndex(ch=>![9,10,13,32].includes(ch));
  const skipped=at<0 ? data.length : at;
  if (skipped>n) return [6,Buffer.alloc(0)];
  if (at<0 && error) return [3,Buffer.alloc(0)];
  const output=Buffer.alloc(16);
  [at<0 ? -1 : data[at],skipped+1,Math.min(skipped+1,data.length),n-skipped]
    .forEach((v,i)=>output.writeInt32LE(v,4*i));
  return [0,output];
}
function reference(dir,n,kind,pair) {
  const run=(cmd,...args)=>execFileSync(cmd,args,{cwd:dir,env,timeout:3000,maxBuffer:131072}).toString();
  const service=k=>['push r14','push r13','.byte 0x41,0xff,0x57,'+k,'pop r13','pop r14'];
  const invoke=label=>['dec r14d','jns 1f','mov ecx,5','call [r15+32]','1: call '+label,'inc r14d'];
  const eq=(lhs,rhs)=>[...lhs,'push rax','mov eax,'+rhs,'mov edx,eax','pop rax','cmp eax,edx','sete al','movzx eax,al'];
  const add=(lhs,rhs)=>[...lhs,'push rax',...rhs,'mov edx,eax','pop rax','add eax,edx',
    'jno 2f','mov ecx,3','call [r15+32]','2:'];
  const test=v=>eq(invoke('look'),v);
  const asm=['.intel_syntax noprefix','.text','mov r13d,'+n,'mov r14d,512','{disp32} jmp main'];
  const get=k=>['mov eax,'+k,'mov ecx,eax',...service(16)];
  const put=(k,body)=>['mov eax,'+k,'push rax',...body,'mov edx,eax','pop rax','mov ecx,eax',...service(24)];
  const insert=[];
  const token=kind==='tok';
  const extra=token ? 20 : kind ? pair ? 17 : 85 : 0;
  if (token) insert.push('classify:',...get(1),'ret');
  else if (kind) {
    const [low,high]=kind==='alpha' ? [96,123] : [47,58];
    const lt=(left,right)=>[...left,'push rax',...right,'mov edx,eax','pop rax','cmp eax,edx','setl al','movzx eax,al'];
    const literal=x=>['mov eax,'+x];
    const left=pair ? literal(pair[0]) : lt(literal(low),invoke('look'));
    const right=pair ? literal(pair[1]) : lt(invoke('look'),literal(high));
    insert.push('classify:',...left,'push rax',...right,'mov edx,eax','pop rax','and eax,edx','ret');
  }
  asm.push('bad:','mov eax,2','mov ecx,eax',...service(32),'ret',
    'look:',...get(0),'ret','bump:',...put(0,service(0)),...put(2,add(get(2),['mov eax,1'])),
    'mov eax,65537','push rax',...get(2),'mov edx,eax','pop rax','cmp eax,edx',
    'setl al','movzx eax,al','test eax,eax','{disp32} je ok',...invoke('bad'),
    '{disp32} jmp ok','ok:','mov eax,0','ret',
    'space:',...add(add(test(32),test(9)),add(test(13),test(10))),'ret',
    ...insert,'main:',...invoke('bump'),'head:',...invoke('space'),'test eax,eax','{disp32} je done',
    'dec r13d','jns body','mov ecx,6','call [r15+32]','body:',...invoke('bump'),
    '{disp32} jmp head','done:',
    ...(token ? put(1,pair==='tokch' ? invoke('look') : ['mov eax,'+(pair==='tokzero'?0:-1)]) : []),
    ...invoke(kind ? 'classify' : 'look'),'ret');
  fs.writeFileSync(join(dir,'ref.S'),asm.join('\n')+'\n');
  run('as','--64','-o','ref.o','ref.S');
  assert.match(run('readelf','-r','ref.o'),/no relocations/);
  run('objcopy','-O','binary','-j','.text','ref.o','ref.bin');
  const full=fs.readFileSync(join(dir,'ref.bin'));
  assert.equal(full.length,557+extra+(token ? pair==='tokch' ? 45 : 28 : 0));
  const report=Buffer.alloc(864);
  // Names, offsets, nullary signatures, finished and patched counts.
  const fields=kind ? [2340,360,87728,20448613,token?21227:kind==='alpha'?1458689:4496948,427566,17,37,57,233,441,441+extra,0,0,0,0,0,0,6,4]
    : [2340,360,87728,20448613,427566,17,37,57,233,441,0,0,0,0,0,5,4];
  fields.forEach((value,i)=>report.writeUInt32LE(value,4*i));
  report.writeUInt32LE(full.length,88);
  return Buffer.concat([report,full]);
}

module.exports=function fixtures(compile,lines) {
  const rows=[];
  const dir=fs.mkdtempSync('/tmp/runelle-walk-');
  try {
    for (const n of budgets) {
      const text=program(lines,n),bytes=reference(dir,n);
      assert.deepEqual(compile(Buffer.from(text)),{status:0,bytes:bytes.subarray(864)});
      rows.push({input:frame(text),status:0,bytes});
    }
    const padded=program(lines,0)+' ';
    assert.equal(padded.length,capacity-1);
    assert.deepEqual(compile(Buffer.from(padded)),{status:0,bytes:rows[0].bytes.subarray(864)});
    rows.push({input:frame(padded),status:0,bytes:rows[0].bytes});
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
  const base=program(lines,256);
  assert.equal(base.length,capacity);
  assert.throws(()=>frame(base+' '),assert.AssertionError);
  assert.equal(compile(Buffer.from(base+' ')).status,0);
  const input=frame(base);
  for (const i of [0,7,input.length-1]) reject(input.subarray(0,i));
  reject(Buffer.concat([input,Buffer.of(32)]));
  for (const [at,value] of [[0,0x3454534c],[4,0],[4,capacity-1],[4,capacity+1],[4,0xffffffff]]) {
    const b=Buffer.from(input);
    b.writeUInt32LE(value,at);
    reject(b);
  }
  const small=base.replace(/\s+/g,' ').replace(/ \{/g,'{').replace(/\} /g,'}');
  // Well-formed bootstrap programs outside this five-slot profile.
  for (const text of [small+' art f()->Int{return 0}',
    small.replace('art bad()->Int{ return abort(2) }','').replace('bad()','abort(2)'),
    small.replace(/if lt.*?else\s*\{\}/,''),small.replaceAll('space()', 'ws()')]) {
    assert.notEqual(text,small);
    assert.equal(compile(Buffer.from(text)).status,0);
    reject(frame(text));
  }
  for (const text of [program(lines,257),small.replace('limit 256',''),small.replace('get(0)','get(1)'),
    small.replace('read()','write(1)'),small.replace('abort(2)','abort(0)'),
    small.replace(lines[29].trim().replace(' {','{'),''),
    small.replace('while','while 0{}while'),small.replace('main','other')]) reject(frame(text));
  for (const text of [program(lines,-1),small.replace('main()','main(x:Int)'),small.replace('main()','bad()'),
    small.replace('return ch()','return z()'),small.replace('read()','read(1)'),small.replace('65537','2147483648'),
    small.replace('space()','ch()'),small.replace('return ch()','return ch(1)')]) {
    assert.equal(compile(Buffer.from(text)).status,2,text);
    reject(frame(text));
  }
  const failures=rows.length-n;
  rows.push(...rows.slice(0,n));
  return {rows,validate,failures,successes:2*n,witness(i,record) {
    if (i>=budgets.length) return;
    const data=[Buffer.alloc(0),Buffer.of(0),Buffer.of(255),Buffer.of(11),Buffer.of(12),
      Buffer.from('a '),Buffer.of(9),Buffer.of(32,0,32),Buffer.from('\r\n a'),
      Buffer.from(' \t\r\n'),Buffer.from(' \t\r\nX '),Buffer.from(' \t\r\n '),
      Buffer.alloc(255,32),Buffer.concat([Buffer.alloc(255,9),Buffer.of(128)]),Buffer.alloc(256,13)];
    const counts={0:0,3:0,6:0};
    for (const bytes of data) for (const error of [false,true]) {
      const result=model(budgets[i],bytes,error);
      execute(record,rows[i].bytes,snapshot(bytes,error),result,validateSnapshot,'walk');
      counts[result[0]]++;
    }
    assert.deepEqual([counts[0],counts[3],counts[6]],[[11,1,18],[14,2,14],[19,3,8],[23,5,2],[24,6,0]][i]);
    console.log('Native whitespace skip at budget',budgets[i],counts);
  }};
};
module.exports.helpers={snapshot,validateSnapshot,model,reference};
