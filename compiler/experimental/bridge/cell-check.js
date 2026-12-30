'use strict';
// Compiler-only state. No source, cell address or image comes from outside
// this fixed family. The lookahead countdown is synthetic, without read().
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {createHash}=require('node:crypto');
const {execFileSync,spawnSync}=require('node:child_process');
const env={PATH:'/usr/bin:/bin',LC_ALL:'C'};
const hash=b=>createHash('sha256').update(b).digest('hex');
const program=(budget,ch,count)=>'system limit '+budget+' art f()->Int{put(0,'+ch+') put(2,'+count+
  ') while get(0){put(0,sub(get(0),1)) put(2,add(get(2),1))}return get(2)}return f()';
const cases=[
  [0,0,0],[256,0,258],[0,1,0],[1,1,0],[1,2,0],[2,2,0],[3,2,7],
  [254,255,0],[255,255,0],[256,255,3],[256,255,4],
  [0,1,258],[1,1,258],[1,2,257],[2,2,257],[2,2,256],
];

function frame(text) {
  assert(text.length<=256);
  const b=Buffer.alloc(264);
  b.write('LST1');
  b.writeUInt32LE(text.length,4);
  b.write(text,8,'ascii');
  return b;
}
function model(budget,ch,count) {
  for (const [n,max] of [[budget,256],[ch,255],[count,258]])
    assert(Number.isInteger(n) && n>=0 && n<=max);
  while (ch) {
    if (!budget) return [6,Buffer.alloc(0)];
    budget--;
    ch--;
    if (count===258) return [2,Buffer.alloc(0)];
    count++;
  }
  const out=Buffer.alloc(12);
  [ch,count,budget].forEach((v,i)=>out.writeInt32LE(v,4*i));
  return [0,out];
}
function tools(cwd) {
  return (cmd,...args)=>execFileSync(cmd,args,{cwd,env,timeout:3000,maxBuffer:131072}).toString();
}
function reference(dir,budget,ch,count) {
  const run=tools(dir);
  const service=k=>['push r14','push r13','call [r15+'+k+']','pop r13','pop r14'];
  const lit=v=>'mov eax,'+v;
  const get=k=>[lit(k),'mov ecx,eax',...service(16)];
  const put=(k,body)=>[lit(k),'push rax',...body,'mov edx,eax','pop rax','mov ecx,eax',...service(24)];
  const change=(k,op)=>put(k,[...get(k),'push rax',lit(1),'mov edx,eax','pop rax',
    op+' eax,edx','jno 1f','mov ecx,3','call [r15+32]','1:']);
  const asm=['.intel_syntax noprefix','.text','mov r13d,'+budget,'mov r14d,512','{disp32} jmp root',
    'fn:',...put(0,[lit(ch)]),...put(2,[lit(count)]),'head:',...get(0),'test eax,eax','{disp32} je done',
    'dec r13d','jns body','mov ecx,6','call [r15+32]','body:',...change(0,'sub'),...change(2,'add'),
    '{disp32} jmp head','done:',...get(2),'ret','root: dec r14d','jns invoke','mov ecx,5',
    'call [r15+32]','invoke: call fn','inc r14d','ret',''];
  fs.writeFileSync(join(dir,'ref.S'),asm.join('\n'));
  run('as','--64','-o','ref.o','ref.S');
  assert.match(run('readelf','-r','ref.o'),/no relocations/);
  run('objcopy','-O','binary','-j','.text','ref.o','ref.bin');
  const full=fs.readFileSync(join(dir,'ref.bin'));
  assert.equal(full.length,290);
  const report=Buffer.alloc(816);
  for (const [at,n] of [[0,262],[8,17],[24,1],[28,4],[40,290]]) report.writeUInt32LE(n,at);
  return Buffer.concat([report,full]);
}

function execute(record,expected) {
  assert.deepEqual(record,expected.bytes);
  const dir=fs.mkdtempSync('/tmp/runelle-cells-');
  const run=tools(dir);
  const read=name=>fs.readFileSync(join(dir,name));
  try {
    const runtime=fs.readFileSync(join(__dirname,'cell-runtime.S'));
    assert.equal(hash(runtime),'8dee4b621ae94050006427ca967992a972d7f4484ebe5cc9b490ba1791b338b6');
    fs.writeFileSync(join(dir,'runtime.S'),runtime,{flag:'wx'});
    fs.writeFileSync(join(dir,'verified.bin'),record.subarray(816),{flag:'wx'});
    run('as','--64','-o','witness.o','runtime.S');
    run('objcopy','-O','binary','-j','.text','witness.o','object.text');
    const text=read('object.text');
    assert.deepEqual(text.subarray(0,290),expected.bytes.subarray(816));
    assert.equal(hash(text.subarray(290)),'da75e3bf361e28f33400fe4b67b314197185bf0040d74507d9e60f891b3dc742');
    run('ld','-nostdlib','-z','noexecstack','-Ttext=0x401000','-o','witness','witness.o');
    for (const name of ['witness.o','witness']) assert.match(run('readelf','-r',name),/no relocations/);
    const ph=run('readelf','-lW','witness');
    assert.match(ph,/Entry point 0x401122/);
    assert.match(ph,/There are 3 program headers/);
    assert.match(ph,/GNU_STACK.* RW /);
    const loads=ph.split('\n').filter(s=>/^  LOAD /.test(s));
    assert.equal(loads.length,2);
    assert.match(loads[0],/ R +0x1000$/);
    assert.deepEqual(loads[1].trim().split(/\s+/),['LOAD','0x001000','0x0000000000401000',
      '0x0000000000401000','0x000552','0x000552','R','E','0x1000']);
    assert.deepEqual(read('witness').subarray(4096,4096+text.length),text);
    const listing=run('objdump','-d','-Mintel','--no-show-raw-insn','witness');
    const ops=new Map();
    for (const [,address,op] of listing.matchAll(/^\s*([a-f0-9]+):\s+(.+)$/gm))
      ops.set(parseInt(address,16)-0x401000,op.trim().replace(/\s+/g,' '));
    const sys=[],services=[],control=[];
    for (const [pc,op] of ops) {
      assert(!/\(bad\)|\(null\)/.test(op));
      if (op==='syscall') sys.push(pc);
      if (pc<290 && op.includes('[')) {
        const m=/^call QWORD PTR \[r15\+0x(10|18|20)\]$/.exec(op);
        assert(m,op);
        services.push([pc,parseInt(m[1],16)]);
        continue;
      }
      if (!/^(?:j|call)/.test(op)) continue;
      const jump=/^(j\w+|call) ([0-9a-f]+) /.exec(op);
      assert(jump,op);
      const dest=parseInt(jump[2],16)-0x401000;
      assert(ops.has(dest));
      if (pc<290) control.push([pc,jump[1],dest]);
      else if (jump[1]==='call') assert.equal(dest,0);
      else assert(dest>=290);
    }
    assert.deepEqual(sys,[0x1e6,0x54e]);
    assert.deepEqual(services,[[37,24],[65,24],[84,16],[110,32],[131,16],[157,32],
      [170,24],[195,16],[221,32],[234,24],[258,16],[277,32]]);
    assert.deepEqual(control,[[12,'jmp',267],[94,'je',247],[103,'jns',114],[150,'jno',161],
      [214,'jno',225],[242,'jmp',73],[270,'jns',281],[281,'call',17]]);
    assert.equal(ops.get(100),'dec r13d');
    const r=spawnSync('./witness',[],{cwd:dir,env,stdio:['ignore','pipe','pipe'],timeout:2000,maxBuffer:64});
    if (r.error) throw r.error;
    assert.deepEqual([r.status,r.stdout,r.stderr.length],[...expected.result,0]);
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
}

module.exports=function fixtures(compile) {
  const rows=[];
  const dir=fs.mkdtempSync('/tmp/runelle-cell-reference-');
  try {
    for (const args of cases) {
      const result=model(...args);
      const text=program(...args);
      const bytes=reference(dir,...args);
      assert.deepEqual(compile(Buffer.from(text)),{status:0,bytes:bytes.subarray(816)});
      rows.push({input:frame(text),status:0,bytes,result});
    }
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
  const n=rows.length;
  assert.equal(hash(Buffer.concat(rows.map(r=>r.bytes.subarray(816)))),
    'c2ed5dad3e385c4ce780c051684d25c0a3d0afc944354c14e2d8eff3f96baae3');
  const validate=(b,_,i)=>assert.deepEqual(b,rows[i].bytes);
  for (let i=816;i<rows[0].bytes.length;i++) {
    const b=Buffer.from(rows[0].bytes);
    b[i]^=1;
    assert.throws(()=>validate(b,null,0),assert.AssertionError);
  }
  for (const args of [[-1,1,0],[257,1,0],[1,-1,0],[1,256,0],[1,1,-1],[1,1,259]])
    assert.throws(()=>model(...args),assert.AssertionError);
  const reject=input=>rows.push({input,status:2,bytes:Buffer.alloc(0)});
  const base=program(2,2,0);
  for (const k of ['1','3','20','-1','65536','get(0)','add(0,0)']) {
    for (const text of [base.replace('get(0)','get('+k+')'),base.replace('put(0','put('+k)]) {
      assert.equal(compile(Buffer.from(text)).status,0);
      reject(frame(text));
    }
  }
  for (const text of [program(257,1,0),base.replace('limit 2 ',''),base.replace('get(0)','read()'),
    base.replace('put(0,2)','write(2)'),base.replace('add(','mul('),base.replace('while','while 0{}while')])
    reject(frame(text));
  for (const text of [program(-1,2,0),program(2,2147483648,0),base.replace('get(0)','get()'),
    base.replace('put(0,2)','put(0)'),base.replace('get(2)','get(2,1)'),base.replace('sub(','sub(,')]) {
    assert.equal(compile(Buffer.from(text)).status,2,text);
    reject(frame(text));
  }
  const input=frame(base);
  for (const i of [0,7,263]) reject(input.subarray(0,i));
  reject(Buffer.concat([input,Buffer.of(0)]));
  for (const [at,value] of [[0,0x3956494c],[4,0],[4,257],[260,1]]) {
    const b=Buffer.from(input);
    b.writeUInt32LE(value,at);
    reject(b);
  }
  const failures=rows.length-n;
  rows.push(...rows.slice(0,n));
  return {rows,validate,failures,successes:2*n,witness(i,record) {
    if (i>=n) return;
    execute(record,rows[i]);
    if (i===n-1) console.log('Verified cell success, exhaustion and capacity refusals',
      [0,6,2].map(status=>rows.slice(0,n).filter(r=>r.result[0]===status).length));
  }};
};
