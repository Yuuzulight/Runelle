'use strict';

// Opt-in Linux x64 qualification of one immutable compiler source.
// No source path, executable path or program input comes from the CLI.
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {execFileSync,spawnSync}=require('node:child_process');
const fs=require('node:fs');
const {join}=require('node:path');
const {decode,decodeCurrent,decodeComponent}=require('./hosted');
const stack=require('./stack-check');
const env={PATH:'/usr/bin:/bin',LC_ALL:'C'};
const digest=b=>createHash('sha256').update(b).digest('hex');
const pin=(bytes,hash)=>assert.equal(digest(bytes),hash);
const pins={
  refusalParse:{
    source:'d6fd07a0bb2a2f141f7b2608c6f59dac73ae2986220aa7d8912318e31c3eb802',
    raw:'15de32f5502ad2d19c2da461aa6d6e21bc2069f8d0d4af391e4d5a99a4868561',
    object:'cc6f598a5296577b719bd85c2e0ef6edc5b0766eb68200df9a4e369919a70bb4',
    linked:'042ec65da3e3584acd8748ee3c063240961af0e8a40761a12aafeab0dee61829',
    count:4947
  },
  refusalRoot:{
    source:'d481f0ac274ccdda70bb0142c35614bd510f0554990f923d1b089d9f90cb992b',
    raw:'d58ef475162ef017be95b0abd7ea117707d37033e2b65e789c1b68e1dc4afc8c',
    object:'5db75023163f2e8d63fe709e6eefe85b2dbe5ec3c8d38ee5223183381eca5c3c',
    linked:'4d9723497f195f956b2cdde893639399dd81cb66bce274bfe024f5f4f93f5fe3',
    count:5378
  },
  cellParse:{
    source:'fe9fa74c90d7f07795b1ad0346c03f30f0807779966024a7db6524133498dd60',
    raw:'49c8994ef70a578714cafcf98c8a4fb1359938d2054f581e285b80f2344ad75b',
    object:'ccbb6eb24a79d998232684c5e4348556c93672234aa39d18dc9c0fc2e0babb12',
    linked:'cd2d29c9d248b87b277315a71562738f90cfd1ab960a522460513df48b8a6ab3',
    count:5061
  },
  cellRoot:{
    source:'afade8cf6df91fe16ed9dc1c3fa1b6179f3126a317d0384a5885e51e3737d16d',
    raw:'28e7256a196fb8f7d8cebcbb8ea4a3c5f324f3c64e87882bd36c886416ce916b',
    object:'d1fa22fa628c2f1a99a5fb4e817bf9e4059d18849ded7cb724e17fcd88f34ac2',
    linked:'87661a54538504566cc61674903985d6d7b04dfabea3ac2626a4317961b0ef22',
    count:5489
  },
  stateParse:{
    source:'41a9ecf09be921fd8f341939d9da5034b924d41aa1f3aa402b5703e096baab7f',
    raw:'d2364bfacf3d9dc3090c490016b7c78eec760b2c83c0076b50a959484694db50',
    object:'da2d84888c8cc2baeef8c54660f07429afeb7c241a3683d60c7bd093bf80ff88',
    linked:'d03a08317218e6ead6ce428f67cbc08ab73b77d085d66fbf766fc155a3fb15ca',
    count:5218
  },
  stateRoot:{
    source:'a8225bbac8765214ad13b1540c8a6eda169e56575dea428f67d86779afab9b6d',
    raw:'b37984dccc67e270d827089535a35808060897cbcace5d886ebd5ecbca29f803',
    object:'b6f8e7a819ca7047bd8e7ca7a5dab769cd0f636d81b3518fd16791b4a36f430a',
    linked:'a8872d309cfe103b804ac13ac123682d87d67dc30fe0a95d13ef497945737c50',
    count:5986
  },
  bumpParse:{
    source:'ec38a7e6f15a9e0622d610e35120993884a780d1eb25be4451cbad193203c632',
    raw:'f88d6ecec10ee5c154db6c0c6486871724f4d1c4c7e1dec6d3f90126da349c06',
    object:'b6f2576021630ada716807d45c8a662904bf76ba362a25a0cebfab99766b3f5e',
    linked:'53c7d940d8b135af18048caf035b154a5e374f520d3647130ff81be9316e6503',
    count:5559
  },
  bumpRoot:{
    source:'52c523ce7d4fa239a53862717a013ae35b132a0359535711c285a8945a41a09f',
    raw:'8b0a27eb489c45f13479de7f9e07de9118f315360e9ad3eb30279c7729f8d8b6',
    object:'8a6ceadf4591a83c02e885d9aced3aba591a15a869f39b4931112a89b2bf8b5a',
    linked:'7d20bdba35846cc4f39a02131c75f1fd15c24b8c15a09174c0f70541cf6d0684',
    count:6621
  },
  eatParse:{
    source:'62fc0a0c7e58e65eadd463c1e17d5c2aafbbd5827be14cb13438352d2dc84fa9',
    raw:'93c778717049216b9579e33d7b8793cfc51556ab534649b163324a76cb8626de',
    object:'dc9e8a344cee2b8f0b3bd6249213de871c8a21e905826ae056e9813ac81e95fd',
    linked:'e8ee6ff26ae25d7e69d07dbb4b693eca9ad405a79db2798cfe002ff3a1c65d99',
    count:6031
  },
  eatRoot:{
    source:'9fc38ca6d26ac8087d8461e7b2df8a018929454edaf985c279630e57e3197fe3',
    raw:'6b115d4447a89ea383c33ba092b17f97a8a3a888a571c97fd5bb40a8876effb4',
    object:'bc8923b6ba594c3feba47e0e60ca23b634a0c94be2589a84ada1bd3700e13d03',
    linked:'6edb4d5c7b919bcf55154d84f2cb06c5ea26abf5d489a598d378ce43b5f33d07',
    count:7165
  },
  spaceParse:{
    source:'8b743078745434a51688c1bb4c5b82a42ccb851f86fff6f2aea3068ac51b0ffc',
    raw:'b4c4d233abe91ffb968a6bd714bab899a875a2b335a4b13cac210376a2369fa9',
    object:'064816902ee5abb426cf7a2f6559ceb03ccb02233b1bf653e69dcee5cb44be4c',
    linked:'ba688b1fd5a264c2cd1efb5ca4bbc39627b0b5bbc33653fa10afd167e2f44f13',
    count:6331
  },
  spaceRoot:{
    source:'f117e961687003e7cc82d5032c9fc371856effcdd1f535d99b60d10f8113d490',
    raw:'7e175afa91ebf410bdb5cab823980367d54b6c297dae48178af761e8ad71865e',
    object:'f7aef98cebe354a6bac7f702d5f8565427dda6f47eaee26dfea84440d71f69a5',
    linked:'7708ae6752e222ce754f13d887207779c97269b87e75462e2cbae1d205e8b6e4',
    count:7651
  },
  stage:{
    source:'de27b6a9d956ec5c7b96b4a37b47cb0346918133f6cf7358242eca8accac94e2',
    raw:'900abc6e3a684cfb22fd75b2bbd969ee527588f8bb068012f2a514516eeabd96',
    object:'fd7dc82cb9f65314a556c1e3f410f9f922b4b65f37fd91b3214fda064df3e1fa',
    linked:'c4e65e231d87277efe7e965877e6e09862c3abe53a5bb9fda4d6cbe25f9619bc',
    count:651
  },
  frontend:{
    raw:'f4bb5975ab0981990db6fc151d63dadb54ff6ac1f331911a0df628d1525c0ff9',
    object:'132f1dd0a18f4473c03dfececf6bfccfde4c60814130df0a27ddb6a5d2ac1d06',
    linked:'ae2b2fe5a4a4d40e66bdc6ee3e6c6f94c3b6636aa53bdae99fe7c5a80fa50b27',
    count:5385
  },
  backend:{
    raw:'0cfbdfb7f7fe9ea6339872d58ba03fe2046281b81c5f59b0fdc085dbbf75229e',
    object:'5b5191b933991f81896f4c98a1461d8de623464fda31da4fa190541b4dc94eb8',
    linked:'519988fe5222bf7d71d320c2fc5c264cfcaf8a4a373732f780ea1f381b19674c',
    count:5435
  },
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
function wrap(dir,bytes,name='current') {
  // Only these exact compiler-owned images reach the assembler.
  assert(['current','frontend','backend','refusalParse','refusalRoot','cellParse','cellRoot','stateParse','stateRoot','bumpParse','bumpRoot','eatParse','eatRoot','spaceParse','spaceRoot','stage'].includes(name));
  pin(bytes,pins[name].raw);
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

// Preflight the entire fixed corpus using the decoded optimized images
// before either native component is called. Both stages see the same
// bytes, including the private version tags on the source and prefix.
function components(root,create,build,artifacts,corpus,snapshot) {
  const {valid,scopes,badSource,badPrefix}=corpus;
  const native={}, model={}, peaks={};
  for (const [name,raw,source] of artifacts) {
    const p=pins[name];
    pin(raw,p.raw);
    stack.checkAssembly(source,raw,'currentData');
    const interpret=decodeComponent(raw);
    const peak=peaks[name]={cells:0,calls:0,operands:0};
    model[name]=(input,status=0)=>{
      const usage={},result=interpret(input,false,usage);
      assert.equal(result.status,status);
      if (status) assert.equal(result.bytes.length,0);
      assert.equal(usage.peak,3);
      assert.equal(usage.immediates,name==='frontend'?31:25);
      for (const k of Object.keys(peak)) peak[k]=Math.max(peak[k],usage[k]);
      return result.bytes;
    };
    const dir=create(build+'-'+name), object=wrap(dir,raw,name);
    checkObject(object,raw,p);
    for (const at of [0,16,40,64,71,64+raw.length-1,object.length-1]) {
      const changed=Buffer.from(object);
      changed[at]^=1;
      assert.throws(()=>checkObject(changed,raw,p));
    }
    for (const at of [1,7,raw.length-1]) {
      const changed=Buffer.from(raw);
      changed[at]^=1;
      assert.throws(()=>decodeComponent(changed));
    }
    native[name]=link(root,dir,name,object,raw);
    const changed=fs.readFileSync(join(dir,name));
    changed[changed.length-1]^=1;
    assert.throws(()=>pin(changed,p.linked));
  }
  function replay({frontend,backend}) {
    const objects=[];
    for (const [source,prefix,expected] of valid) {
      const tree=frontend(source);
      assert.deepEqual(tree,prefix);
      const object=backend(tree);
      assert.deepEqual(object,expected);
      objects.push(object);
    }
    for (const [source,tree] of scopes) assert.deepEqual(frontend(source),tree);
    for (const source of badSource) frontend(source,2);
    for (const tree of badPrefix) backend(tree,2);
    // Keep the scalar grammar separate from the bootstrap services.
    // The literal-only helper succeeds. Its compiler-service variant
    // fails even in isolation, long before source or declaration caps.
    const helper='system art bad()->Int{ return 2 } return bad()';
    assert.deepEqual(frontend(Buffer.from(helper)),Buffer.from('020100020000000400','hex'));
    frontend(Buffer.from(helper.replace('return 2','return abort(2)')),2);
    for (const source of [snapshot,...artifacts.map(a=>a[2])]) frontend(source,2);
    return objects;
  }
  replay(model);
  assert.deepEqual(peaks,{
    frontend:{cells:492,calls:22,operands:4},
    backend:{cells:2164,calls:22,operands:4}
  });
  for (const component of Object.values(native)) component(null,3);
  const objects=replay(native);
  console.log('Native #219 components',build,objects.length,'objects,',scopes.length,
    'scope records,',badSource.length,'source and',badPrefix.length,
    'prefix refusals, four profile refusals, two read faults and 22 static mutation refusals');
  return objects;
}

function qualify(root,sources,corpus=null,refusal=false) {
  if (corpus) {
    pin(JSON.stringify(corpus),'81528f6875e6a55a5c33754b67ab0b4e810b8e3fcd8243517379bd01a9fddbee');
    pin(sources.parse,'a2ab97fbe19250391955f0b2c5c939930291342881c34c970181e9d7f1bebf70');
    pin(sources.root,'c466748b9522dccd9ae0d22071c0e9ee8262534634e43c7f67beb0a9e2d2dde9');
  }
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
  let objects;
  for (const build of ['a','b']) {
    const artifacts=[];
    let object=read(build+'/snapshot.o');
    assert.deepEqual(object,read('snapshot.ref'));
    for (let stage=1;stage<=3;stage++) {
      const dir=create(build+stage);
      const execute=stage===1 ? link(root,dir,'snapshot',object,first) : link(root,dir,'current',object,self);
      for (const {input,status,bytes} of cases) {
        const actual=execute(input,status);
        assert.deepEqual(actual,bytes);
        if (corpus && stage===3 && (input===parse || input===sources.root))
          artifacts.push([input===parse?'frontend':'backend',actual,input]);
      }
      execute(null,3);
      const generated=execute(snapshot);
      assert.deepEqual(generated,self);
      object=wrap(dir,generated);
      assert.deepEqual(object,reference);
      if (refusal && stage===3) {
        const hosted=require('./hosted'),check=require('./refusal-check');
        const modes=new Map([
          [true,[require('./refusal-source'),hosted.decodeRefusal,check.verify]],
          ['cells',[require('./cells-source'),hosted.decodeCells,check.verifyCells]],
          ['state',[require('./scanner-state-source'),hosted.decodeState,check.verifyState]],
          ['bump',[require('./bump-source'),hosted.decodeBump,check.verifyBump]],
          ['eat',[require('./eat-source'),hosted.decodeEat,check.verifyEat]],
          ['space',[require('./space-source'),hosted.decodeSpace,check.verifySpace]],
          ['next',[require('./space-source'),hosted.decodeSpace,check.verifyNext]],
          ['stage',[require('./stage-check'),hosted.decodeStage,check.verifyStage]]
        ]);
        assert(modes.has(refusal));
        const [profile,decode,verify]=modes.get(refusal);
        const models={},native={};
        for (const [name,source] of Object.entries(profile.profiles(sources))) {
          const p=pins[name];
          pin(source,p.source);
          const expected=initial(source);
          assert.equal(expected.status,0);
          assert.deepEqual(optimized(source),expected);
          const raw=execute(source);
          assert.deepEqual(raw,expected.bytes);
          stack.checkAssembly(source,raw,name==='stage'?'stage':'currentData');
          models[name]=decode(raw);
          const path=create(build+name),obj=wrap(path,raw,name);
          for (const at of [0,64,obj.length-1]) {
            const bad=Buffer.from(obj);
            bad[at]^=1;
            assert.throws(()=>checkObject(bad,raw,p));
          }
          assert.throws(()=>decode(raw.subarray(1)));
          native[name]=link(root,path,name,obj,raw);
        }
        const results=verify(create(build+'-scalar'),models,native,sources);
        if (objects) assert.deepEqual(results,objects);
        objects=results;
      }
    }
    if (corpus) {
      assert.equal(artifacts.length,2);
      const outputs=components(root,create,build,artifacts,corpus,snapshot);
      if (objects) assert.deepEqual(outputs,objects);
      objects=outputs;
    }
  }
  console.log('Two #219 builds, three native compiler generations each, 9 exact outputs, 7 empty refusals and a read fault per generation, 20 static mutation refusals');
  return objects;
}
module.exports={qualify};
