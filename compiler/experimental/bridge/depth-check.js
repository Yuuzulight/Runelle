'use strict';
// Private Linux fixture. The large acyclic sources use the original
// bootstrap stages, never the small RNSB probe or the public parser.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {createHash}=require('node:crypto');
const {execFileSync,spawnSync}=require('node:child_process');
const {decode}=require('./hosted');
const env={PATH:'/usr/bin:/bin',LC_ALL:'C'};
const hash=b=>createHash('sha256').update(b).digest('hex');
const runtime=fs.readFileSync(join(__dirname,'depth-runtime.S'));
assert.equal(hash(runtime),'e1d9bb71ab9e033e492cabfb9e013d78799c9c0c30027b823d78af773dcdd536');
const max=2147483647, min=-2147483648;
// Number of arts, root literal, optional caller index and signed increment.
const cases=[
  [511,-17],[512,min],[513,42],[514,max],
  [512,max-1,1,1],[512,max,1,1],
  [513,max-1,1,1],[513,max,1,1],[513,min,2,-1],
  [514,max,1,1],[514,min,2,-1],
];
function source([n,x,edge,k]) {
  const id=i=>'z'+String.fromCharCode(97+Math.floor(i/26),97+i%26);
  const lines=['system'];
  for (let i=0;i<n;i++) {
    const arg=i===edge ? 'add(x,'+k+')' : 'x';
    const body=i ? id(i-1)+'('+arg+')' : 'x';
    lines.push('art '+id(i)+'(x:Int)->Int { return '+body+' }');
  }
  lines.push('return '+id(n-1)+'('+x+')');
  return lines.join('\n');
}

// Resolve names independently. Each edge must go to the immediately
// preceding completed declaration. No recursion, skips or unused arts.
function parse(text) {
  assert(text.length<21000);
  const lines=text.split('\n');
  assert.equal(lines.shift(),'system');
  const root=/^return (z[a-z]{2})\((-?\d+)\)$/.exec(lines.pop());
  assert(root && lines.length>=511 && lines.length<=514);
  const names=new Set();
  let prev,edge,k;
  for (const [i,line] of lines.entries()) {
    const fn=/^art (z[a-z]{2})\(x:Int\)->Int \{ return (.+) \}$/.exec(line);
    assert(fn && !names.has(fn[1]));
    if (i===0) assert.equal(fn[2],'x');
    else {
      const call=/^(z[a-z]{2})\((?:x|add\(x,(-?1)\))\)$/.exec(fn[2]);
      assert(call && call[1]===prev);
      if (call[2]) {
        assert.equal(edge,undefined);
        edge=i;
        k=Number(call[2]);
      }
    }
    prev=fn[1];
    names.add(prev);
  }
  assert.equal(root[1],prev);
  const x=Number(root[2]);
  assert.equal(x|0,x);
  return {n:lines.length,x,edge,k};
}

function assemble(run,{n,x,edge,k}) {
  const lines=['.intel_syntax noprefix','.text','mov r14d,512','{disp32} jmp .Lroot'];
  function call(i) {
    lines.push('push rax','dec r14d','jns 1f','mov ecx,5','call [r15+32]',
      '1: call .Lfn'+i,'inc r14d');
  }
  for (let i=0;i<n;i++) {
    lines.push('.Lfn'+i+': push rbp','mov rbp,rsp','mov eax,[rbp+16]');
    if (edge===i) lines.push('push rax','mov eax,'+k,'mov edx,eax','pop rax','add eax,edx',
      'jno 2f','mov ecx,3','call [r15+32]','2:');
    if (i) call(i-1);
    lines.push('pop rbp','ret 8');
  }
  lines.push('.Lroot: mov eax,'+x);
  call(n-1);
  lines.push('ret');
  run('as',['--64','-o','ref.o'],lines.join('\n')+'\n');
  assert.match(run('readelf',['-r','ref.o']),/no relocations/);
  run('objcopy',['-O','binary','-j','.text','ref.o','ref.bin']);
}

// Exact decoder of the closed frame grammar, including both short trap
// skips, all signed backward calls and the root jump. No instruction
// outside this grammar can enter the fixture.
function verify(bytes,{n,x,edge,k}) {
  let pc=0;
  const starts=[],branches=[],traps=[];
  function expect(hex) {
    assert.equal(bytes.toString('hex',pc,pc+hex.length/2),hex);
    pc+=hex.length/2;
  }
  function word() { const v=bytes.readInt32LE(pc); pc+=4; return v; }
  function guard(to) {
    expect('5041ffce');
    branches.push([pc,'jns',pc+11]);
    expect('7909b905000000');
    traps.push(pc);
    expect('41ff5720');
    branches.push([pc,'call',to]);
    expect('e8');
    assert.equal(word()+pc,to);
    expect('41ffc6');
  }
  expect('41be00020000e9');
  const root=11+word();
  branches.push([6,'jmp',root]);
  for (let i=0;i<n;i++) {
    starts.push(pc);
    expect('554889e58b4510');
    if (i===edge) {
      expect('50b8');
      assert.equal(word(),k);
      expect('89c25801d0');
      branches.push([pc,'jno',pc+11]);
      expect('7109b903000000');
      traps.push(pc);
      expect('41ff5720');
    }
    if (i) guard(starts[i-1]);
    expect('5dc20800');
  }
  assert.equal(pc,root);
  expect('b8');
  assert.equal(word(),x);
  guard(starts[n-1]);
  expect('c3');
  assert.equal(bytes.length,pc);
  return {branches,traps};
}

// i counts from the leaf. active counts from the root. An overflowing
// argument traps before PUSH and DEC. A failed guard has pushed the
// argument and decremented zero, but has not entered the next art.
function outcome({n,x,edge,k}) {
  let value=BigInt(x);
  for (let i=n-1;i>0;i--) {
    const active=n-i, frame=8+24*active;
    const start=22+34*(i-1)+(edge<i ? 22 : 0);
    if (i===edge) {
      value+=BigInt(k);
      if (BigInt.asIntN(32,value)!==value)
        return {status:3,remaining:512-active,frame,site:start+29,bytes:Buffer.alloc(0)};
    }
    if (active===512)
      return {status:5,remaining:-1,frame,site:start+22+(edge===i ? 22 : 0),bytes:Buffer.alloc(0)};
  }
  const bytes=Buffer.alloc(4);
  bytes.writeInt32LE(Number(value));
  return {status:0,remaining:512,frame:8+24*n,site:0,bytes};
}

function tools(cwd) {
  return (tool,args,input)=>execFileSync(tool,args,{cwd,env,timeout:5000,maxBuffer:2097152,input}).toString();
}

function inspect(cwd,run,full,graph,expected) {
  const {status,remaining,frame,site}=expected;
  assert(frame>=8+24*510 && frame<=8+24*512);
  if (status) assert(graph.traps.includes(site-4));
  const fields=Buffer.alloc(16);
  [status,remaining,frame,site].forEach((v,i)=>fields.writeInt32LE(v,i*4));
  const object=fs.readFileSync(join(cwd,'object.text'));
  assert.equal(hash(object.subarray(0,368)),'6e655e16ae5b201fb6ea9e08e13d9812e1e1737572c1a9c6c0d91fe3cca66215');
  assert.deepEqual(object.subarray(368),Buffer.concat([fields,full]));
  for (const f of ['witness.o','witness']) assert.match(run('readelf',['-r',f]),/no relocations/);
  const headers=run('readelf',['-lW','witness']);
  assert.match(headers,/Entry point 0x401000/);
  assert.match(headers,/There are 3 program headers/);
  assert.match(headers,/GNU_STACK.* RW /);
  const loads=headers.split('\n').filter(s=>/^  LOAD /.test(s));
  assert.equal(loads.length,2);
  assert.match(loads[0],/ R +0x1000$/);
  const size='0x'+object.length.toString(16).padStart(6,'0');
  assert.deepEqual(loads[1].trim().split(/\s+/),['LOAD','0x001000','0x0000000000401000',
    '0x0000000000401000',size,size,'R','E','0x1000']);
  assert.deepEqual(fs.readFileSync(join(cwd,'witness')).subarray(4096,4096+object.length),object);
  const ops=new Map();
  for (const range of ['--stop-address=0x401170','--start-address=0x401180']) {
    const listing=run('objdump',['-d','-Mintel','--no-show-raw-insn',range,'witness']);
    for (const [,addr,op] of listing.matchAll(/^\s*([a-f0-9]+):\s+(.+)$/gm))
      ops.set(parseInt(addr,16)-0x401180,op.trim().replace(/\s+/g,' '));
  }
  const branches=[],traps=[],syscalls=[];
  for (const [pc,op] of ops) {
    assert(!/\(bad\)|\(null\)/.test(op));
    if (op==='syscall') syscalls.push(pc+384);
    if (!/^(?:j|call)/.test(op)) continue;
    if (op==='call QWORD PTR [r15+0x20]') { traps.push(pc); continue; }
    const jump=/^(j\w+|call) ([0-9a-f]+) /.exec(op);
    assert(jump,op);
    const dest=parseInt(jump[2],16)-0x401180;
    assert(ops.has(dest));
    if (pc<0 && jump[1]!=='call') { assert(dest<0); continue; }
    branches.push([pc,jump[1],dest]);
  }
  assert.deepEqual(syscalls,[0xbf,0x139]);
  assert.deepEqual(branches,[[0x45-384,'call',0],...graph.branches]);
  assert.deepEqual(traps,graph.traps);
}

function execute(full,graph,expected) {
  const cwd=fs.mkdtempSync('/tmp/runelle-depth-');
  const run=tools(cwd);
  try {
    fs.writeFileSync(join(cwd,'verified.bin'),full,{flag:'wx'});
    fs.writeFileSync(join(cwd,'runtime.S'),runtime,{flag:'wx'});
    const fields=['status','remaining','frame','site'].flatMap(k=>['--defsym',k+'='+expected[k]]);
    run('as',['--64',...fields,'-o','witness.o','runtime.S']);
    run('objcopy',['-O','binary','-j','.text','witness.o','object.text']);
    run('ld',['-nostdlib','-z','noexecstack','-Ttext=0x401000','-o','witness','witness.o']);
    inspect(cwd,run,full,graph,expected);
    const r=spawnSync('./witness',[],{cwd,env,input:Buffer.alloc(0),timeout:2000,maxBuffer:64});
    if (r.error) throw r.error;
    assert.deepEqual([r.status,r.stderr.length],[expected.status,0]);
    assert.deepEqual(r.stdout,expected.bytes);
  } finally { fs.rmSync(cwd,{recursive:true,force:true}); }
}

function controls(text,full,plan) {
  for (const [from,to] of [
    ['zab(x:Int)','zaa(x:Int)'],['zaa(x)','zab(x)'],['zaa(x)','zac(x)'],
    ['zab(x)','zaa(x)'],['zaa(x)','zaa()'],['zaa(x)','zaa(x,x)'],
    ['zaa(x)','zaa(y)'],['zaa(x)','read()'],['x:Int','x:Bool'],
    ['return x','return zaa(x)'],['(42)','(2147483648)'],
  ]) assert.throws(()=>parse(text.replace(from,to)),assert.AssertionError);
  const graph=verify(full,plan);
  const offsets=[0,2,7,11,17,20,full.length-1,...graph.branches.map(([pc])=>pc+1),
    ...graph.traps.map(pc=>pc+3)];
  for (const offset of offsets) {
    const damaged=Buffer.from(full);
    damaged[offset]^=1;
    assert.throws(()=>verify(damaged,plan),assert.AssertionError);
  }
  return offsets.length;
}

function prepare(compiler) {
  assert.equal(hash(compiler),'718027c77e482e47bac1174423b46d4220e126ee210705e6cf575cbde853f895');
  const compile=decode(compiler,true);
  const cwd=fs.mkdtempSync('/tmp/runelle-depth-reference-');
  const rows=[];
  try {
    for (const spec of cases) {
      const text=source(spec),plan=parse(text),input=Buffer.from(text);
      const {status,bytes}=compile(input);
      assert.equal(status,0);
      assemble(tools(cwd),plan);
      assert.deepEqual(bytes,fs.readFileSync(join(cwd,'ref.bin')));
      verify(bytes,plan);
      rows.push({input,plan,bytes,expected:outcome(plan)});
    }
  } finally { fs.rmSync(cwd,{recursive:true,force:true}); }
  assert.deepEqual(rows.map(r=>r.expected.status),[0,0,5,5,0,3,5,3,3,5,3]);
  const {input,plan,bytes}=rows[2];
  const damaged=controls(input.toString(),bytes,plan);
  console.log('Depth reference:',damaged,'corrupt images and 11 malformed chains rejected');
  return function replay(dir) {
    for (const stage of ['stage2','stage3']) {
      assert.deepEqual(fs.readFileSync(join(dir,stage+'.bin')),compiler);
      assert.deepEqual(fs.readFileSync(join(dir,stage+'.text')),compiler);
    }
    const images=[];
    for (const {input,plan,bytes,expected} of rows) {
      let full;
      for (const stage of ['stage2','stage3']) {
        const r=spawnSync('./'+stage,[],{cwd:dir,env,input,timeout:5000,maxBuffer:32768});
        if (r.error) throw r.error;
        assert.deepEqual([r.status,r.stderr.length],[0,0]);
        assert.deepEqual(r.stdout,bytes);
        full=r.stdout;
      }
      const graph=verify(full,plan);
      execute(full,graph,expected);
      images.push(full);
    }
    console.log('Depth 511–514: 3 returns, 4 overflow traps and 4 depth traps matched');
    return images;
  };
}
module.exports={prepare};
