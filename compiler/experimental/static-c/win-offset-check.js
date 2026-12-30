'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const fs=require('node:fs');
const path=require('node:path');
const {hash}=require('./corpus');
const {corpus}=require('./offset');
const caller=require('./win-offset-caller');
const {host,target,checkCaller}=require('./win-offset-proof');
const read=f=>fs.readFileSync(path.join(__dirname,f),'utf8').replaceAll('\r\n','\n');
const wire=read('win-offset-manifest.json'),m=JSON.parse(wire);
const data=corpus(read('offset.runelle'));
const h=host();
const start=(token=h.grant('positive'),doc=wire,payload=data.payload)=>
  h.begin(token,'positive',target,doc,payload);

test('Win64 offset authority rejects substitution, replay and phase errors',()=>{
  for (const token of [host().grant('positive'),h.grant('negative'),{},null])
    assert.throws(()=>start(token),/Denied/);
  assert.throws(()=>h.begin(h.grant('positive'),'positive','x86_64-unknown-linux-gnu',wire,data.payload),/Target/);
  assert.throws(()=>start(undefined,read('offset-manifest.json')),/Manifest/);
  for(let i=0;i<wire.length;i++) {
    const changed=wire.slice(0,i)+String.fromCharCode(wire.charCodeAt(i)^1)+wire.slice(i+1);
    assert.throws(()=>start(undefined,changed),/Manifest/);
  }
  const token=h.grant('positive');
  assert.throws(()=>start(token,wire,data.payload+' '),/Source/);
  assert.throws(()=>start(token),/Denied/);
  assert.throws(()=>start().consume(m.images[0].pe),/Lifetime/);
  assert.deepEqual(data.expected[85],{result:{fault:'Overflow'},spent:5,calls:1});
  assert.deepEqual(data.args[10],[-1,-2147483648,-1]);
  for(const image of m.images) {
    const fresh=()=>h.begin(h.grant(image.id),image.id,target,wire,data.payload);
    const assembly=caller(data,image.id==='negative');
    const receipts=[JSON.stringify([hash(read('offset.c')),hash(read('win-offset.s')),hash(assembly)]),
      JSON.stringify([m.leaf,m.control,image.caller]),image.pe];
    const phases=['inputs','objects','consume'];
    for(let i=0;i<=3;i++) {
      const s=fresh();
      for(let j=0;j<i;j++) s[phases[j]](receipts[j]);
      if(i<3) assert.throws(()=>s[phases[i]](receipts[i]+'!'),/Measurement/);
      assert.throws(()=>s.consume(image.pe),/Lifetime/);
    }
  }
});

test('GNU as independently reproduces Win64 caller text without linking or running',{
  skip:process.platform!=='linux'||process.arch!=='x64'
},()=>{
  const cwd=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'offset-text-'));
  const tool=(file,args,input)=>require('node:child_process').execFileSync('/usr/bin/'+file,args,
    {cwd,env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},timeout:5000,input});
  try {
    for(const image of m.images) {
      const asm=caller(data,image.id==='negative');
      assert.equal(hash(asm),image.assembly);
      tool('as',['--64','-o','caller.o'],asm.replace(/^\.seh.*$/gm,''));
      tool('objcopy',['-O','binary','-j','.text','caller.o','caller.bin']);
      const text=fs.readFileSync(path.join(cwd,'caller.bin'));
      checkCaller(text,data,image);
      for(const at of [10,16,35,6027+13]) {
        const bad=Buffer.from(text); bad[at]^=1;
        assert.throws(()=>checkCaller(bad,data,{...image,text:hash(bad)}));
      }
    }
  } finally {fs.rmSync(cwd,{recursive:true,force:true});}
});
