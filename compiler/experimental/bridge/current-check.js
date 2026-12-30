'use strict';

// Opt-in Linux x64 qualification of one immutable compiler source.
// No source path, executable path or program input comes from the CLI.
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {execFileSync,spawnSync}=require('node:child_process');
const fs=require('node:fs');
const {join}=require('node:path');
const {decode,decodeCurrent}=require('./hosted');
const stack=require('./stack-check');
const env={PATH:'/usr/bin:/bin',LC_ALL:'C'};
const digest=b=>createHash('sha256').update(b).digest('hex');
const pin=(bytes,hash)=>assert.equal(digest(bytes),hash);
const pins={
  snapshot:{
    raw:'d520699395480e9618afd0b165140c1b519e5bcb84cd76e2acf96b7aff3ba8f4',
    object:'05fb497d403f6314f034c596cda93721e82a810f9fdad930cb21dcf542ebc889',
    linked:'bca9535624f176457867ca56b70e86be61ae6559adce9e01dadd04bc405cef9d',
    count:18194
  },
  current:{
    raw:'3b5925c8ddcf01233167feb499df7b78ef509d96f687694a0a88127901904aaf',
    object:'eb7ce7f18414e43c0b3c5b84884cdb00bfe281708569f1459f87e494d8d87021',
    linked:'7151c9ee82a23b4b5899bada61e90bc804b7154062de2cc46e8d756aea89523a',
    count:17866
  }
};
function tool(cwd,cmd,args,input) {
  return execFileSync(cmd,args,{input,cwd,env:{...env,TMPDIR:cwd},timeout:5000,maxBuffer:1<<20});
}
function wrap(dir,bytes) {
  // The newer compiler emits raw code. Only its exact self-image may
  // reach the assembler. No fixture output is an executable candidate.
  pin(bytes,pins.current.raw);
  fs.writeFileSync(join(dir,'self.bin'),bytes,{flag:'wx'});
  tool(dir,'as',['--64','-o','self.o'],'.section .runelle,"ax",@progbits\n.globl _blobcode\n_blobcode:\n.incbin "self.bin"\n');
  return fs.readFileSync(join(dir,'self.o'));
}
function checkObject(object,raw,p) {
  pin(raw,p.raw);
  pin(object,p.object);
  assert.equal(object.toString('hex',0,7),'7f454c46020101');
  assert.equal(object.readUInt16LE(16),1);
  assert.equal(object.readUInt16LE(18),62);
  assert.equal(object.readUInt16LE(56),0);
  assert.equal(object.readUInt16LE(58),64);
  assert.equal(object.readUInt16LE(60),8);
  assert.equal(object.readUInt16LE(62),7);
  const table=Number(object.readBigUInt64LE(40));
  assert.equal(table+512,object.length);
  assert.deepEqual(object.subarray(64,64+raw.length),raw);
  for (let i=0;i<8;i++) {
    const at=table+i*64;
    assert.equal(object.readUInt32LE(at+4),[0,1,1,8,1,2,3,3][i]);
    const field=n=>Number(object.readBigUInt64LE(at+n));
    assert.equal(field(8),[0,6,3,3,6,0,0,0][i]);
    assert(field(24)+field(32)<=table);
    if (i===4) assert.deepEqual([field(24),field(32)],[64,raw.length]);
  }
}
function link(root,dir,name,object,raw) {
  const p=pins[name];
  checkObject(object,raw,p);
  fs.writeFileSync(join(dir,'candidate.o'),object,{flag:'wx'});
  const inspect=(...args)=>tool(dir,'readelf',args).toString();
  assert.match(inspect('-rW','candidate.o'),/There are no relocations/);
  assert.match(inspect('-sW','candidate.o'),/NOTYPE\s+GLOBAL\s+DEFAULT\s+4 _blobcode/);
  for (const [file,hash] of [
    ['runtime.o','195524ae89d2a55eb055e224333e614ef8626e74222113fd0de0972414908a2a'],
    ['entry.o','7c7a16f2e163484614b3c3f9bea3bf6e52e8b44de0f34f983cd056ff0256afab']
  ]) pin(fs.readFileSync(join(root,file)),hash);
  tool(dir,'cc',[join(root,'runtime.o'),join(root,'entry.o'),'candidate.o','-Wl,-z,noexecstack','-o',name]);
  const exe=join(dir,name);
  pin(fs.readFileSync(exe),p.linked);
  assert.equal(stack.linked(dir,raw,name),p.count);
  const dynamic=inspect('-dW',name);
  assert(!/TEXTREL|RPATH|RUNPATH/.test(dynamic));
  assert.deepEqual([...dynamic.matchAll(/NEEDED.*?\[(.*?)\]/g)].map(m=>m[1]),['libc.so.6']);
  const empty=join(dir,'empty');
  fs.mkdirSync(empty);
  return function execute(input,status=0) {
    pin(fs.readFileSync(exe),p.linked);
    // An empty directory descriptor gives a deterministic read error.
    const fd=input===null ? fs.openSync(empty,'r') : undefined;
    try {
      const result=spawnSync('/usr/bin/setpriv',['--no-new-privs','/usr/bin/prlimit',
        '--core=0','--as=67108864','--stack=2097152','--cpu=3','--fsize=65536','--nofile=16','--',exe],
        {cwd:empty,env,timeout:5000,killSignal:'SIGKILL',maxBuffer:65536,
          input:input===null?undefined:input,stdio:[fd??'pipe','pipe','pipe']});
      if (result.error) throw result.error;
      assert.equal(result.stderr.length,0,result.stderr.toString());
      assert.equal(result.status,status);
      if (status) assert.equal(result.stdout.length,0);
      return result.stdout;
    } finally { if (fd!==undefined) fs.closeSync(fd); }
  };
}

function qualify(root,sources) {
  const {snapshot,parse}=sources;
  pin(snapshot,'6f2e675d1905c79dc40d2333cdc3d7da2939ef9a01b5d3b7513287ccb78d5c61');
  const read=name=>fs.readFileSync(join(root,name));
  const create=name=>{const dir=join(root,name);fs.mkdirSync(dir);return dir;};
  const first=read('snapshot.bin');
  const initial=decodeCurrent(first);
  const self=initial(snapshot).bytes;
  assert.throws(()=>decode(self,true),/unsupported bootstrap instruction/);
  const optimized=decodeCurrent(self);
  for (const [key,bytes,host] of [['snapshot',first,initial],['current',self,optimized]]) {
    pin(bytes,pins[key].raw);
    stack.checkAssembly(snapshot,bytes,key);
    const u={};
    assert.deepEqual(host(snapshot,false,u),{status:0,bytes:self});
    assert.deepEqual(u,{cells:58143,cellSeven:27,loops:97826,calls:19,operands:5,
      combined:22,peak:4,immediates:key==='snapshot'?0:82});
  }
  const main=x=>Buffer.from('system art main()->Int{return '+x+'}');
  const depth=n=>'get('.repeat(n)+'0'+')'.repeat(n);
  const good=['0','add(-2147483648,1)','sub(2,-3)','band(-1,255)','mul(7,-1)',
    'mul(-2147483648,-1)',depth(128)].map(main);
  const bad=['missing()','read(1)','-2147483649','1} !','add(1,)','2147483648',depth(129)].map(main);
  const cases=[...good,parse,sources.root,...bad].map(input=>{
    const expected=initial(input);
    assert.deepEqual(optimized(input),expected);
    if (bad.includes(input)) assert.deepEqual(expected,{status:2,bytes:Buffer.alloc(0)});
    else {
      assert.equal(expected.status,0);
      stack.checkAssembly(input,expected.bytes,'currentData');
    }
    return {input,...expected};
  });
  pin(cases[good.length].bytes,'f4bb5975ab0981990db6fc151d63dadb54ff6ac1f331911a0df628d1525c0ff9');
  pin(cases[good.length+1].bytes,'0cfbdfb7f7fe9ea6339872d58ba03fe2046281b81c5f59b0fdc085dbbf75229e');

  // These controls exercise the same admission predicates as link().
  // No damaged raw file or object is ever passed to a native tool.
  const reference=wrap(create('reference'),self);
  for (const [key,obj,bytes] of [['snapshot',read('snapshot.ref'),first],['current',reference,self]]) {
    checkObject(obj,bytes,pins[key]);
    for (const at of [0,16,40,64,71,64+bytes.length-1,obj.length-1]) {
      const damaged=Buffer.from(obj);
      damaged[at]^=1;
      assert.throws(()=>checkObject(damaged,bytes,pins[key]));
    }
    for (const at of [1,7,bytes.length-1]) {
      const damaged=Buffer.from(bytes);
      damaged[at]^=1;
      assert.throws(()=>decodeCurrent(damaged));
    }
  }
  for (const build of ['a','b']) {
    let object=read(build+'/snapshot.o');
    assert.deepEqual(object,read('snapshot.ref'));
    for (let stage=1;stage<=3;stage++) {
      const dir=create(build+stage);
      const execute=stage===1 ? link(root,dir,'snapshot',object,first) : link(root,dir,'current',object,self);
      for (const {input,status,bytes} of cases) assert.deepEqual(execute(input,status),bytes);
      execute(null,3);
      const generated=execute(snapshot);
      assert.deepEqual(generated,self);
      object=wrap(dir,generated);
      assert.deepEqual(object,reference);
    }
  }
  console.log('Two #219 builds, three native compiler generations each, 9 exact outputs, 7 empty refusals and a read fault per generation, 20 static mutation refusals');
}
module.exports={qualify};
