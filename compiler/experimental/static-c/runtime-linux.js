'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync,spawnSync}=require('node:child_process');
const {hash}=require('./corpus');
const {symbol}=require('./pair-caller');
const {prepare,report}=require('./runtime-driver');
assert.equal(process.platform+'-'+process.arch,'linux-x64');
const {c:source,caller:asm,ref,sessions}=prepare('linux-x64',process.argv.slice(2));

function inspect(text,body) {
  // One read loop bounded at seven bytes, six-byte EOF guard and one call.
  // The sole spill is the full RAX, followed by a fixed eight-byte write.
  const caller=Buffer.from([
    '48f7c40f00000075684883ec104531c0',
    '31c031ff4a8d3404ba070000004429c20f054885c0784a740b4101c04183f80676deeb3d',
    '4183f80675378b3c240fbf742404e83900000048890424',
    'b801000000bf010000004889e6ba080000000f054883f808750c',
    '48c704240000000031ffeb05bf01000000b83c0000000f050f0b90'
  ].join(''),'hex');
  assert.equal(71+caller.readInt32LE(67),caller.length);
  assert(text.equals(Buffer.concat([caller,body])),'Linked code');
}

const cwd=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'parts-'));
const tool=(file,args,input)=>execFileSync('/usr/bin/'+file,args,{cwd,input,timeout:5000,
  env:{PATH:'/usr/bin:/bin',LC_ALL:'C',TMPDIR:cwd}}).toString();
const bytes=f=>fs.readFileSync(path.join(cwd,f));
function code(f) {
  tool('objcopy',['-O','binary','-j','.text',f,f+'.bin']);
  return bytes(f+'.bin');
}
try {
  assert.equal(tool('gcc',['-dumpmachine']).trim(),'x86_64-linux-gnu');
  tool('as',['--64','-o','caller.o'],asm);
  tool('as',['--64','-o','ref.o'],ref);
  tool('gcc',['-std=c11','-O2','-Wall','-Werror','-ffreestanding','-fno-ident',
    '-fno-asynchronous-unwind-tables','-fno-stack-protector','-fno-pie',
    '-fcf-protection=none','-x','c','-c','-','-o','leaf.o'],source);
  for(const obj of ['leaf.o','ref.o']) {
    assert.equal(tool('nm',['-g',obj]).trim(),'0000000000000000 T '+symbol);
    assert.match(tool('readelf',['-r',obj]),/There are no relocations/);
  }
  const body=code('ref.o');
  assert.deepEqual(code('leaf.o'),body);
  assert.equal(tool('nm',['-u','caller.o']).trim(),'U '+symbol);
  const offsets=tool('readelf',['-Wr','caller.o']).split('\n').filter(l=>l.includes('R_X86_64')).map(l=>{
    const m=/^([0-9a-f]+)\s+\w+ R_X86_64_PLT32\s+0+ (\w+) - 4$/.exec(l);
    assert.equal(m?.[2],symbol);
    return parseInt(m[1],16);
  });
  assert.deepEqual(offsets,[67]);
  const receipts=JSON.stringify(['caller.o','leaf.o','ref.o'].map(f=>hash(bytes(f))));
  for(const session of sessions) session.objects(receipts);
  for(const file of ['leaf','ref']) {
    tool('ld',['-static','-s','--build-id=none','-z','noexecstack','-e','_start','-o',file,'caller.o',file+'.o']);
    const headers=tool('readelf',['-Wl',file]);
    assert.doesNotMatch(headers,/INTERP|DYNAMIC|RWE/);
    assert.match(headers,/GNU_STACK.*RW /);
    assert.match(tool('readelf',['-r',file]),/There are no relocations/);
  }
  assert(bytes('leaf').equals(bytes('ref')));
  const linked=code('leaf');
  inspect(linked,body);
  for(const pos of [0,53,67,71,89,128,linked.length-1]) {
    const bad=Buffer.from(linked); bad[pos]^=1;
    assert.throws(()=>inspect(bad,body));
  }
  const results=[];
  for(const session of sessions) {
    const frame=session.consume(hash(bytes('leaf')));
    const child=spawnSync('./leaf',[],{cwd,input:frame,env:{},timeout:2000,maxBuffer:64});
    assert.ifError(child.error);
    assert.equal(child.status,0);
    assert.equal(child.signal,null);
    assert.equal(child.stderr.length,0);
    results.push(session.finish(child.stdout));
  }
  report(results);
} finally {fs.rmSync(cwd,{recursive:true,force:true});}
