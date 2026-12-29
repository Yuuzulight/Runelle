'use strict';
// Compiler-only traversal. The snapshots are fixed data in a separate
// read-only ELF segment. No caller-supplied code, pointers or file input.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {createHash}=require('node:crypto');
const {execFileSync,spawnSync}=require('node:child_process');
const env={PATH:'/usr/bin:/bin',LC_ALL:'C'};
const hash=b=>createHash('sha256').update(b).digest('hex');
const budgets=[0,1,2,3,254,255,256];
const all=Buffer.from(Array.from({length:256},(_,i)=>i));
const payloads=[Buffer.alloc(0),Buffer.of(0),Buffer.of(255),Buffer.of(128,0),
  Buffer.of(0,255,65),Buffer.from('art bump()'),all.subarray(0,254),all.subarray(0,255),all];

function program(lines,n) {
  // Lines 5–7 and 9–10 of the pinned bump. Even two EOF bumps
  // cannot reach the omitted >65537 guard with these 256-byte frames.
  return ['system limit '+n,...lines.slice(4,7),...lines.slice(8,10),
    'art f()->Int{bump() while add(get(0),1){bump()}bump() return get(0)}return f()'].join('\n');
}
function frame(text) {
  assert(text.length<=256);
  const b=Buffer.alloc(264);
  b.write('LST2');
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

// Independent closed form. The first bump is free. Each real byte
// requires a tick before the *next* read. Terminal errors precede put.
function model(n,data,error) {
  if (n<data.length) return [6,Buffer.alloc(0)];
  if (error) return [3,Buffer.alloc(0)];
  const output=Buffer.alloc(16);
  [-1,data.length+2,data.length,n-data.length].forEach((v,i)=>output.writeInt32LE(v,4*i));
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
    'bump:',...put(0,service(0)),...put(2,increment(2)),'mov eax,0','ret',
    'fn:',...invoke('bump'),'head:',...increment(0),'test eax,eax','{disp32} je done',
    'dec r13d','jns body','mov ecx,6','call [r15+32]','body:',...invoke('bump'),
    '{disp32} jmp head','done:',...invoke('bump'),...get(0),'ret','root:',...invoke('fn'),'ret',''];
  fs.writeFileSync(join(dir,'ref.S'),asm.join('\n'));
  run('as','--64','-o','ref.o','ref.S');
  assert.match(run('readelf','-r','ref.o').toString(),/no relocations/);
  run('objcopy','-O','binary','-j','.text','ref.o','ref.bin');
  const full=fs.readFileSync(join(dir,'ref.bin'));
  assert.equal(full.length,299);
  const report=Buffer.alloc(816);
  for (const [at,value] of [[0,87728],[4,262],[8,17],[12,122],[24,2],[28,4],[40,299]])
    report.writeUInt32LE(value,at);
  return Buffer.concat([report,full]);
}

function execute(record,expected,wire,result) {
  assert.deepEqual(record,expected);
  validateSnapshot(wire);
  const dir=fs.mkdtempSync('/tmp/runelle-cursor-');
  const run=tools(dir);
  const read=name=>fs.readFileSync(join(dir,name));
  try {
    const runtime=fs.readFileSync(join(__dirname,'cursor-runtime.S'));
    assert.equal(hash(runtime),'758788e8f69b6a2786ed1438df95e1c6262fcbc6a361446a7aacf4ca8b8ac913');
    fs.writeFileSync(join(dir,'runtime.S'),runtime,{flag:'wx'});
    fs.writeFileSync(join(dir,'verified.bin'),record.subarray(816),{flag:'wx'});
    fs.writeFileSync(join(dir,'snapshot.bin'),wire,{flag:'wx'});
    run('as','--64','-o','witness.o','runtime.S');
    run('objcopy','-O','binary','-j','.text','witness.o','object.text');
    run('objcopy','-O','binary','-j','.rodata','witness.o','object.data');
    assert.deepEqual(read('object.data'),wire);
    const text=read('object.text');
    assert.deepEqual(text.subarray(0,299),expected.subarray(816));
    assert.equal(hash(text.subarray(299)),'8e680146e560a0ea1db29efe7f3b5953b34f34f10eeea23b86a644bbb96e8e51');
    run('ld','-nostdlib','-z','noexecstack','-Ttext=0x401000','-o','witness','witness.o');
    for (const name of ['witness.o','witness']) assert.match(run('readelf','-r',name),/no relocations/);
    const ph=run('readelf','-lW','witness');
    assert.match(ph,/Entry point 0x40112b/);
    assert.match(ph,/There are 4 program headers/);
    assert.match(ph,/GNU_STACK.* RW /);
    const loads=ph.split('\n').filter(s=>/^  LOAD /.test(s)).map(s=>s.trim().split(/\s+/));
    assert.deepEqual(loads,[
      ['LOAD','0x000000','0x0000000000400000','0x0000000000400000','0x000120','0x000120','R','0x1000'],
      ['LOAD','0x001000','0x0000000000401000','0x0000000000401000','0x0005f9','0x0005f9','R','E','0x1000'],
      ['LOAD','0x002000','0x0000000000402000','0x0000000000402000','0x000108','0x000108','R','0x1000'],
    ]);
    const elf=read('witness');
    assert.deepEqual(elf.subarray(4096,4096+text.length),text);
    assert.deepEqual(elf.subarray(8192,8192+264),wire);
    const listing=run('objdump','-d','-Mintel','--no-show-raw-insn','witness');
    const ops=new Map();
    for (const [,address,op] of listing.matchAll(/^\s*([a-f0-9]+):\s+(.+)$/gm))
      ops.set(parseInt(address,16)-0x401000,op.trim().replace(/\s+/g,' '));
    const sys=[],services=[],control=[];
    for (const [pc,op] of ops) {
      assert(!/\(bad\)|\(null\)/.test(op));
      if (op==='syscall') sys.push(pc);
      if (pc<299 && op.includes('[')) {
        const m=/^call QWORD PTR \[r15\+0x(0|10|18|20)\]$/.exec(op);
        assert(m,op);
        services.push([pc,parseInt(m[1],16)]);
        continue;
      }
      if (!/^(?:j|call)/.test(op)) continue;
      const jump=/^(j\w+|call) ([0-9a-f]+) /.exec(op);
      assert(jump,op);
      const dest=parseInt(jump[2],16)-0x401000;
      assert(ops.has(dest));
      if (pc<299) control.push([pc,jump[1],dest]);
      else if (jump[1]==='call') assert.equal(dest,0);
      else assert(dest>=299);
    }
    assert.deepEqual(sys,[0x23c,0x5f5]);
    assert.deepEqual(services,[[27,0],[44,24],[69,16],[95,32],[108,24],[132,32],[155,16],
      [181,32],[203,32],[217,32],[244,32],[267,16],[286,32]]);
    assert.deepEqual(control,[[12,'jmp',276],[88,'jno',99],[125,'jns',136],[136,'call',17],
      [174,'jno',185],[187,'je',234],[196,'jns',207],[210,'jns',221],[221,'call',17],
      [229,'jmp',144],[237,'jns',248],[248,'call',17],[279,'jns',290],[290,'call',122]]);
    assert.equal(ops.get(193),'dec r13d');
    const r=spawnSync('./witness',[],{cwd:dir,env,stdio:['ignore','pipe','pipe'],timeout:2000,maxBuffer:64});
    if (r.error) throw r.error;
    assert.deepEqual([r.status,r.stdout,r.stderr.length],[...result,0]);
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
}

module.exports=function fixtures(compile,lines) {
  const rows=[];
  const dir=fs.mkdtempSync('/tmp/runelle-cursor-ref-');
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
    '72c981576d3199a0383a6eabaafe58efb95e568d30fff6555983644181972a4c');
  const validate=(b,_,i)=>assert.deepEqual(b,rows[i].bytes);
  for (let i=816;i<rows[0].bytes.length;i++) {
    const copy=Buffer.from(rows[0].bytes);
    copy[i]^=1;
    assert.throws(()=>validate(copy,null,0),assert.AssertionError);
  }
  const s=snapshot(Buffer.of(255),true);
  for (const b of [s.subarray(0,263),Buffer.concat([s,Buffer.of(0)])])
    assert.throws(()=>validateSnapshot(b),assert.AssertionError);
  for (const [at,v] of [[0,257],[0,0xffffffff],[4,2],[4,0xffffffff],[9,1],[260,1]]) {
    const copy=Buffer.from(s);
    copy.writeUInt32LE(v,at);
    assert.throws(()=>validateSnapshot(copy),assert.AssertionError);
  }
  const reject=input=>rows.push({input,status:2,bytes:Buffer.alloc(0)});
  const base=program(lines,2);
  for (const text of [program(lines,257),base.replace('limit 2',''),base.replace('read()','write(1)'),
    base.replace('get(0)','get(1)'),base.replace('put(0','put(2,0) put(3'),base.replace('get(2)','get(read())'),
    base.replace('while','while 0{}while')]) reject(frame(text));
  for (const text of [program(lines,-1),program(lines,2147483648),base.replace('read()','read(1)'),
    base.replace('read()','read('),base.replace('read()','read'),base.replace('bump() while','bump(1) while')]) {
    assert.equal(compile(Buffer.from(text)).status,2,text);
    reject(frame(text));
  }
  const input=frame(base);
  for (const i of [0,7,263]) reject(input.subarray(0,i));
  reject(Buffer.concat([input,Buffer.of(0)]));
  for (const [at,value] of [[0,0x3154534c],[4,0],[4,257],[260,1]]) {
    const b=Buffer.from(input);
    b.writeUInt32LE(value,at);
    reject(b);
  }
  const failures=rows.length-n;
  rows.push(...rows.slice(0,n));
  const counts={0:0,3:0,6:0};
  return {rows,validate,failures,successes:2*n,witness(i,record) {
    if (i>=n) return;
    for (const data of payloads) for (const error of [false,true]) {
      const result=model(budgets[i],data,error);
      execute(record,rows[i].bytes,snapshot(data,error),result);
      counts[result[0]]++;
    }
    if (i===n-1) console.log('Verified native snapshot bump outcomes',counts);
  }};
};
