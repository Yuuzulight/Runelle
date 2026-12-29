'use strict';
// Compiler-only traversal. The snapshots are fixed data in a separate
// read-only ELF segment. No caller-supplied code, pointers or file input.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {createHash}=require('node:crypto');
const {execFileSync}=require('node:child_process');
const env={PATH:'/usr/bin:/bin',LC_ALL:'C'};
const hash=b=>createHash('sha256').update(b).digest('hex');
const budgets=[0,256];
const all=Buffer.from(Array.from({length:256},(_,i)=>255-i));
const payloads=[Buffer.alloc(0),Buffer.of(0),Buffer.of(32,9),Buffer.of(128),all];
const checkpoints=[0,1,65535,65536,65537];

function program(lines,n) {
  return ['system limit '+n,lines[1],...lines.slice(4,10),'return bump()'].join('\n');
}
function frame(text) {
  assert(text.length<=256);
  const b=Buffer.alloc(264);
  b.write('LST3');
  b.writeUInt32LE(text.length,4);
  b.write(text,8,'ascii');
  return b;
}
function snapshot(data,error,count) {
  assert(Buffer.isBuffer(data) && data.length<=256 && typeof error==='boolean');
  assert(checkpoints.includes(count));
  const wire=Buffer.alloc(268);
  wire.writeUInt32LE(data.length);
  wire.writeUInt32LE(Number(error),4);
  wire.writeUInt32LE(count,8);
  data.copy(wire,12);
  return wire;
}
function validateSnapshot(b) {
  assert.equal(b.length,268);
  const len=b.readUInt32LE();
  assert(len<=256 && b.readUInt32LE(4)<=1);
  assert(b.readUInt32LE(8)<=65537);
  assert(b.subarray(12+len).every(v=>v===0));
}

// A checkpoint counts completed bumps. A pending terminal error only
// fires when no bytes remain. EOF is a successful read for the guard.
function model(n,data,error,count) {
  if (!data.length && error) return [3,Buffer.alloc(0)];
  if (count===65537) return [2,Buffer.alloc(0)];
  const output=Buffer.alloc(16);
  [data.length ? data[0] : -1,count+1,Number(data.length>0),n].forEach((v,i)=>output.writeInt32LE(v,4*i));
  return [0,output];
}
function tools(cwd) {
  return (cmd,...args)=>execFileSync(cmd,args,{cwd,env,timeout:3000,maxBuffer:131072}).toString();
}
function reference(dir,n) {
  assert(budgets.includes(n));
  const run=tools(dir);
  const service=k=>['push r14','push r13','.byte 0x41,0xff,0x57,'+k,'pop r13','pop r14'];
  const get=k=>['mov eax,'+k,'mov ecx,eax',...service(16)];
  const put=(k,body)=>['mov eax,'+k,'push rax',...body,'mov edx,eax','pop rax','mov ecx,eax',...service(24)];
  const increment=k=>[...get(k),'push rax','mov eax,1','mov edx,eax','pop rax','add eax,edx',
    'jno 1f','mov ecx,3','call [r15+32]','1:'];
  const invoke=label=>['dec r14d','jns 2f','mov ecx,5','call [r15+32]','2: call '+label,'inc r14d'];
  const asm=['.intel_syntax noprefix','.text','mov r13d,'+n,'mov r14d,512','{disp32} jmp root',
    'bad:','mov eax,2','mov ecx,eax',...service(32),'ret',
    'bump:',...put(0,service(0)),...put(2,increment(2)),'mov eax,65537','push rax',...get(2),
    'mov edx,eax','pop rax','cmp eax,edx','setl al','movzx eax,al','test eax,eax','{disp32} je done',
    ...invoke('bad'),'{disp32} jmp done','done:','mov eax,0','ret','root:',...invoke('bump'),'ret',''];
  fs.writeFileSync(join(dir,'ref.S'),asm.join('\n'));
  run('as','--64','-o','ref.o','ref.S');
  assert.match(run('readelf','-r','ref.o').toString(),/no relocations/);
  run('objcopy','-O','binary','-j','.text','ref.o','ref.bin');
  const full=fs.readFileSync(join(dir,'ref.bin'));
  assert.equal(full.length,236);
  const report=Buffer.alloc(816);
  for (const [at,value] of [[0,2340],[4,87728],[8,17],[12,37],[24,2],[28,4],[40,236]])
    report.writeUInt32LE(value,at);
  return Buffer.concat([report,full]);
}

const execute=require('./snapshot-witness');

module.exports=function fixtures(compile,lines) {
  const rows=[];
  const dir=fs.mkdtempSync('/tmp/runelle-guard-ref-');
  try {
    for (const n of budgets) {
      const text=program(lines,n);
      const bytes=reference(dir,n);
      assert.deepEqual(compile(Buffer.from(text)),{status:0,bytes:bytes.subarray(816)});
      rows.push({input:frame(text),status:0,bytes});
    }
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
  const n=rows.length;
  assert.equal(hash(Buffer.concat(rows.map(r=>r.bytes.subarray(816)))),
    'b1247d2a289b6d450e6bcad332114b05eb115a17e00c83bde0d1a20ceff6e6f6');
  const validate=(b,_,i)=>assert.deepEqual(b,rows[i].bytes);
  for (let i=816;i<rows[0].bytes.length;i++) {
    const copy=Buffer.from(rows[0].bytes);
    copy[i]^=1;
    assert.throws(()=>validate(copy,null,0),assert.AssertionError);
  }
  const s=snapshot(Buffer.of(255),true,0);
  for (const b of [s.subarray(0,267),Buffer.concat([s,Buffer.of(0)])])
    assert.throws(()=>validateSnapshot(b),assert.AssertionError);
  for (const [at,v] of [[0,257],[0,0xffffffff],[4,2],[4,0xffffffff],[8,65538],[8,0xffffffff],[13,1],[264,1]]) {
    const copy=Buffer.from(s);
    copy.writeUInt32LE(v,at);
    assert.throws(()=>validateSnapshot(copy),assert.AssertionError);
  }
  const reject=input=>rows.push({input,status:2,bytes:Buffer.alloc(0)});
  const base=program(lines,2);
  for (const text of [program(lines,257),base.replace('limit 2',''),base.replace('read()','write(1)'),
    base.replace('get(2)','get(1)'),base.replace('put(0','put(2,0) put(3'),base.replace('get(2)','get(read())'),
    base.replace('abort(2)','abort(0)'),base.replace('lt(','sub(')]) reject(frame(text));
  for (const text of [program(lines,-1),program(lines,2147483648),base.replace('read()','read(1)'),
    base.replace('read()','read('),base.replace('read()','read'),base.replace('return bump()','return bump(1)')]) {
    assert.equal(compile(Buffer.from(text)).status,2,text);
    reject(frame(text));
  }
  // The full compiler records Bool arithmetic in space(), requiring
  // a main declaration. The restricted compiler lacks eq and main.
  const space=['system limit 0',lines[2],lines[12]].join('\n');
  const main=space+'\nart main()->Int { put(0,read()) return space() }';
  assert.equal(compile(Buffer.from(main)).status,0);
  assert.equal(compile(Buffer.from(space+'\nreturn space()')).status,2);
  reject(frame(main));
  const input=frame(base);
  for (const i of [0,7,263]) reject(input.subarray(0,i));
  reject(Buffer.concat([input,Buffer.of(0)]));
  for (const [at,value] of [[0,0x3254534c],[4,0],[4,257],[260,1]]) {
    const b=Buffer.from(input);
    b.writeUInt32LE(value,at);
    reject(b);
  }
  const failures=rows.length-n;
  rows.push(...rows.slice(0,n));
  let counts;
  return {rows,validate,failures,successes:2*n,witness(i,record) {
    if (i===0) counts={0:0,2:0,3:0};
    if (i>=n) return;
    for (const count of checkpoints) for (const data of payloads) for (const error of [false,true]) {
      const result=model(budgets[i],data,error,count);
      execute(record,rows[i].bytes,snapshot(data,error,count),result,validateSnapshot,true);
      counts[result[0]]++;
    }
    if (i===n-1) {
      assert.deepEqual(counts,{0:72,2:18,3:10});
      console.log('Verified full native bump guard outcomes',counts);
    }
  }};
};
