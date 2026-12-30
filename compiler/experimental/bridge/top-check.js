'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {createHash}=require('node:crypto');
const {execFileSync,spawnSync}=require('node:child_process');
const {assemble}=require('./args-check').oracles;
const {model,validate:declarations}=require('./decl-check').oracles;
const env={PATH:'/usr/bin:/bin',LC_ALL:'C'};
const hash=b=>createHash('sha256').update(b).digest('hex');
const hex=s=>Buffer.from(s,'hex');
const runtime=fs.readFileSync(join(__dirname,'top-runtime.S'));
assert.equal(hash(runtime),'d99ec83ef3da7c5db6c21158f44961e6d39aa2b7caead60ead9e8332eef7b75b');

function validate(record,base) {
  assert.equal(record.length,238);
  assert.deepEqual(record.subarray(0,7),hex('41be00020000e9'));
  const start=11+record.readInt32LE(7);
  assert([65,87,109].includes(start));
  assert.equal(record.readInt32LE(218),start);
  assert.equal(record.readInt32LE(222),start-11);
  assert.equal(record.readInt32LE(226),4);
  assert.equal(record.readInt32LE(234),start+6);
  assert.equal(record.readInt32LE(214)+4,start);
  const body=Buffer.alloc(178);
  record.copy(body,0,11,start);
  record.copy(body,98,138,218);
  declarations(body,base);
  assert.equal(record[start],184);
  assert.deepEqual(record.subarray(start+5,start+21),hex('5041ffce7909b90500000041ff5720e8'));
  assert.equal(start+25+record.readInt32LE(start+21),22);
  assert.deepEqual(record.subarray(start+25,start+29),hex('41ffc6c3'));
  assert(record.subarray(start+29,138).every(v=>!v));
  return record.subarray(0,start+29);
}

// The model checks source evaluation in order. A trap pushes its return
// address after ADD has popped the temporary, before the argument push.
function reference(cwd,text) {
  const m=/ return g\((-?\d+)\)$/.exec(text);
  assert(m);
  const x=Number(m[1]);
  assert.equal(x|0,x);
  const d=model(text.slice(0,m.index)+' return 0');
  const start=d.full.length-6;
  const tail=hex('b8000000005041ffce7909b90500000041ff5720e80000000041ffc6c3');
  tail.writeInt32LE(x,1);
  tail.writeInt32LE(22-(start+25),21);
  const full=Buffer.concat([d.full.subarray(0,start),tail]);
  assert.deepEqual(assemble(cwd,d.args,d.second,x),full);
  const record=Buffer.alloc(238);
  record.set(full);
  d.record.copy(record,138,98);
  [start,start-11,4,m.index+' return g('.length,start+6].forEach((n,i)=>record.writeInt32LE(n,218+4*i));
  const values=[];
  let at=30;
  for (const [,k] of d.args) {
    const v=BigInt(x)+BigInt(k??0);
    if (BigInt.asIntN(32,v)!==v)
      return {record,full,status:3,output:Buffer.alloc(0),depth:48+8*values.length,site:at+25};
    values.push(Number(v));
    at+=k===undefined ? 4 : 26;
  }
  const output=Buffer.alloc(4);
  output.writeInt32LE(values[d.second ? 1 : 0]);
  return {record,full,status:0,output,depth:0,site:0};
}

function inspect(cwd,expected,run) {
  const {full,depth,site}=expected;
  const start=full.length-29;
  const object=fs.readFileSync(join(cwd,'object.text'));
  assert.equal(object.length,256+full.length);
  assert.equal(hash(object.subarray(0,254)),expected.loop ?
    '8b800559d0cbec22178225b78d9154a78c852e69e4eb556dad5726f63ae5c9ee' : expected.loads?.budget!==undefined ?
    'c2fdca3d8999daeeaf080b772753c6155dc9a98749dd84bb15dde5f55b460c8a' : expected.wide ?
    '9ba7fabcca2e45540b9c0f7f71d6701d499d95060a8d0104a4d2ad5caaadc6ab' : expected.tree ?
    '38481e2e1bcccd93c0446a5cac636f4dee44a5ddea6360462eb34bf567c1129b' :
    'b457f77c2478185553e6a56cb946d47cc16a652c6df97e28b700c9eefabfb40b');
  assert.deepEqual(object.subarray(254),Buffer.concat([Buffer.of(depth,site),full]));
  for (const f of ['witness.o','witness']) assert.match(run('readelf','-r',f),/no relocations/);
  const headers=run('readelf','-lW','witness');
  assert.match(headers,/Entry point 0x401000/);
  assert.match(headers,/There are 3 program headers/);
  assert.match(headers,/GNU_STACK.* RW /);
  const loads=headers.split('\n').filter(s=>/^  LOAD /.test(s));
  assert.equal(loads.length,2);
  assert.match(loads[0],/ R +0x1000$/);
  const size='0x'+object.length.toString(16).padStart(6,'0');
  assert.deepEqual(loads[1].trim().split(/\s+/),['LOAD','0x001000','0x0000000000401000',
    '0x0000000000401000',size,size,'R','E','0x1000']);
  const elf=fs.readFileSync(join(cwd,'witness'));
  assert.deepEqual(elf.subarray(4096,4096+object.length),object);
  const ops=new Map();
  for (const range of ['--stop-address=0x4010fe','--start-address=0x401100']) {
    const listing=run('objdump','-d','-Mintel','--no-show-raw-insn',range,'witness');
    for (const [,addr,op] of listing.matchAll(/^\s*([a-f0-9]+):\s+(.+)$/gm))
      ops.set(parseInt(addr,16)-0x401100,op.trim().replace(/\s+/g,' '));
  }
  const direct=[],calls=[],syscalls=[];
  for (const [pc,op] of ops) {
    assert(!/\(bad\)|\(null\)/.test(op));
    if (op==='syscall') syscalls.push(pc+256);
    if (!/^(?:j|call)/.test(op)) continue;
    if (op==='call QWORD PTR [r15+0x20]') { calls.push(pc); continue; }
    const jump=/^(j\w+|call) ([0-9a-f]+) /.exec(op);
    assert(jump,op);
    const dest=parseInt(jump[2],16)-0x401100;
    assert(ops.has(dest));
    if (pc<0 && jump[1]!=='call') { assert(dest<0); continue; }
    if (['jno','jns'].includes(jump[1])) {
      assert.equal(dest,pc+11);
      assert.equal(ops.get(dest-4),'call QWORD PTR [r15+0x20]');
    } else direct.push([pc,jump[1],dest]);
  }
  assert.deepEqual(syscalls,[0x87,expected.loop ? 0xf8 : 0xf2]);
  if (expected.loads) {
    const {root,targets,refs,guards,returns,peak}=expected.loads;
    const {budget}=expected.loads;
    const bias=budget===undefined ? 0 : 6;
    if (bias) assert.equal(ops.get(0),'mov r13d,0x'+budget.toString(16));
    assert.equal(ops.get(bias),'mov r14d,0x200');
    assert.deepEqual(direct,[[-212,'call',0],[6+bias,'jmp',root],...targets]);
    assert.deepEqual(calls,guards);
    assert(peak<=96 && expected.wide && expected.tree);
    if (expected.loop) {
      assert.deepEqual([site,depth],expected.status ? [46,40] : [0,0]);
      assert.equal(ops.get(32),'dec r13d');
      assert.equal(ops.get(37),'mov ecx,0x6');
    } else assert(!site && !depth);
    const memory=[];
    for (const [pc,op] of ops) {
      if (pc>=0 && op.includes('[') && !guards.includes(pc)) memory.push([pc,op]);
    }
    assert.deepEqual(memory,refs.map(([pc,disp])=>[pc,'mov eax,DWORD PTR [rbp'+(disp<0?'-':'+')+'0x'+Math.abs(disp).toString(16)+']']));
    for (const [pc,op] of expected.loads.cleanup) assert.equal(ops.get(pc),op);
    for (const [pc,n] of returns) {
      if (n) assert.equal(ops.get(pc-1),'pop rbp');
      assert.equal(ops.get(pc),n ? 'ret 0x'+(8*n).toString(16) : 'ret');
    }
    assert.equal(ops.get(full.length-1),'ret');
    return;
  }
  if (expected.targets) {
    assert.deepEqual(direct,[[-212,'call',0],[6,'jmp',start],...expected.targets,[start+20,'call',33]]);
    assert.equal(calls.length,expected.tree ? expected.guards : 3+(start-(expected.nested ? 99 : 102))/22);
    assert.equal(ops.get(30),'ret 0x8');
    assert.equal(ops.get(33),'push rbp');
  } else {
    assert.deepEqual(direct,[[-212,'call',0],[6,'jmp',start],[start-13,'call',11],[start+20,'call',22]]);
    assert.equal(calls.length,2+(start-65)/22);
  }
  if (site) assert(calls.includes(site-4));
  assert.equal(ops.get(0),'mov r14d,0x200');
  assert.equal(ops.get(19),'ret 0x10');
  assert.equal(ops.get(start-3),'ret 0x8');
  assert.equal(ops.get(start+28),'ret');
}

// Only a byte-identical native result for a closed fixture enters the
// object. The full linked image is checked again before process creation.
function execute(expected,record,check=validate) {
  const bytes=check(record,0);
  assert.deepEqual(bytes,expected.full);
  const cwd=fs.mkdtempSync('/tmp/runelle-top-');
  const run=(tool,...argv)=>execFileSync(tool,argv,{cwd,env,timeout:2000,maxBuffer:65536}).toString();
  try {
    fs.writeFileSync(join(cwd,'verified.bin'),bytes,{flag:'wx'});
    let harness=expected.tree ? runtime.toString().replaceAll('-80',expected.wide ? '-104' : '-96') : runtime;
    // Non-trapping LIV8 paths must preserve even an explicitly zero budget.
    if (expected.loads?.budget!==undefined) {
      if (expected.loop) {
        harness=harness.replace('cmp ecx,3','cmp r13d,-1\n    jne .Lbad\n    cmp ecx,6')
          .replace('mov edi,3','mov edi,6');
      } else assert.equal(expected.depth|expected.site|expected.status,0);
      harness=harness.replace('cmp WORD PTR [rip+.Lexpected],0','cmp r13d,DWORD PTR [rip+.Limage+2]\n    nop');
    }
    fs.writeFileSync(join(cwd,'runtime.S'),harness,{flag:'wx'});
    run('as','--64','--defsym','depth='+expected.depth,'--defsym','site='+expected.site,
      '-o','witness.o','runtime.S');
    run('objcopy','-O','binary','-j','.text','witness.o','object.text');
    run('ld','-nostdlib','-z','noexecstack','-Ttext=0x401000','-o','witness','witness.o');
    inspect(cwd,expected,run);
    const r=spawnSync('./witness',[],{cwd,env,input:Buffer.alloc(0),timeout:2000,maxBuffer:64});
    if (r.error) throw r.error;
    assert.deepEqual([r.status,r.stderr.length],[expected.status,0]);
    assert.deepEqual(r.stdout,expected.output);
  } finally { fs.rmSync(cwd,{recursive:true,force:true}); }
}

module.exports=function fixtures(compile,interpret,graph=false) {
  if (graph==='loop') return require('./loop-check')(compile,execute);
  if (['pair','series','deep','header'].includes(graph)) return require('./live-check')(compile,interpret,execute,true,true,graph);
  if (graph==='block') return require('./live-check')(compile,interpret,execute,true,true);
  if (graph==='scoped') return require('./live-check')(compile,interpret,execute,true);
  if (graph==='loads') return require('./live-check')(compile,interpret,execute);
  if (graph==='shift') return require('./tree-check')(compile,interpret,execute,true,true,true);
  if (graph==='wide') return require('./tree-check')(compile,interpret,execute,true,true);
  if (graph==='math') return require('./tree-check')(compile,interpret,execute,true);
  if (graph==='tree') return require('./tree-check')(compile,interpret,execute);
  if (graph==='nest') return require('./nest-check')(compile,interpret,execute);
  if (graph) return require('./graph-check')(compile,interpret,execute);
  const rows=[],trusted=new Map();
  const prefix='system art f(a:Int,b:Int)->Int { return ';
  const middle=' } art g(x:Int)->Int { bind y=x return f(';
  const sample=prefix+'a'+middle+'add(x,1),add(y,-2)) } return g(17)';
  function frame(text,base=0,cap=138,error=false) {
    const wire=Buffer.alloc(8210);
    wire.set([base,cap,82,78,83,66,1,1,error ? 3 : 0]);
    wire.writeUInt16LE(text.length,10);
    wire.write(text,14,'ascii');
    return wire;
  }
  const cwd=fs.mkdtempSync('/tmp/runelle-top-ref-');
  try {
    for (const [pair,x] of [['x,y',0],['y,x',-2147483648],['x,add(y,1)',-1],
      ['add(y,-1),x',2147483647],['add(x,1),add(y,-2)',17],
      ['add(x,-2147483648),add(y,2147483647)',0],
      ['add(x,1),add(y,2)',2147483647],['add(y,-1),x',-2147483648],
      ['x,add(y,-1)',-2147483648],['add(x,0),add(y,1)',2147483647]]) {
      for (const name of ['a','b']) {
        const text=prefix+name+middle+pair+') } return g('+x+')';
        const expected=reference(cwd,text);
        const {record,full}=expected;
        for (const host of [compile,interpret])
          assert.deepEqual(host(Buffer.from(text)),{status:0,bytes:full});
        validate(record,0);
        trusted.set(rows.length,expected);
        for (const base of [0,123]) rows.push({input:frame(text,base,full.length),bytes:record,status:0});
      }
    }
  } finally { fs.rmSync(cwd,{recursive:true,force:true}); }
  const n=rows.length;
  const reject=(input,status=2)=>rows.push({input,status,bytes:Buffer.alloc(0)});
  for (const expr of ['g()','g(1,2)','g(x)','f(1,2)','h(0)','g(g(0))','g(eq(1,1))',
    'g(2147483648)','g(-2147483649)','g(-)','g(1).x','g(1) x','g(1','0','read()']) {
    const text=sample.replace('g(17)',expr);
    assert.deepEqual(interpret(Buffer.from(text)),{status:2,bytes:Buffer.alloc(0)});
    reject(frame(text));
  }
  for (let cap=0;cap<138;cap++) reject(frame(sample,123,cap));
  reject(frame(sample,124));
  reject(frame(sample,0,139));
  reject(frame(sample,0,138,true),3);
  reject(frame(sample.replace('17)','2147483648'),0,138,true));
  reject(frame(sample.replace('17)','2147483647'),0,138,true),3);
  // Corrupt data is inspected only. No negative record reaches the linker.
  for (const [i,{record,full}] of trusted) {
    for (let p=0;p<full.length;p++) {
      const damaged=Buffer.from(record);
      damaged[p]^=1;
      assert.throws(()=>assert.deepEqual(validate(damaged,0),full),assert.AssertionError);
    }
    assert.equal(rows[i].input[0],0);
  }
  rows.push(...rows.slice(0,n));
  return {rows,successes:2*n,failures:rows.length-2*n,validate,witness(i,record) {
    if (trusted.has(i)) execute(trusted.get(i),record);
  }};
};
