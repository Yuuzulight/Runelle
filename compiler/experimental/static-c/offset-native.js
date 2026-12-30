'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {host}=require('./manifest');
const {target}=require('./contract');
const {hash}=require('./corpus');
const {symbol,limits,corpus,decode}=require('./offset');
const caller=require('./offset-caller');
const read=f=>fs.readFileSync(path.join(__dirname,f),'utf8').replaceAll('\r\n','\n');

function checkRecords(bytes,expected) {
  assert.equal(bytes.length,expected.length*16);
  expected.forEach(({result,spent,calls},i)=>{
    const at=i*16,status=bytes.readInt32LE(at),value=bytes.readInt32LE(at+4);
    assert.equal(bytes.readUInt32LE(at+8),spent);
    assert.equal(bytes.readUInt32LE(at+12),calls);
    if (!calls) assert.deepEqual([status,value],[3,0]);
    else assert.deepEqual(decode(status,value),result);
  });
}

// Verify register loads from the linked instruction stream independently of
// the caller's BigInt packing. Every rel32 must land on the reviewed body.
function checkText(text,body,offsets,args) {
  const start=text.length-body.length;
  assert.deepEqual(text.subarray(start),body);
  assert.equal(new Set(offsets).size,args.length);
  offsets.forEach((at,i)=>{
    assert(at>=16 && at+4<=start);
    assert.equal(text[at-1],0xe8);
    assert.equal(at+4+text.readInt32LE(at),start);
    assert.deepEqual([...text.subarray(at-16,at-14)],[0x48,0xbf]);
    assert.equal(text[at-6],0xbe);
    assert.deepEqual([at-14,at-10,at-5].map(p=>text.readInt32LE(p)),args[i]);
  });
}

test('pinned SysV offset image matches the checked interpreter', {
  skip:process.platform!=='linux'||process.arch!=='x64'
},()=>{
  const {args,payload,expected}=corpus(read('offset.runelle'));
  const issuer=host();
  const session=issuer.begin(issuer.grant('offset'),read('offset-manifest.json'),target,'offset',payload);
  const source=read('offset.c'),ref=read('offset.s');
  session.inputs(JSON.stringify([[hash(source),hash(ref)]]));
  const cwd=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'static-offset-'));
  const tool=(file,args,input)=>execFileSync('/usr/bin/'+file,args,{cwd,input,timeout:5000,
    env:{PATH:'/usr/bin:/bin',LC_ALL:'C',TMPDIR:cwd}}).toString();
  const bytes=f=>fs.readFileSync(path.join(cwd,f));
  function code(f) {
    tool('objcopy',['-O','binary','-j','.text',f,f+'.bin']);
    return bytes(f+'.bin');
  }
  try {
    assert.equal(tool('gcc',['-dumpmachine']).trim(),'x86_64-linux-gnu');
    tool('as',['--64','-o','caller.o'],caller(args));
    tool('as',['--64','-o','ref.o'],ref);
    tool('gcc',['-std=c11','-O2','-Wall','-Werror','-ffreestanding','-fno-ident',
      '-fno-asynchronous-unwind-tables','-fno-stack-protector','-fno-pie',
      '-fcf-protection=none','-x','c','-c','-','-o','offset.o'],source);
    for (const file of ['offset.o','ref.o']) {
      assert.equal(tool('nm',['-g',file]).trim(),'0000000000000000 T '+symbol);
      assert.match(tool('readelf',['-r',file]),/There are no relocations/);
    }
    const body=code('ref.o');
    assert.deepEqual(code('offset.o'),body);
    assert.equal(tool('nm',['-u','caller.o']).trim(),'U '+symbol);
    const reloc=tool('readelf',['-Wr','caller.o']).split('\n').filter(s=>s.includes('R_X86_64'));
    const offsets=reloc.map(s=>{
      const match=/^([0-9a-f]+)\s+\w+ R_X86_64_PLT32\s+0+ (\w+) - 4$/.exec(s);
      assert.equal(match?.[2],symbol);
      return parseInt(match[1],16);
    });
    assert.equal(offsets.length,args.length);
    session.objects(JSON.stringify([hash(bytes('caller.o')),hash(bytes('offset.o')),offsets.map(()=>symbol)]));
    for (const name of ['offset','ref']) {
      tool('ld',['-static','-s','--build-id=none','-z','noexecstack','-e','_start','-o',name,'caller.o',name+'.o']);
      const headers=tool('readelf',['-Wl',name]);
      assert.doesNotMatch(headers,/INTERP|DYNAMIC|RWE/);
      assert.match(headers,/GNU_STACK.*RW /);
      assert.match(tool('readelf',['-r',name]),/There are no relocations/);
    }
    assert.deepEqual(bytes('offset'),bytes('ref'));
    const calls=tool('objdump',['-d','-Mintel','offset']).split('\n').filter(s=>/\bcall\b/.test(s));
    assert.equal(calls.length,args.length*(limits.length+1));
    assert(calls.every(s=>/call\s+0x[0-9a-f]+$/.test(s)));
    const linked=code('offset');
    checkText(linked,body,offsets,args);
    for (const i of [offsets[0]-14,offsets[1]-10,offsets[2]-5,offsets[3],linked.length-1]) {
      const bad=Buffer.from(linked); bad[i]^=1;
      assert.throws(()=>checkText(bad,body,offsets,args),assert.AssertionError);
    }
    session.consume(hash(bytes('offset')));
    const records=execFileSync('./offset',[],{cwd,env:{},timeout:2000,maxBuffer:4096});
    checkRecords(records,expected);
    console.log({records:expected.length,calls:expected.filter(x=>x.calls).length,
      overflow:expected.filter(x=>x.result.fault==='Overflow').length});
  } finally {fs.rmSync(cwd,{recursive:true,force:true});}
});
