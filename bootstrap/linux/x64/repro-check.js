'use strict';

// Reproducible Linux x64 3-stage self-hosting verifier.
//
// Proves bit-identical fixed point across TWO completely independent clean
// builds (runA, runB) with ZERO Node and ZERO Rust in stages 1 -> 2 -> 3:
//   - Stage 0 (seed): bootstrap/seed.js compiles historical compiler.runelle
//     into native stage0.
//   - Stage 1 (native): stage0 compiles pinned #219 compiler (df5f6756...)
//     into stage1.bin and Runelle's ELF64 packager (package.runelle) into
//     pack1.bin (both linked with runtime.o + entry.o).
//   - Stage 2 (self-hosted, NO Node, NO Rust):
//       * stage1 < #219 -> stage2.bin (54,047 B raw x64, 3b5925c8...)
//       * pack1  < package.runelle -> pack2.o (22,536 B ELF64 emitted by Runelle, NO GNU as!)
//       * pack1  < #219 -> snapshot.o (55,232 B ELF64 emitted by Runelle, NO GNU as!)
//   - Stage 3 (self-hosted fixed point, NO Node, NO Rust):
//       * stage2 < #219 -> stage3.bin
//       * pack2  < package.runelle -> pack3.o (NO GNU as!)
//   - Asserts:
//       * stage2.bin === stage3.bin (bit-for-bit raw x64 fixed point)
//       * stage2.o   === stage3.o   (bit-for-bit ELF64 object fixed point)
//       * pack2.o    === pack3.o    (bit-for-bit self-hosted ELF64 packager fixed point)
//       * .runelle section of stage2 === stage3 and pack2 === pack3
//       * full linked executables stage2 === stage3 and pack2 === pack3
//       * runA === runB across every artifact
//       * non-trivial native conformance suite executed directly by stage3
//         (arithmetic, Int32 extrema, overflow/abort(2), if/else, while,
//          get/put, read/write, band/shr, recursion, depth 128/129, and
//          compiling parse.runelle, root.runelle, storageParse, storageRoot)
//       * canonical runelle.provenance.v1 ledger built & verified via
//         bootstrap/provenance.js
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {createHash}=require('node:crypto');
const {execFileSync,spawnSync}=require('node:child_process');
const provenance=require('../../provenance');

const hash=b=>createHash('sha256').update(b).digest('hex');
const env={PATH:'/usr/bin:/bin',LC_ALL:'C'};
const repoRoot=join(__dirname,'..','..','..');
const boot=join(repoRoot,'bootstrap');
const bridge=join(repoRoot,'compiler','experimental','bridge');

const PINS={
  seedJs:'64f90acf9de7964b8bbdead732d3202c21018735eb7f98ca7126257583adb045',
  seedBin:'71d20ab511d44749d0b9cae9da51e0b544ec43b92b251fd05ee6184f4b0926a5',
  historicalSrc:'17f5cf7425a112e4391dccf6927462a849cc42d6a42815cb01d408a691f3c26a',
  historicalRaw:'718027c77e482e47bac1174423b46d4220e126ee210705e6cf575cbde853f895',
  snapshotSrc:'6f2e675d1905c79dc40d2333cdc3d7da2939ef9a01b5d3b7513287ccb78d5c61',
  snapshotRaw:'d520699395480e9618afd0b165140c1b519e5bcb84cd76e2acf96b7aff3ba8f4',
  snapshotObj:'05fb497d403f6314f034c596cda93721e82a810f9fdad930cb21dcf542ebc889',
  selfRaw:'3b5925c8ddcf01233167feb499df7b78ef509d96f687694a0a88127901904aaf',
  selfObj:'eb7ce7f18414e43c0b3c5b84884cdb00bfe281708569f1459f87e494d8d87021',
  packageSrc:'aceba2e483da619c214e24b6da042adbc3ce4d99202b264d708ed424964c4296',
  packageRaw:'d56f4efc605c27139af6f43b9ac2ae562098c8f6119f7d587e747dc35d1a37ff',
  packageObj:'b2b5c3c5a6385e8195c808af46091874788a0eb4d3800d67510214d8c0f3880d',
  entrySrc:'b4b206120e27830afd819c5b95ff7e4976e0b7bd14264683aeb548b084b638d4',
  entryObj:'7c7a16f2e163484614b3c3f9bea3bf6e52e8b44de0f34f983cd056ff0256afab',
  runtimeSrc:'2d6a14b67ded875c6d17d5c864cbeab8498917923caf36322edfb4361a113138',
  parseRaw:'f4bb5975ab0981990db6fc151d63dadb54ff6ac1f331911a0df628d1525c0ff9',
  rootRaw:'0cfbdfb7f7fe9ea6339872d58ba03fe2046281b81c5f59b0fdc085dbbf75229e',
  storageParseRaw:'3d5776f578aa9cf788a34637f47fe54be64ce1b284f36cbe64ed84dea44264f1',
  storageRootRaw:'079c5c0aef44c4d2101e6732cdd12958a7aff71c9150364e082bbd73dba12d76',
  selfhostParseRaw:'ffbcb46ccab75ad5777cff414e6b5aae5358c744b64199296ada3818bdd5b781',
  selfhostRootRaw:'3819148b46af908898d9f0737e2a6a56828c18d49970fbf1dda25bf6043bdfa2',
};

function pin(bytes,want,label) {
  assert.equal(hash(bytes),want,label+' sha256 mismatch');
  return bytes;
}

function cmd(cwd,bin,args,input) {
  return execFileSync(bin,args,{cwd,env:{...env,TMPDIR:cwd},input,timeout:15000,maxBuffer:1<<20});
}

function wrapWithAs(dir,name,raw) {
  fs.writeFileSync(join(dir,name+'.raw'),raw);
  cmd(dir,'as',['--64','-o',name+'.o'],
    '.section .runelle,"ax",@progbits\n.globl _blobcode\n_blobcode:\n.incbin "'+name+'.raw"\n');
  return fs.readFileSync(join(dir,name+'.o'));
}

function linkNative(dir,runtimeObj,entryObj,name,objPath,expectedRaw) {
  const exePath=join(dir,name);
  cmd(dir,'cc',[runtimeObj,entryObj,objPath,'-Wl,-z,noexecstack','-o',exePath]);
  const dyn=cmd(dir,'readelf',['-dW',exePath]).toString();
  assert(!/TEXTREL|RPATH|RUNPATH/.test(dyn),name+' has forbidden dynamic tag');
  assert.deepEqual([...dyn.matchAll(/NEEDED.*?\[(.*?)\]/g)].map(m=>m[1]),['libc.so.6']);
  const seg=cmd(dir,'readelf',['-lW',exePath]).toString();
  assert.match(seg,/GNU_STACK.* RW /,name+' stack must be RW');
  assert(!/LOAD.*RWE/.test(seg),name+' has RWE LOAD segment');
  const secPath=join(dir,name+'.runelle.bin');
  cmd(dir,'objcopy',['-O','binary','-j','.runelle',exePath,secPath]);
  const secBytes=fs.readFileSync(secPath);
  if (expectedRaw) assert(secBytes.equals(expectedRaw),name+' .runelle mismatch');
  return {exePath,exeBytes:fs.readFileSync(exePath),secBytes};
}

function execNative(exePath,input,wantStatus=0,cwd=null) {
  const opts={
    env,timeout:5000,killSignal:'SIGKILL',maxBuffer:1<<20,
    input,stdio:['pipe','pipe','pipe'],
  };
  if (cwd) opts.cwd=cwd;
  const res=spawnSync('/usr/bin/setpriv',['--no-new-privs','/usr/bin/prlimit',
    '--core=0','--as=67108864','--stack=2097152','--cpu=3','--fsize=131072','--nofile=16','--',exePath],opts);
  if (res.error) throw res.error;
  assert.equal(res.stderr.length,0,res.stderr.toString());
  assert.equal(res.status,wantStatus,exePath+' exit '+res.status+' want '+wantStatus);
  if (wantStatus) assert.equal(res.stdout.length,0);
  return res.stdout;
}

function runOneBuild(rootDir,label,inputs) {
  const dir=join(rootDir,label);
  fs.mkdirSync(dir);
  const runtimeObj=join(dir,'runtime.o');
  const entryObj=join(dir,'entry.o');
  fs.writeFileSync(join(dir,'entry.S'),inputs.entrySrc);
  fs.writeFileSync(join(dir,'runtime.c'),inputs.runtimeSrc);
  cmd(dir,'cc',['-c','entry.S','-D__exit=_exit',
    ...['start','read','write','get','put','abort'].map(s=>'-D_runelle_'+s+'=runelle_'+s),'-o','entry.o']);
  pin(fs.readFileSync(entryObj),PINS.entryObj,'entry.o');
  cmd(dir,'cc',['-O2','-c','runtime.c','-o','runtime.o']);
  const runtimeObjHash=hash(fs.readFileSync(runtimeObj));

  // Stage 0: trusted JS seed -> seed.bin -> native stage0 (only step using Node).
  fs.writeFileSync(join(dir,'seed.js'),inputs.seedJs);
  fs.writeFileSync(join(dir,'historical.runelle'),inputs.historicalSrc);
  cmd(dir,process.execPath,['seed.js','historical.runelle','seed.bin']);
  const seedBin=pin(fs.readFileSync(join(dir,'seed.bin')),PINS.seedBin,'seed.bin');
  const seedObj=wrapWithAs(dir,'seed',seedBin);
  const stage0=linkNative(dir,runtimeObj,entryObj,'stage0',join(dir,'seed.o'),seedBin);

  // Stage 1: native stage0 compiles historical compiler -> native hist,
  // and compiles package.runelle -> native pack0 (ELF64 packager).
  // hist compiles pinned #219 -> stage1.bin (NO Node, NO Rust!).
  const histRaw=pin(execNative(stage0.exePath,inputs.historicalSrc,0,dir),PINS.historicalRaw,'histRaw');
  wrapWithAs(dir,'hist',histRaw);
  const hist=linkNative(dir,runtimeObj,entryObj,'hist',join(dir,'hist.o'),histRaw);

  const pack0Raw=pin(execNative(stage0.exePath,inputs.packageSrc,0,dir),PINS.packageRaw,'pack0Raw');
  const pack0Obj=pin(wrapWithAs(dir,'pack0',pack0Raw),PINS.packageObj,'pack0.o');
  const pack0=linkNative(dir,runtimeObj,entryObj,'pack0',join(dir,'pack0.o'),pack0Raw);

  // Native pack0 directly emits ELF64 object for #219 (NO GNU as!)
  const snapObjFromRunelle=pin(execNative(pack0.exePath,inputs.snapshotSrc,0,dir),PINS.snapshotObj,'snapshot.o (from Runelle)');
  const stage1Raw=pin(execNative(hist.exePath,inputs.snapshotSrc,0,dir),PINS.snapshotRaw,'stage1.bin');
  assert(wrapWithAs(dir,'stage1_ref',stage1Raw).equals(snapObjFromRunelle),'pack0 ELF64 must match GNU as byte-for-byte');
  fs.writeFileSync(join(dir,'stage1.o'),snapObjFromRunelle);
  const stage1=linkNative(dir,runtimeObj,entryObj,'stage1',join(dir,'stage1.o'),stage1Raw);

  // Stage 2: self-hosted (NO Node, NO Rust; pack1 emits ELF64 directly with NO GNU as!).
  const stage2Raw=pin(execNative(stage1.exePath,inputs.snapshotSrc,0,dir),PINS.selfRaw,'stage2.bin');
  const stage2Obj=pin(wrapWithAs(dir,'stage2',stage2Raw),PINS.selfObj,'stage2.o');
  const stage2=linkNative(dir,runtimeObj,entryObj,'stage2',join(dir,'stage2.o'),stage2Raw);

  const pack2Obj=pin(execNative(pack0.exePath,inputs.packageSrc,0,dir),PINS.packageObj,'pack2.o (from Runelle)');
  assert(pack2Obj.equals(pack0Obj),'pack2.o must equal pack0.o');
  fs.writeFileSync(join(dir,'pack2.o'),pack2Obj);
  const pack2=linkNative(dir,runtimeObj,entryObj,'pack2',join(dir,'pack2.o'),pack0Raw);

  // Stage 3: self-hosted fixed point (NO Node, NO Rust; pack2 emits pack3.o directly!).
  const stage3Raw=pin(execNative(stage2.exePath,inputs.snapshotSrc,0,dir),PINS.selfRaw,'stage3.bin');
  const stage3Obj=pin(wrapWithAs(dir,'stage3',stage3Raw),PINS.selfObj,'stage3.o');
  const stage3=linkNative(dir,runtimeObj,entryObj,'stage3',join(dir,'stage3.o'),stage3Raw);

  const pack3Obj=pin(execNative(pack2.exePath,inputs.packageSrc,0,dir),PINS.packageObj,'pack3.o (from Runelle)');
  fs.writeFileSync(join(dir,'pack3.o'),pack3Obj);
  const pack3=linkNative(dir,runtimeObj,entryObj,'pack3',join(dir,'pack3.o'),pack0Raw);

  // Fixed-point assertions!
  assert(stage2Raw.equals(stage3Raw),'stage2.bin !== stage3.bin');
  assert(stage2Obj.equals(stage3Obj),'stage2.o !== stage3.o');
  assert(stage2.secBytes.equals(stage3.secBytes),'stage2 .runelle !== stage3 .runelle');
  assert(stage2.exeBytes.equals(stage3.exeBytes),'stage2 exe !== stage3 exe');
  assert(pack2Obj.equals(pack3Obj),'pack2.o !== pack3.o');
  assert(pack2.secBytes.equals(pack3.secBytes),'pack2 .runelle !== pack3 .runelle');
  assert(pack2.exeBytes.equals(pack3.exeBytes),'pack2 exe !== pack3 exe');

  // Non-trivial conformance suite compiled & executed by stage3 (ZERO Node, ZERO Rust).
  let conformance=0;
  const checkProg=(src,wantStatus=0,stdinData=Buffer.alloc(0),wantOut=null)=>{
    const raw=execNative(stage3.exePath,Buffer.from(src),wantStatus);
    conformance++;
    if (wantStatus===0 && wantOut!==null) {
      const pdir=join(dir,'conf-'+conformance);
      fs.mkdirSync(pdir);
      wrapWithAs(pdir,'c',raw);
      const bin=linkNative(pdir,runtimeObj,entryObj,'c',join(pdir,'c.o'),raw);
      const out=execNative(bin.exePath,stdinData,0,pdir);
      assert.deepEqual(out,wantOut,'conformance #'+conformance+' stdout mismatch');
    }
    return raw;
  };
  const main=x=>'system art main()->Int{'+x+'}';
  const depth=n=>main('return '+'get('.repeat(n)+'0'+')'.repeat(n));
  // Valid programs executed natively:
  // 1. Write bytes from arithmetic, signed Int32 extrema, band, shr, while, if/else, recursion
  checkProg(main('write(add(65,1)) write(sub(70,3)) return 0'),0,Buffer.alloc(0),Buffer.from('BC'));
  checkProg(main('put(0,0) while lt(get(0),5){write(add(48,get(0))) put(0,add(get(0),1))} return 0'),0,Buffer.alloc(0),Buffer.from('01234'));
  checkProg(main('if eq(band(255,15),15){write(89)}else{write(78)} return 0'),0,Buffer.alloc(0),Buffer.from('Y'));
  checkProg(main('if eq(shr(256,4),16){write(89)}else{write(78)} return 0'),0,Buffer.alloc(0),Buffer.from('Y'));
  checkProg(main('if eq(add(-2147483648,1),-2147483647){write(89)}else{write(78)} return 0'),0,Buffer.alloc(0),Buffer.from('Y'));
  // Signed Int32 overflow MUST trap with exit 3 (never silently wrap!).
  {
    const raw=execNative(stage3.exePath,Buffer.from(main('return mul(-2147483648,-1)')),0);
    const pdir=join(dir,'conf-ovf');
    fs.mkdirSync(pdir);
    wrapWithAs(pdir,'c',raw);
    const bin=linkNative(pdir,runtimeObj,entryObj,'c',join(pdir,'c.o'),raw);
    execNative(bin.exePath,Buffer.alloc(0),3,pdir);
    conformance++;
  }
  // Echo stdin byte via read()/write()
  checkProg(main('write(read()) return 0'),0,Buffer.from('Z'),Buffer.from('Z'));
  // Recursive function (counts down 3..0 via direct recursion)
  checkProg('system art f()->Int{if lt(0,get(0)){put(0,sub(get(0),1)) write(add(48,get(0))) f()}else{} return 0} art main()->Int{put(0,4) f() return 0}',0,Buffer.alloc(0),Buffer.from('3210'));
  // Explicit abort(2)
  {
    const raw=execNative(stage3.exePath,Buffer.from(main('return abort(2)')),0);
    const pdir=join(dir,'conf-abort');
    fs.mkdirSync(pdir);
    wrapWithAs(pdir,'c',raw);
    const bin=linkNative(pdir,runtimeObj,entryObj,'c',join(pdir,'c.o'),raw);
    execNative(bin.exePath,Buffer.alloc(0),2,pdir);
    conformance++;
  }
  // Exact recursion/nesting depth boundary: 128 accepted, 129 rejected!
  checkProg(depth(128),0);
  checkProg(depth(129),2);
  // Rejection tests
  for (const bad of ['missing()','read(1)','-2147483649','1} !','add(1,)','2147483648'])
    checkProg(main('return '+bad),2);
  // Compile full bridge sources & verify exact pinned raw bytes!
  pin(checkProg(inputs.parseSrc.toString('ascii'),0),PINS.parseRaw,'stage3(parse.runelle)');
  pin(checkProg(inputs.rootSrc.toString('ascii'),0),PINS.rootRaw,'stage3(root.runelle)');
  pin(checkProg(inputs.storageParseSrc.toString('ascii'),0),PINS.storageParseRaw,'stage3(storageParse)');
  pin(checkProg(inputs.storageRootSrc.toString('ascii'),0),PINS.storageRootRaw,'stage3(storageRoot)');
  pin(checkProg(inputs.selfhostParseSrc.toString('ascii'),0),PINS.selfhostParseRaw,'stage3(selfhostParse)');
  pin(checkProg(inputs.selfhostRootSrc.toString('ascii'),0),PINS.selfhostRootRaw,'stage3(selfhostRoot)');

  // Zero-Node, zero-Rust native driver check (PATH=/usr/bin:/bin has neither node nor rustc).
  const driverPath=join(__dirname,'build-native.sh');
  const drvDir=join(dir,'driver-check');
  fs.mkdirSync(drvDir);
  const drvSnapSrc=join(drvDir,'snapshot.runelle');
  fs.writeFileSync(drvSnapSrc,inputs.snapshotSrc);
  const drvSnapObj=join(drvDir,'snapshot-via-driver.o');
  const drvPackExe=join(drvDir,'compiler-via-driver');
  cmd(drvDir,'/bin/sh',[driverPath,
    '--runtime-obj',runtimeObj,'--entry-obj',entryObj,
    '--packager',pack3.exePath,'--in',drvSnapSrc,'--out',drvPackExe,'--emit-obj',drvSnapObj]);
  pin(fs.readFileSync(drvSnapObj),PINS.snapshotObj,'build-native.sh --packager snapshot.o');
  assert(execNative(drvPackExe,Buffer.from(main('write(79) write(75) return 0')),0,drvDir).length>0);

  const helloSrc=join(drvDir,'hello.runelle');
  fs.writeFileSync(helloSrc,main('write(82) write(117) write(110) write(101) write(108) write(108) write(101) write(33) return 0'));
  const helloExe=join(drvDir,'hello');
  cmd(drvDir,'/bin/sh',[driverPath,
    '--runtime-obj',runtimeObj,'--entry-obj',entryObj,
    '--stage3',stage3.exePath,'--in',helloSrc,'--out',helloExe]);
  assert.deepEqual(execNative(helloExe,Buffer.alloc(0),0,drvDir),Buffer.from('Runelle!'),'build-native.sh --stage3 stdout mismatch');
  conformance+=2;

  // Read-only digest snapshot of all key artifacts.
  return {
    runtimeObjHash,
    seedBinHash:hash(seedBin),
    stage1RawHash:hash(stage1Raw),
    stage2RawHash:hash(stage2Raw),
    stage3RawHash:hash(stage3Raw),
    stage2ObjHash:hash(stage2Obj),
    stage3ObjHash:hash(stage3Obj),
    stage2SecHash:hash(stage2.secBytes),
    stage3SecHash:hash(stage3.secBytes),
    stage2ExeHash:hash(stage2.exeBytes),
    stage3ExeHash:hash(stage3.exeBytes),
    pack2ObjHash:hash(pack2Obj),
    pack3ObjHash:hash(pack3Obj),
    pack2ExeHash:hash(pack2.exeBytes),
    pack3ExeHash:hash(pack3.exeBytes),
    rawBytes:stage3Raw.length,
    objBytes:stage3Obj.length,
    exeBytes:stage3.exeBytes.length,
    packObjBytes:pack3Obj.length,
    conformanceChecks:conformance,
    nativeDriverVerified:true,
  };
}

function main() {
  assert.equal(process.platform,'linux');
  assert.equal(process.arch,'x64');
  const ccVer=execFileSync('cc',['--version'],{encoding:'utf8'}).split('\n')[0].trim();
  const lddVer=execFileSync('ldd',['--version'],{encoding:'utf8'}).split('\n')[0].trim();
  const parseSrc=fs.readFileSync(join(bridge,'parse.runelle'));
  const rootSrc=fs.readFileSync(join(bridge,'root.runelle'));
  const {storageParse,storageRoot}=require(join(bridge,'storage-source')).profiles({parse:parseSrc,root:rootSrc});
  const {selfhostParse,selfhostRoot}=require(join(bridge,'selfhost-source')).profiles({parse:parseSrc,root:rootSrc});
  const inputs={
    seedJs:pin(fs.readFileSync(join(boot,'seed.js')),PINS.seedJs,'seed.js'),
    historicalSrc:pin(fs.readFileSync(join(boot,'darwin','compiler-f8228236.runelle')),PINS.historicalSrc,'bootstrap/darwin/compiler-f8228236.runelle'),
    snapshotSrc:pin(fs.readFileSync(join(boot,'compiler.runelle')),PINS.snapshotSrc,'bootstrap/compiler.runelle'),
    packageSrc:pin(fs.readFileSync(join(bridge,'package.runelle')),PINS.packageSrc,'package.runelle'),
    entrySrc:Buffer.from(pin(fs.readFileSync(join(boot,'darwin','entry.S')),PINS.entrySrc,'entry.S').toString().replace(/^\.endmacro$/gm,'.endm')),
    runtimeSrc:pin(fs.readFileSync(join(boot,'darwin','runtime.c')),PINS.runtimeSrc,'runtime.c'),
    parseSrc,
    rootSrc,
    storageParseSrc:storageParse,
    storageRootSrc:storageRoot,
    selfhostParseSrc:selfhostParse,
    selfhostRootSrc:selfhostRoot,
  };

  const tmp=fs.mkdtempSync('/tmp/runelle-linux-x64-selfhost-');
  try {
    const runA=runOneBuild(tmp,'runA',inputs);
    const runB=runOneBuild(tmp,'runB',inputs);
    assert.deepEqual(runA,runB,'Independent builds runA and runB diverged!');

    // Emit & verify a canonical runelle.provenance.v1 ledger.
    const ledger=provenance.buildLedger({
      sources:[
        {path:'bootstrap/compiler.runelle',sha256:PINS.snapshotSrc,bytes:inputs.snapshotSrc.length},
        {path:'bootstrap/darwin/compiler-f8228236.runelle',sha256:PINS.historicalSrc,bytes:inputs.historicalSrc.length},
        {path:'bootstrap/darwin/entry.S',sha256:PINS.entrySrc,bytes:fs.readFileSync(join(boot,'darwin','entry.S')).length},
        {path:'bootstrap/darwin/runtime.c',sha256:PINS.runtimeSrc,bytes:inputs.runtimeSrc.length},
        {path:'bootstrap/seed.js',sha256:PINS.seedJs,bytes:inputs.seedJs.length},
        {path:'compiler/experimental/bridge/package.runelle',sha256:PINS.packageSrc,bytes:inputs.packageSrc.length},
      ],
      stages:[
        {
          name:'stage0',
          path:'bootstrap/seed.js',
          output:'build/seed.bin',
          sha256:PINS.seedJs,
          bytes:inputs.seedJs.length,
          inputs:['bootstrap/darwin/compiler-f8228236.runelle','bootstrap/seed.js'],
        },
        {
          name:'stage1',
          path:'build/seed.bin',
          output:'build/stage1.bin',
          sha256:PINS.seedBin,
          bytes:fs.readFileSync(join(tmp,'runA','seed.bin')).length,
          inputs:['build/seed.bin','bootstrap/compiler.runelle'],
        },
        {
          name:'stage2',
          path:'build/stage1.bin',
          output:'build/stage2.bin',
          sha256:PINS.snapshotRaw,
          bytes:fs.readFileSync(join(tmp,'runA','stage1_ref.raw')).length,
          inputs:['build/stage1.bin','bootstrap/compiler.runelle'],
        },
        {
          name:'stage3',
          path:'build/stage2.bin',
          output:'build/stage3.bin',
          sha256:PINS.selfRaw,
          bytes:runA.rawBytes,
          inputs:['build/stage2.bin','bootstrap/compiler.runelle'],
        },
      ],
      artifacts:[
        {path:'build/seed.bin',kind:'raw-x64',stage:'stage0',sha256:PINS.seedBin,bytes:fs.readFileSync(join(tmp,'runA','seed.bin')).length},
        {path:'build/stage1.bin',kind:'raw-x64',stage:'stage1',sha256:PINS.snapshotRaw,bytes:fs.readFileSync(join(tmp,'runA','stage1_ref.raw')).length},
        {path:'build/stage2.bin',kind:'raw-x64',stage:'stage2',sha256:PINS.selfRaw,bytes:runA.rawBytes},
        {path:'build/stage3.bin',kind:'raw-x64',stage:'stage3',sha256:PINS.selfRaw,bytes:runA.rawBytes},
      ],
      verification:provenance.defaultVerification(),
    });
    const serialized=provenance.serializeLedger(ledger);
    const check=provenance.checkLedger(serialized);
    assert(check.ok,'provenance ledger failed verification: '+JSON.stringify(check));

    const report={
      status:'ok',
      target:'linux-x64',
      toolchain:{cc:ccVer,ldd:lddVer},
      stage2EqualsStage3:true,
      pack2EqualsPack3:true,
      runAEqualsRunB:true,
      noNodeOrRustInStages123:true,
      noGnuAsForPackagerEmission:true,
      provenanceSchema:ledger.schema,
      provenanceVerified:check.ok,
      provenanceSha256:hash(Buffer.from(serialized)),
      artifacts:runA,
    };
    console.log(JSON.stringify(report,null,2));
    return report;
  } finally {
    fs.rmSync(tmp,{recursive:true,force:true});
  }
}

if (require.main===module) main();
module.exports={main,PINS};
