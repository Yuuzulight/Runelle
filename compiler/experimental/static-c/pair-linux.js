'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {hash}=require('./corpus');
const {symbol,linux}=require('./pair-caller');
const {rows,payload}=require('./pair-data');
const {check}=require('./pair');
const read=f=>fs.readFileSync(path.join(__dirname,f),'utf8').replaceAll('\r\n','\n');

function inspect(code,body,offsets) {
  const start=code.length-body.length;
  assert(code.subarray(start).equals(body));
  assert.equal(new Set(offsets).size,rows.length);
  offsets.forEach((at,i)=>{
    assert(at>=11 && at+8<=start);
    assert.equal(at+4+code.readInt32LE(at),start);
    assert.deepEqual([code[at-11],code[at-6],code[at-1]],[0xbf,0xbe,0xe8]);
    assert.deepEqual([code.readInt32LE(at-10),code.readInt32LE(at-5)],rows[i]);
    assert.equal(code.subarray(at+4,at+8).toString('hex'),'48890424');
  });
}

test('checked SysV quotient and remainder returns reach the Runelle consumer',{
  skip:process.platform!=='linux'||process.arch!=='x64'
},()=>{
  const issuer=require('./pair-grant')(),scope=['linux-x64',0,'image'];
  const session=issuer.begin(issuer.grant(...scope),...scope,read('pair-manifest.json'),payload);
  const source=read('pair.c'),ref=read('pair-linux.s'),asm=linux(rows);
  session.inputs(JSON.stringify([hash(source),hash(ref),hash(asm)]));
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
    assert.equal(offsets.length,rows.length);
    session.objects(JSON.stringify([hash(bytes('leaf.o')),hash(bytes('caller.o'))]));
    for(const file of ['leaf','ref']) {
      tool('ld',['-static','-s','--build-id=none','-z','noexecstack','-e','_start','-o',file,'caller.o',file+'.o']);
      const headers=tool('readelf',['-Wl',file]);
      assert.doesNotMatch(headers,/INTERP|DYNAMIC|RWE/);
      assert.match(headers,/GNU_STACK.*RW /);
      assert.match(tool('readelf',['-r',file]),/There are no relocations/);
    }
    assert(bytes('leaf').equals(bytes('ref')));
    const linked=code('leaf');
    inspect(linked,body,offsets);
    for(const at of [offsets[0]-10,offsets[1]-5,offsets[2],offsets[3]+4,linked.length-1]) {
      const bad=Buffer.from(linked); bad[at]^=1;
      assert.throws(()=>inspect(bad,body,offsets));
    }
    session.consume(hash(bytes('leaf')));
    const records=execFileSync('./leaf',[],{cwd,env:{},timeout:2000,maxBuffer:1024});
    assert.equal(records.length,rows.length*8);
    rows.forEach((row,i)=>check(...row,records.readBigUInt64LE(i*8)));
    console.log(rows.length,'native by-value returns checked');
  } finally {fs.rmSync(cwd,{recursive:true,force:true});}
});
