'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {hash}=require('./corpus');
const {expected,check}=require('./pair');
const {rows,payload}=require('./pair-data');
const {words,encode,decode,accept,caller}=require('./single-code');
const {callerCode}=require('./single-pe');
const host=require('./single-grant');
const read=f=>fs.readFileSync(path.join(__dirname,f),'utf8').replaceAll('\r\n','\n');
const wire=read('single-manifest.json'),baseline=read('pair-manifest.json');
const m=JSON.parse(wire);

// Read the CMP and CMOVE operands from the independent instruction model.
// An unmatched value leaves ECX at zero. Never execute mutated bytes.
function exitFor(code,rax) {
  let ecx=0;
  for(let at=21;at<252;at+=21) {
    if(rax===code.readBigUInt64LE(at+2)) ecx=code.readUInt32LE(at+11);
  }
  return ecx;
}

test('one full-width comparison stream rejects all 768 bit flips and false combinations',()=>{
  assert.equal(new Set(words).size,11);
  const all=new Set();
  let changed=0,mixed=0;
  for(const [index,row] of rows.entries()) {
    const code=callerCode(index),value=expected(...row),status=exitFor(code,value);
    assert.deepEqual(accept(index,status),check(...row,value));
    for(const word of words) {
      const token=exitFor(code,word);
      assert.equal(token,encode(index,word));
      assert.equal(decode(index,token),word);
      all.add(token);
      if(word!==value) assert.throws(()=>accept(index,token),/Protocol/);
    }
    for(let bit=0n;bit<64n;bit++) {
      assert.throws(()=>accept(index,exitFor(code,value^(1n<<bit))),/Carrier|Protocol/);
      changed++;
    }
    for(const high of words) for(const low of words) {
      const hybrid=(high&0xffffffff00000000n)|(low&0xffffffffn);
      if(hybrid!==value) {
        assert.throws(()=>accept(index,exitFor(code,hybrid)),/Carrier|Protocol/);
        mixed++;
      }
    }
    for(let bit=0;bit<32;bit++) assert.throws(()=>accept(index,(status^(1<<bit))>>>0),/Carrier/);
    for(const other of rows.keys()) if(other!==index)
      assert.throws(()=>accept(other,status),/Carrier/);
    for(const invalid of [0,-1,status+2**32,status+0.5,NaN,null,BigInt(status),{},''])
      assert.throws(()=>accept(index,invalid),/Carrier/);
  }
  assert.equal(changed,768);
  assert.equal(mixed,1390);
  assert.equal(all.size,132);
  console.log({changed,mixed});
});

test('single-use issuer binds the baseline, phase, input row, image and sole completion',()=>{
  const issuer=host();
  const start=(token=issuer.grant(0),doc=wire,old=baseline,data=payload)=>
    issuer.begin(token,'win32-x64',0,doc,old,data);
  for(const i of [-1,1.5,rows.length,'0']) assert.throws(()=>issuer.grant(i),/Row/);
  for(const token of [null,{},host().grant(0),issuer.grant(1),
    require('./pair-grant')().grant('win32-x64',0,'low')]) assert.throws(()=>start(token),/Denied/);
  const token=issuer.grant(0);
  assert.throws(()=>issuer.begin(token,'linux-x64',0,wire,baseline,payload),/Target/);
  assert.throws(()=>start(token),/Denied/);
  assert.throws(()=>start(undefined,wire,baseline+' '),/Baseline/);
  assert.throws(()=>start(undefined,wire,baseline,payload+' '),/Source/);
  for(let i=0;i<wire.length;i++) {
    const bad=wire.slice(0,i)+String.fromCharCode(wire.charCodeAt(i)^1)+wire.slice(i+1);
    assert.throws(()=>start(undefined,bad),/Manifest/);
  }
  assert.throws(()=>start().finish(0),/Lifetime/);
  for(const [i,row] of rows.entries()) {
    const image=m.images[i];
    const fresh=()=>issuer.begin(issuer.grant(i),'win32-x64',i,wire,baseline,payload);
    const inputs=JSON.stringify([hash(read('pair.c')),hash(read('pair-windows.s')),hash(caller(i))]);
    const objects=JSON.stringify([m.leaf,m.control,image.caller]);
    const status=encode(i,expected(...row));
    for(const [phase,value] of [['inputs',inputs],['objects',objects],['consume',image.pe],['finish',status]]) {
      const s=fresh();
      if(phase!=='inputs') s.inputs(inputs);
      if(phase==='consume'||phase==='finish') s.objects(objects);
      if(phase==='finish') s.consume(image.pe);
      assert.throws(()=>s[phase](phase==='finish'?0:value+'!'),/Measurement|Carrier/);
      assert.throws(()=>s[phase](value),/Lifetime/);
    }
    const s=fresh();
    s.inputs(inputs); s.objects(objects); s.consume(image.pe);
    assert.deepEqual(s.finish(status),check(...row,expected(...row)));
    assert.throws(()=>s.finish(status),/Lifetime/);
    assert.throws(()=>s.consume(image.pe),/Lifetime/);
  }
});

test('GNU as independently reproduces the one-call Win64 caller text',{
  skip:process.platform!=='linux'||process.arch!=='x64'
},()=>{
  const cwd=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'single-'));
  const tool=(file,args,input)=>execFileSync('/usr/bin/'+file,args,{cwd,input,timeout:5000,
    env:{PATH:'/usr/bin:/bin',LC_ALL:'C',TMPDIR:cwd}});
  try {
    for(const index of rows.keys()) {
      const asm=caller(index);
      assert.equal(hash(asm),m.images[index].assembly);
      tool('as',['--64','-o','caller.o'],asm.replace(/^\.seh.*$/gm,''));
      tool('objcopy',['-O','binary','-j','.text','caller.o','caller.bin']);
      assert.deepEqual(fs.readFileSync(path.join(cwd,'caller.bin')),callerCode(index));
    }
  } finally {fs.rmSync(cwd,{recursive:true,force:true});}
});
