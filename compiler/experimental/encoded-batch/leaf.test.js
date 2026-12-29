'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {validate,linked}=require('../bytes-native-checks');
const {pack}=require('./model');
const {lower}=require('./ir');
const {prepare}=require('./result');
const leaf=require('./leaf');

function qualify(t,host=process) {
  for (const target of [host,process])
    if (target.platform!=='linux'||target.arch!=='x64') throw Error('Requires Linux x64');
  const cwd=fs.mkdtempSync('/tmp/runelle-er01-');
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
  const read=name=>fs.readFileSync(join(cwd,name));
  const tool=(file,args)=>execFileSync(file,args,{cwd,timeout:10000,env:{PATH:'/usr/bin:/bin',LC_ALL:'C'}});
  tool('as',['--64','-o','ref.o',join(__dirname,'leaf.s')]);
  assert.match(String(tool('readelf',['-r','ref.o'])),/There are no relocations/);
  tool('objcopy',['-O','binary','-j','.text','ref.o','ref.bin']);
  const code=read('ref.bin'),object=leaf();
  validate(object,code);
  for (const at of [18,160,413,424,480,object.length-1]) {
    const bad=Buffer.from(object);
    bad[at]^=1;
    assert.throws(()=>validate(bad,code),assert.AssertionError);
  }
  fs.writeFileSync(join(cwd,'leaf.o'),object);
  tool('cc',['-std=c11','-O2','-Wall','-Werror',join(__dirname,'leaf-host.c'),
    'leaf.o','-Wl,-z,noexecstack,--fatal-warnings','-o','probe']);
  const exe=read('probe'),symbols=String(tool('readelf',['-Ws','probe']));
  const sections=String(tool('readelf',['-WS','probe']));
  const start=linked(exe,symbols,sections,code);
  exe[start+code.length-1]^=1;
  assert.throws(()=>linked(exe,symbols,sections,code),assert.AssertionError);
  const output=tool('./probe',[]);
  let cursor=0,complete=0,faults=0,refused=0;
  for (const text of ['AAAA','QUJD','ZZZZ','!ABC','A!BC','AB!C','ABC!','aBCD'])
    for (let cap=0;cap<=24;cap++) for (const budget of [0,1,2,3,4,5,256]) {
      const status=output[cursor++];
      const record=output.subarray(cursor,cursor+128);
      cursor+=128;
      if (text==='aBCD' && budget>0) {
        assert.equal(status,1);
        assert.deepEqual(record,Buffer.alloc(128));
        refused++;
      } else {
        assert.equal(status,0);
        const call=prepare(lower(cap),pack(text),budget);
        assert.deepEqual(record,Buffer.from(call.write()));
        if (call.read(record).kind==='Complete') complete++;
        else faults++;
      }
    }
  assert.equal(cursor,output.length);
  t.diagnostic(JSON.stringify({complete,faults,refused}));
}

test('fixed private leaf ELF identity and foreign execution refusal',t=>{
  const object=leaf();
  validate(object,object.subarray(480));
  assert.equal(createHash('sha256').update(object).digest('hex'),'a22c7ef9c335f37563b63da43c2381e67f6a9305e7800e22e6b5d2219651fc14');
  for (const host of [{platform:'linux',arch:'arm64'},{platform:'darwin',arch:'x64'}])
    assert.throws(()=>qualify(t,host),/Requires Linux x64/);
});
if (process.platform==='linux' && process.arch==='x64')
  test('independently assembled single-quartet leaf ABI probe',t=>qualify(t));
else test('refuse local execution outside Linux x64',t=>assert.throws(()=>qualify(t),/Requires Linux x64/));
