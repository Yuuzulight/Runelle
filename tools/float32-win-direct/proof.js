'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const hash=b=>createHash('sha256').update(b).digest('hex');
const {validateCoffX64}=require('../../bootstrap/prelink-validate');
const {object}=require('./emit');
const {assembly}=require('./oracle');
const {linked}=require('./win64-linked');

const offline=process.argv[2]==='--offline';
assert.deepEqual(process.argv.slice(2),[offline?'--offline':'--windows-x64']);
assert.equal(process.platform+'-'+process.arch,offline?'linux-x64':'win32-x64');
assert.equal(process.cwd(),__dirname);
const fixtures=require('./cases');
assert.equal(fixtures.length,138);
const cwd=fs.mkdtempSync(join(require('node:os').tmpdir(),'direct-f32-'));
const env={...process.env};
for(const key of Object.keys(env)) if(/^(CL|_CL_|LINK|_LINK_)$/i.test(key)) delete env[key];
const read=file=>fs.readFileSync(join(cwd,file));
const write=(file,b)=>fs.writeFileSync(join(cwd,file),b);
function run(file,args,input) {
  try { return execFileSync(file,args,{cwd,env:offline?{LC_ALL:'C'}:env,timeout:20000,input}); }
  catch(e) { if(e.stdout) console.error(e.stdout.toString().slice(0,1024)); throw e; }
}

function inspect(b) {
  validateCoffX64(b);
  const u=p=>b.readUInt32LE(p),w=p=>b.readUInt16LE(p);
  const n=u(36), end=140+n;
  assert(n>0 && n<8192 && b.length===end+94);
  assert.deepEqual([w(0),w(2),u(4),u(8),u(12),u(16)],[0x8664,3,0,end+54,2,0]);
  function section(p,name,size,pos,flags,rel=0) {
    assert.equal(b.subarray(p,p+8).toString('latin1'),name.padEnd(8,'\0'));
    assert.deepEqual([u(p+8),u(p+12),u(p+16),u(p+20),u(p+24),u(p+28),u(p+32),u(p+36)],
      [0,0,size,pos,rel,0,rel?3:0,flags]);
  }
  section(20,'.text',n,140,0x60500020);
  section(60,'.pdata',12,end,0x40300040,end+24);
  section(100,'.xdata',12,end+12,0x40300040);
  assert.deepEqual([u(end),u(end+4),u(end+8)],[0,n,0]);
  assert.equal(b.toString('hex',end+12,end+24),'0110030008011c0001500000');
  for(let i=0;i<3;i++) {
    const p=end+24+i*10;
    assert.deepEqual([u(p),u(p+4),w(p+8)],[4*i,i===2?1:0,3]);
  }
  assert.equal(b.toString('hex',end+54),
    '726e736c6f74730000000000010000000200726e756e77696e640000000003000000030004000000');
  const code=b.subarray(140,end);
  assert.equal(code.toString('hex',0,16),'554881ece0000000488dac24e0000000');
  assert.equal(code.toString('hex',n-9),'4881c4e00000005dc3');
  return code;
}

function prepare(f) {
  const b=object(f.source,f.inputs);
  assert.deepEqual(b,object(f.source,f.inputs));
  const code=inspect(b);
  const {source,faultLines}=assembly(f);
  if (offline) {
    run('/usr/bin/as',['--64','--fatal-warnings','-o','review.o'],source);
    run('/usr/bin/objcopy',['-j','.text','-O','binary','review.o','review.bin']);
    const ref=read('review.bin');
    assert(code.equals(ref),'GNU assembly differs at '+code.findIndex((v,i)=>v!==ref[i]));
  }
  assert.equal(f.results.length,f.inputs.length);
  const expected=Buffer.alloc(272*8);
  for(let i=0;i<272;i++) {
    let [value,line]=f.results[i]??[-65,0];
    if(value===-3) {
      assert.equal(faultLines.filter(x=>x===line).length,1);
      value=-3-faultLines.indexOf(line);
    }
    expected.writeBigInt64LE(BigInt(value),8*i);
  }
  return {b,code,expected,source,rows:f.inputs.length};
}

function replay(all,host) {
  write('host.c',host);
  run('cl.exe',['/nologo','/W3','/WX','/Od','/fp:strict','/MT','/c','host.c']);
  const args=['/nologo','/WX','/Brepro','/incremental:no','/opt:noref,noicf','/machine:x64',
    '/subsystem:console','/out:tree.exe','host.obj','tree.obj'];
  function link(b,code) {
    write('tree.obj',b);
    assert.deepEqual(read('tree.obj'),b);
    run('link.exe',args);
    const pe=read('tree.exe');
    linked(pe,code,[0]);
    return pe;
  }
  const hashes=[];
  for(const [i,{b,code,expected,rows}] of all.entries()) {
    const first=link(b,code);
    const second=link(b,code);
    assert(first.equals(second) && second.equals(read('tree.exe')));
    const result=run(join(cwd,'tree.exe'),[]);
    assert.equal(result.length,expected.length);
    for(let j=0;j<272;j++)
      assert.equal(result.readBigInt64LE(j*8),expected.readBigInt64LE(j*8),'tree '+i+' row '+j);
    hashes.push(hash(first));
    console.log(i,rows,hash(b),hash(first));
  }
  assert.equal(new Set(hashes).size,138);
  console.log('PASS 138 static Win64 executables, 4096 seeded, 19 directed, 1080 historical,',
    138*272-5195,'invalid rows, MXCSR checked',138*272,'times');
}

try {
  if(offline) {
    assert.equal(hash(fs.readFileSync('/usr/bin/as')),'07dd8551ea0aa065975e4dddb8e1bb7dc308d12d54eca22c3858db79467c7cb9');
    assert.equal(hash(fs.readFileSync('/usr/bin/objcopy')),'403f90bbd5d26c8ab9a2ad51f56255b812e8858a83aa8740ee71791071ddb580');
  }
  const all=fixtures.map(prepare);
  const host=fs.readFileSync('host.c','utf8').replaceAll('\r\n','\n');
  const pin=list=>hash(JSON.stringify([hash(host),list.map(x=>[hash(x.b),hash(x.source),hash(x.expected)])]));
  const digest=pin(all);
  console.log('138 objects, ordered digest',digest);
  assert.equal(new Set(all.map(x=>hash(x.b))).size,138);
  assert.equal(digest,'2069c708718941da1cda69b9063901a06494375451410a37eecb52813f128707');
  for(const pos of [0,60,140,160,200,all[0].b.length-1]) {
    const changed=Buffer.from(all[0].b);
    changed[pos]^=1;
    assert.notEqual(pin([{...all[0],b:changed},...all.slice(1)]),digest);
  }
  if(!offline) replay(all,host);
} finally { fs.rmSync(cwd,{recursive:true,force:true,maxRetries:3}); }
