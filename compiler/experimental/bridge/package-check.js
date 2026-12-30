'use strict';

// The only optional source is one audited Git blob. Native execution requires a separate explicit gate.
// The preflight and verifier stay outside the native generation processes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {join} = require('node:path');
const {execFileSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const {decode} = require('./hosted');
const stack = require('./stack-check');
const boot=join(__dirname,'../../../bootstrap');
const hash=b=>createHash('sha256').update(b).digest('hex');
function pin(b,digest) {
  assert.equal(hash(b),digest);
  return b;
}
function check(snapshot=false,native=false,corpus=null,refusal=false) {
  assert(!refusal || (native && !corpus));
  assert(!corpus || native);
  assert(!native || snapshot);
  assert.equal(process.platform,'linux');
  assert.equal(process.arch,'x64');
  const cwd=fs.mkdtempSync('/tmp/runelle-package-');
  const env={PATH:'/usr/bin:/bin',LC_ALL:'C',TMPDIR:cwd,GIT_NO_LAZY_FETCH:'1'};
  const run=(cmd,args,input,dir=cwd)=>execFileSync(cmd,args,{input,cwd:dir,env,timeout:15000,maxBuffer:1<<20});
  const read=name=>fs.readFileSync(join(cwd,name));
  const write=(name,b)=>fs.writeFileSync(join(cwd,name),b,{flag:'wx'});
  const local=name=>fs.readFileSync(join(__dirname,name));
  try {
    const script=pin(local('package-stage.sh'),'47617b82c24c711e7193cdac62eba7463a250080263820cdec6310cf20591461');
    const sources={
      historical:pin(fs.readFileSync(join(boot,'compiler.runelle')),'17f5cf7425a112e4391dccf6927462a849cc42d6a42815cb01d408a691f3c26a'),
      recursive:pin(local('recursive.runelle'),'7de27b8d7151362ca1dbe932d39f7c756daa6c39fc03ecfccdad75261fc4669a'),
      package:pin(local('package.runelle'),'aceba2e483da619c214e24b6da042adbc3ce4d99202b264d708ed424964c4296'),
      parse:pin(local('parse.runelle'),'a2ab97fbe19250391955f0b2c5c939930291342881c34c970181e9d7f1bebf70'),
      root:pin(local('root.runelle'),'c466748b9522dccd9ae0d22071c0e9ee8262534634e43c7f67beb0a9e2d2dde9')
    };
    if (snapshot) {
      sources.snapshot=pin(run('git',['cat-file','blob',
        'df5f6756edb3365d3a89fb5b16682f50419ead0e:bootstrap/compiler.runelle'],undefined,__dirname),
        '6f2e675d1905c79dc40d2333cdc3d7da2939ef9a01b5d3b7513287ccb78d5c61');
    }
    write('historical.runelle',sources.historical);
    write('seed.js',pin(fs.readFileSync(join(boot,'seed.js')),'64f90acf9de7964b8bbdead732d3202c21018735eb7f98ca7126257583adb045'));
    run(process.execPath,['seed.js','historical.runelle','seed.bin']);
    const seed=decode(pin(read('seed.bin'),'71d20ab511d44749d0b9cae9da51e0b544ec43b92b251fd05ee6184f4b0926a5'),false);
    const compiler=decode(pin(seed(sources.historical).bytes,'718027c77e482e47bac1174423b46d4220e126ee210705e6cf575cbde853f895'),true);
    const pack=decode(pin(seed(sources.package).bytes,'d56f4efc605c27139af6f43b9ac2ae562098c8f6119f7d587e747dc35d1a37ff'),true);

    // Test each possible object padding length, plus the declaration,
    // scratch, input and output ceilings. No such object enters a linker.
    const main=body=>'system art main()->Int{'+body+'}';
    const chain=n=>'system '+Array.from({length:n-1},(_,i)=>
      'art z'+String.fromCharCode(97+Math.floor(i/26),97+i%26)+'()->Int{return 0}').join('')+'art main()->Int{return 1}';
    const deep=n=>main('return '+'get('.repeat(n)+'0'+')'.repeat(n));
    for (let n=0;n<8;n++) sources['pad'+n]=Buffer.from(main('1 '.repeat(n)+'return 0'));
    sources.table=Buffer.from(chain(91));
    sources.stack=Buffer.from(deep(27));
    sources.size=Buffer.from(main('return 0').padEnd(31545));
    const rejected=[chain(92),deep(28),main('return 0').padEnd(31546),main('return main()'),
      main('return missing()'),main('return 2147483648'),main('return 0')+'!',sources.package.subarray(0,-2)];
    if (snapshot) {
      const over=Buffer.from(sources.snapshot.toString().replace('sub(ch(),96)','mul(ch(),96)'));
      assert.equal(over.length,31545);
      assert.equal(compiler(over).bytes.length,54540);
      rejected.push(over);
    }
    rejected.forEach((s,i)=>{
      const b=Buffer.from(s);
      assert.deepEqual(pack(b),{status:2,bytes:Buffer.alloc(0)});
      write('reject'+i+'.runelle',b);
    });
    const alignment=new Set();
    for (const [key,input] of Object.entries(sources)) {
      if (key!=='historical') write(key+'.runelle',input);
      const {bytes,status}=compiler(input);
      assert.equal(status,0);
      const mode=key==='historical'?'compiler':key==='table'?'snapshot':(['recursive','package','root','parse','snapshot'].includes(key)?key:'boundary');
      stack.checkAssembly(input,bytes,mode);
      decode(bytes,true);
      write(key+'.bin',bytes);
      // GNU as builds the complete reference ELF in a separate file.
      run('as',['--64','-o',key+'.ref'],'.section .runelle,"ax",@progbits\n.globl _blobcode\n_blobcode:\n.incbin "'+key+'.bin"\n');
      const expected=read(key+'.ref'), usage={};
      assert.deepEqual(pack(input,false,usage),{status:0,bytes:expected});
      assert(usage.cells<=58635 && usage.cellSeven<=27);
      if (key.startsWith('pad')) alignment.add(bytes.length%8);
      if (key==='snapshot') {
        assert.deepEqual([input.length,bytes.length,usage.cells,usage.cellSeven],[31545,54539,58635,27]);
        pin(bytes,'d520699395480e9618afd0b165140c1b519e5bcb84cd76e2acf96b7aff3ba8f4');
        pin(expected,'05fb497d403f6314f034c596cda93721e82a810f9fdad930cb21dcf542ebc889');
      }
    }
    assert.equal(alignment.size,8);
    write('entry.S',pin(fs.readFileSync(join(boot,'darwin/entry.S')),'b4b206120e27830afd819c5b95ff7e4976e0b7bd14264683aeb548b084b638d4')
      .toString().replace(/^\.endmacro$/gm,'.endm'));
    write('runtime.c',pin(fs.readFileSync(join(boot,'darwin/runtime.c')),'2d6a14b67ded875c6d17d5c864cbeab8498917923caf36322edfb4361a113138'));
    run('cc',['-c','entry.S','-D__exit=_exit',...['start','read','write','get','put','abort'].map(s=>'-D_runelle_'+s+'=runelle_'+s),'-o','entry.o']);
    run('cc',['-O2','-c','runtime.c','-o','runtime.o']);
    run('cc',['runtime.o','entry.o','package.ref','-Wl,-z,noexecstack','-o','package']);
    pin(read('package'),'a24b89f15e98c6a72fb29f06da4a6daf2236d974b21ae07cd526ad2b4b6e930e');
    stack.linked(cwd,read('package.bin'),'package');
    const staged=fs.readdirSync(cwd);
    const manifest=()=>staged.map(k=>hash(read(k))+'  ../'+k+'\n').join('');
    write('manifest',manifest());

    // A stale source must stop the native script before any build product.
    const bad=join(cwd,'bad');
    fs.mkdirSync(bad);
    fs.appendFileSync(join(cwd,'package.runelle'),' ');
    assert.throws(()=>run('/bin/sh',['-s'],script,bad),e=>e.status===1);
    assert.deepEqual(fs.readdirSync(bad),[]);
    fs.writeFileSync(join(cwd,'package.runelle'),sources.package);

    // A corrupt comparison object with an internally consistent
    // manifest must still fail before the first compiler link.
    const ref=read('package.ref'), changed=Buffer.from(ref);
    changed[64]^=1;
    fs.writeFileSync(join(cwd,'package.ref'),changed);
    fs.writeFileSync(join(cwd,'manifest'),manifest());
    assert.throws(()=>run('/bin/sh',['-s'],script,bad),e=>e.status===1);
    assert.deepEqual(read('bad/first.o'),ref);
    assert(!fs.existsSync(join(bad,'first')));
    fs.writeFileSync(join(cwd,'package.ref'),ref);
    fs.writeFileSync(join(cwd,'manifest'),manifest());

    for (const dir of ['a','b']) {
      fs.mkdirSync(join(cwd,dir));
      run('/bin/sh',['-s'],script,join(cwd,dir));
      for (const key of Object.keys(sources)) assert.deepEqual(read(dir+'/'+key+'.o'),read(key+'.ref'));
    }
    assert.deepEqual(fs.readdirSync(join(cwd,'a')),fs.readdirSync(join(cwd,'b')));
    for (const name of fs.readdirSync(join(cwd,'a'))) assert.deepEqual(read('a/'+name),read('b/'+name));
    console.log('Two native package builds matched,',Object.keys(sources).length,'ELF comparisons,',
      rejected.length,'empty refusals, two staging refusals, three identical compiler links');
    if (native) return require('./current-check').qualify(cwd,sources,corpus,refusal);
    else if (snapshot) console.log('Pinned #219 matched as data only, 54539 code bytes and 55232 ELF bytes');
  } finally { fs.rmSync(cwd,{recursive:true,force:true}); }
}
if (require.main===module) {
  const modes=new Map([
    ['--current',false],['--current-native',false],['--refusal',true],
    ['--cells','cells'],['--scanner-state','state'],['--bump','bump'],['--eat','eat'],['--space','space'],['--next','next'],['--stage','stage']
  ]);
  const option=process.argv[2];
  assert(process.argv.length===2 || (process.argv.length===3 && modes.has(option)));
  check(modes.has(option),modes.has(option) && option!=='--current',null,modes.get(option));
}
module.exports={check};
