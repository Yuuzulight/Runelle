'use strict';
// Private compiler-owned limit lowering. No caller-selected source or code.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {createHash}=require('node:crypto');
const {execFileSync,spawnSync}=require('node:child_process');
const {decode}=require('./hosted');
const stack=require('./stack-check');
const env={PATH:'/usr/bin:/bin',LC_ALL:'C'};
const hash=b=>createHash('sha256').update(b).digest('hex');
const budgets=[0,1,2,255,256,2147483647];
const sites=[
  [24,32],[44,16],[63,0],[80,24],[105,16],[130,-3],[144,24],[169,16],
  [205,-5],[238,-5],[278,-5],[319,-3],[334,-5],[374,-5],[415,-3],
  [431,-3],[446,-5],[476,-6],[490,-5],[523,-5],[545,-5],[567,-5],
  [589,-5],[611,-5],
];
function scanner(compiler,n) {
  const l=compiler.toString().split('\n');
  return Buffer.from(['system limit '+n,l[1],l[2],...l.slice(4,10),l[12],
    'art skip()->Int {',l[29],' return 0','}',
    'art main()->Int { bump() skip() bump() skip() return ch() }'].join('\n'));
}
function lowering(template) {
  assert.equal(hash(template),'fb03d805de521b6b6f2f0462aa7ec1eecc94776c97ab49f66bc2a2d036b9e1b6');
  // Compare even the copied spans before any rewriting. The four limit
  // bytes are matched as bytes, with no signed reconstruction or wrap.
  const checks=[];
  for (const [i,v] of template.entries()) {
    if (i===2) checks.push('put(0,6)');
    if (i<2 || i>=6) checks.push('put(1,'+v+') take()');
  }
  const match=n=>[0,1,2,3].map(i=>'eq(get('+(66+i)+'),'+((n>>>(8*i))&255)+')')
    .reduce((a,b)=>'band('+a+','+b+')');
  const allowed=budgets.map(match).reduce((a,b)=>'add('+a+','+b+')');
  const base=fs.readFileSync(join(__dirname,'mixed-lower.runelle'),'utf8');
  const lines=base.split('\n');
  // Limited ABI services save R14 then R13 and restore in reverse.
  // Direct services preserve both. Keep every original PC unchanged.
  const head=lines.slice(0,57).join('\n')
    .replace('put(1,86) take()','put(1,86) take() put(1,65) take() put(1,85) take()')
    .replace('put(1,94) return take()','put(1,93) take() put(1,65) take() put(1,94) return take()')
    .replace('near() pad()','near() pad() emit() emit() emit() emit()');
  const body=[resize(head),'if '+allowed+' {}else{bad()}',...checks,
    'put(0,0)',...sites.map(([pc,k])=>'put(4,'+pc+') put(7,'+k+') bind()'),
    ...lines.slice(-7).map(resize)];
  function resize(s) { return s.replaceAll('6975','629').replaceAll('7007','661').replaceAll('7100','704'); }
  return Buffer.from(body.join('\n'));
}

function tools(cwd) {
  return (cmd,...args)=>execFileSync(cmd,args,{cwd,env,timeout:3000,maxBuffer:131072}).toString();
}
function reference(dir,n,raw) {
  const run=tools(dir);
  run('as','--64','--defsym','budget='+n,'--defsym','RAW='+Number(raw),'-o','ref.o','ref.S');
  assert.match(run('readelf','-r','ref.o'),/no relocations/);
  run('objcopy','-O','binary','-j','.text','ref.o','ref.bin');
  const bytes=fs.readFileSync(join(dir,'ref.bin'));
  assert.equal(bytes.length,629);
  return bytes;
}
function processBytes(dir,file,input,status=0,cap=4096) {
  const r=spawnSync('./'+file,[],{cwd:dir,env,input,timeout:3000,maxBuffer:cap});
  if (r.error) throw r.error;
  assert.deepEqual([r.status,r.stderr.length],[status,0],file);
  if (status) assert.equal(r.stdout.length,0);
  return r.stdout;
}
function link(dir,full,expected) {
  const run=tools(dir);
  const read=name=>fs.readFileSync(join(dir,name));
  assert.deepEqual(full,expected);
  fs.writeFileSync(join(dir,'scan.bin'),full);
  run('as','--64','-o','witness.o','runtime.S');
  run('objcopy','-O','binary','-j','.text','witness.o','object.text');
  const text=read('object.text');
  assert.deepEqual(text.subarray(0,629),expected);
  assert.equal(hash(text.subarray(629)),'1cb21e0961f91063194a27ba7f4a20bde70b22c51f763c7117f4fc226b82a538');
  run('ld','-nostdlib','-z','noexecstack','-Ttext=0x401000','-o','witness','witness.o');
  for (const name of ['witness.o','witness']) assert.match(run('readelf','-r',name),/no relocations/);
  const ph=run('readelf','-lW','witness');
  assert.match(ph,/Entry point 0x40136d/);
  assert.match(ph,/There are 3 program headers/);
  assert.match(ph,/GNU_STACK.* RW /);
  const loads=ph.split('\n').filter(s=>/^  LOAD /.test(s));
  assert.equal(loads.length,2);
  assert.match(loads[0],/ R +0x1000$/);
  assert.deepEqual(loads[1].trim().split(/\s+/),['LOAD','0x001000','0x0000000000401000',
    '0x0000000000401000','0x000457','0x000457','R','E','0x1000']);
  assert.deepEqual(read('witness').subarray(4096,4096+text.length),text);
  const listing=run('objdump','-d','-Mintel','--no-show-raw-insn','witness');
  const ops=new Map();
  for (const [,address,op] of listing.matchAll(/^\s*([a-f0-9]+):\s+(.+)$/gm))
    ops.set(parseInt(address,16)-0x401000,op.trim().replace(/\s+/g,' '));
  const sys=[],services=[],back=[];
  for (const [pc,op] of ops) {
    assert(!/\(bad\)|\(null\)/.test(op));
    if (op==='syscall') sys.push(pc);
    if (pc<629) assert(!op.includes('['));
    if (!/^(?:j|call)/.test(op)) continue;
    const jump=/^(j\w+|call) ([a-f0-9]+) /.exec(op);
    assert(jump,op);
    const dest=parseInt(jump[2],16)-0x401000;
    assert(ops.has(dest));
    if (pc<629 && dest>=629) services.push([pc,jump[1],dest]);
    if (pc<629 && dest<pc && jump[1]!=='call') back.push([pc,dest]);
  }
  assert.deepEqual(sys,[0x39f,0x425,0x445,0x453]);
  assert.deepEqual(services,sites.map(([pc,k])=>k<0 ? [pc+4,'jmp',661] : [pc,'call',629+k]));
  assert.deepEqual(back,[[507,441]]);
  assert.equal(ops.get(471),'dec r13d');
  assert.match(ops.get(465),/^je 401200 /);
  assert.match(ops.get(474),/^jns 4011e5 /);
  assert.equal(ops.get(476),'push 0x6');
  return hash(read('witness'));
}

// Two calls to the first loop of scan(), separated by a bump over
// the first delimiter. EOF counts as a bump but does not move the cursor.
function model(n,bytes,error) {
  let cursor=0,reads=0,ch;
  for (let pass=0;pass<2;pass++) {
    for (;;) {
      if (cursor===bytes.length && error) return [3,Buffer.alloc(0)];
      ch=cursor===bytes.length ? -1 : bytes[cursor++];
      reads++;
      if (![9,10,13,32].includes(ch)) break;
      if (n===0) return [6,Buffer.alloc(0)];
      n--;
    }
  }
  const out=Buffer.alloc(16);
  [ch,reads,cursor,n].forEach((v,i)=>out.writeInt32LE(v,i*4));
  return [0,out];
}
function frame(data,error) {
  assert(data.length<=256);
  const bytes=Buffer.alloc(264);
  bytes.writeUInt32LE(data.length);
  bytes.writeUInt32LE(Number(error),4);
  data.copy(bytes,8);
  return bytes;
}
function runCases(dir,n) {
  const inputs=['','a','ab',' a','a ','a b',' a b','  a  b','\t\r\n x\t!','\0\xff','\xff\0',
    ' '.repeat(255),' '.repeat(256),' '.repeat(127)+'x'+' '.repeat(128),'X'+' '.repeat(254)+'Y',''];
  const counts=[0,0,0];
  for (const s of inputs) for (const error of [false,true]) {
    const bytes=Buffer.from(s,'latin1');
    const [status,out]=model(n,bytes,error);
    const result=processBytes(dir,'witness',frame(bytes,error),status,16);
    assert.deepEqual(result,out);
    counts[status/3]++;
  }
  const sample=frame(Buffer.from('a'),false);
  const bad=[sample.subarray(0,263),Buffer.concat([sample,Buffer.of(0)])];
  for (const [i,v] of [[0,257],[0,-1],[4,2],[260,1]]) {
    const b=Buffer.from(sample);
    b.writeInt32LE(v,i);
    bad.push(b);
  }
  for (const input of bad) processBytes(dir,'witness',input,2,16);
  return counts;
}
function prepare(source,compiler) {
  assert.equal(hash(source),'17f5cf7425a112e4391dccf6927462a849cc42d6a42815cb01d408a691f3c26a');
  assert.equal(hash(compiler),'718027c77e482e47bac1174423b46d4220e126ee210705e6cf575cbde853f895');
  const compile=decode(compiler,true);
  const ref=fs.readFileSync(join(__dirname,'tick-reference.S'));
  const runtime=fs.readFileSync(join(__dirname,'tick-runtime.S'));
  assert.equal(hash(ref),'56445bf706394da070950e3e7c82a9e1d577c87aeac41688d445dba9a6f7d6b8');
  assert.equal(hash(runtime),'5dd0383c352fe0521937705b11cbbbe2d332e4728de69e14f0172e16e1b4bb95');
  const cwd=fs.mkdtempSync('/tmp/runelle-tick-ref-');
  const rows=[];
  try {
    fs.writeFileSync(join(cwd,'ref.S'),ref);
    for (const n of budgets) {
      const input=scanner(source,n),raw=reference(cwd,n,true),direct=reference(cwd,n,false);
      assert.deepEqual(compile(input),{status:0,bytes:raw});
      rows.push({n,input,raw,direct});
    }
  } finally { fs.rmSync(cwd,{recursive:true,force:true}); }
  const malformed=['','-1','+1','2147483648','1x','0.0','2 3'].map(n=>scanner(source,n));
  for (const input of malformed) assert.deepEqual(compile(input),{status:2,bytes:Buffer.alloc(0)});
  // Valid bootstrap programs outside this closed qualification profile.
  const excluded=[scanner(source,257),Buffer.from(scanner(source,0).toString().replace(' limit 0',''))]
    .map(input=>{
      const {status,bytes}=compile(input);
      assert.equal(status,0);
      return {input,bytes};
    });
  const template=rows.find(r=>r.n===256).raw;
  const lower=lowering(template);
  assert.equal(hash(lower),'686c216c2af149cba752e4201783527348c683a10437037e9fe1ec23d7ec86bf');
  const pass=compile(lower);
  assert.equal(pass.status,0);
  assert.equal(hash(pass.bytes),'29dccec3ae1dec5424737fcf7074174f705313650d417f5aac05404a41a931a0');
  stack.checkAssembly(lower,pass.bytes,null,true);
  const specialize=decode(pass.bytes,true);
  for (const {raw,direct} of rows) assert.deepEqual(specialize(raw),{status:0,bytes:direct});
  for (const {bytes} of excluded)
    assert.deepEqual(specialize(bytes),{status:2,bytes:Buffer.alloc(0)});
  return {lower,replay(dir) {
    const read=name=>fs.readFileSync(join(dir,name));
    const stages=['stage2','stage3'];
    for (const stage of stages) {
      assert.deepEqual(read(stage+'.bin'),compiler);
      assert.deepEqual(read(stage+'.text'),compiler);
      assert.deepEqual(read('tick.'+stage),pass.bytes);
      for (const input of malformed) processBytes(dir,stage,input,2);
      for (const {input,bytes} of excluded) assert.deepEqual(processBytes(dir,stage,input),bytes);
    }
    stack.linked(dir,pass.bytes,'tick');
    const controls=[...excluded.map(r=>r.bytes),template.subarray(1),template.subarray(0,-1),Buffer.concat([template,Buffer.of(0)])];
    for (let i=0;i<template.length;i++) {
      const invalid=Buffer.from(template);
      invalid[i]^=128;
      controls.push(invalid);
    }
    for (const input of controls) processBytes(dir,'tick',input,2);
    const tmp=fs.mkdtempSync('/tmp/runelle-tick-');
    const counts=[0,0,0],images=[];
    try {
      fs.writeFileSync(join(tmp,'runtime.S'),runtime);
      for (const {n,input,raw,direct} of rows) {
        let image;
        for (const stage of stages) {
          const generated=processBytes(dir,stage,input);
          assert.deepEqual(generated,raw);
          image=processBytes(dir,'tick',generated);
          assert.deepEqual(image,direct);
        }
        images.push(link(tmp,image,direct));
        runCases(tmp,n).forEach((v,i)=>counts[i]+=v);
      }
    } finally { fs.rmSync(tmp,{recursive:true,force:true}); }
    assert.deepEqual(counts,[108,36,48]);
    assert.equal(controls.length,634);
    console.log('Scanner limit',counts,'success, read error, exhaustion and',controls.length,'rejected lowerings');
    return images;
  }};
}
module.exports={prepare};
