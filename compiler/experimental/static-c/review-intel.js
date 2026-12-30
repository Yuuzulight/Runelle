'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {trusted,hash}=require('./corpus');
assert.equal(process.platform+'-'+process.arch,'darwin-x64');
const bin='/Applications/Xcode_16.4.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/';
const sdk='/Applications/Xcode_16.4.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk';
const source=trusted('pair.c','3303d889bc39514ac8c84f42daaf6018634b01bbbb0c29d5a579d38c0652899b');
const caller=trusted('review-intel.s','5c13f8abbc9361d395b60dcf1c57429fac65170bbad74e46002f3b6db0102a92');
const cwd=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'parts-mac-'));
const read=f=>fs.readFileSync(path.join(cwd,f));
function tool(file,args,input) {
  return execFileSync(file,args,{cwd,input,timeout:15000,env:{
    PATH:'/usr/bin:/bin',LC_ALL:'C',TMPDIR:cwd,DEVELOPER_DIR:'/Applications/Xcode_16.4.app/Contents/Developer'
  }}).toString();
}
function compile(f,text,c=false) {
  tool(bin+'clang',['-target','x86_64-apple-macos15','-isysroot',sdk,'-c','-o',f,
    ...(c?['-std=c11','-ffreestanding','-Wall','-Werror','-O2','-x','c']:['-x','assembler']),'-'],text);
}
function link(leaf) {
  tool(bin+'ld',['-arch','x86_64','-platform_version','macos','15.0','15.5','-syslibroot',sdk,
    '-no_uuid','-fixup_chains','-adhoc_codesign','-o','leaf','caller.o',leaf,'-lSystem']);
  tool('/usr/bin/codesign',['--verify','--strict','leaf']);
  return read('leaf');
}
const abi=require('./review-intel-abi');
const {source:program}=require('./pair-data');
const {input,check}=require('./runtime-record');
const {requests,report}=require('./runtime-driver');
const receiver=require('./child-frame');
const {spawn}=require('node:child_process');
function build() {
  const ref=trusted('review-intel-ref.s','8e8fda6e9afbca00b725bb90ac8b4232399855bc01dbfa95400c56dde4251b35');
  assert.equal(hash(fs.readFileSync(bin+'clang')),'4c458256bcdf913774de1bb4a37768244d3b41f32ad55afb2dfec3432f46f4fe');
  assert.equal(hash(fs.readFileSync(bin+'ld')),'648a8aac7f6f829a42305d24dddd7a3cfa48ee0bd9d4e7ec1ded5c51edea372b');
  compile('caller.o',caller);
  compile('leaf.o',source,true);
  compile('control.o',ref);
  const obj=read('caller.o'),c=read('leaf.o'),control=read('control.o');
  assert.equal(hash(obj),'c7112e5341254929259f04a0c99726d10990f6d9cbb476ba804a83e524bff73a');
  assert.equal(hash(c),'83fd923582d4a3f6e45f0c6c4d2ddd4b37307c3b8e63430e7af4a32c7d849420');
  const entry=abi.object(obj,true),body=abi.object(c,false).code;
  assert.deepEqual(abi.object(control,false).code,body);
  for(const pos of [entry.rel,entry.rel+4,entry.rel+7,entry.offset+70]) {
    const bad=Buffer.from(obj); bad[pos]^=1;
    assert.throws(()=>abi.object(bad,true));
  }
  const reference=link('control.o'),image=link('leaf.o');
  console.error('Signed C and reference',hash(image),hash(reference));
  abi.linked(image,entry.code,body);
  assert(reference.equals(image),'Independent link');
  for(const pos of [4,896+34,896+70,896+94,1024,4096,8192+16,8528]) {
    const bad=Buffer.from(image); bad[pos]^=1;
    assert.throws(()=>abi.linked(bad,entry.code,body));
  }
}
// Private closures issued only after the entire build passes. No transferable
// token, path or program parameter. The image is remeasured for each launch.
function grant(x,y) {
  const frame=input(x,y).toString('hex'),identity=hash(program(x,y));
  let stage=0;
  function advance(n) {
    const old=stage;
    stage=-1;
    assert.equal(old,n,'Lifetime');
  }
  return Object.freeze({
    consume(digest) {
      advance(0);
      assert.equal(digest,abi.image,'Image');
      assert.equal(hash(program(x,y)),identity);
      stage=1;
      return Buffer.from(frame,'hex');
    },
    finish(bytes) {
      advance(1);
      return check(x,y,bytes);
    }
  });
}
async function main() {
  const args=process.argv.slice(2);
  assert.equal(args.shift(),'--run');
  const controls=args.length===1 && args[0]==='--controls';
  const rows=controls?[[83,2],[83,2],[83,2]]:requests(args);
  const m=JSON.parse(trusted('runtime-manifest.json','90fe4b2dbc68555df02f1965551044baadb3e631c5ae29d40593890933b1b2b9'));
  require('./pair').authorize(JSON.stringify(JSON.parse(trusted('pair-manifest.json',m.baseline)).contract));
  assert.equal(m.source,hash(source));
  build();
  const failed=grant(83,2);
  assert.throws(()=>failed.consume(''),/Image/);
  assert.throws(()=>failed.consume(abi.image),/Lifetime/);
  const sessions=rows.map(([x,y])=>grant(x,y));
  const controller=new AbortController();
  const cancel=()=>controller.abort();
  const exe=path.join(cwd,'leaf');
  process.once('SIGINT',cancel);
  process.once('SIGTERM',cancel);

  function launch(session,mode='normal') {
    const signal=controller.signal;
    signal.throwIfAborted();
    const frame=session.consume(hash(fs.readFileSync(exe)));
    const sink=receiver();
    return new Promise((resolve,reject)=>{
      const child=spawn(exe,[],{cwd,shell:false,windowsHide:true,stdio:['pipe','pipe','pipe'],
        env:{}});
      let stopped=false;
      function stop(reason) {
        if(stopped) return;
        stopped=true;
        sink.refuse(reason);
        child.stdin.destroy();
        if(child.exitCode===null && child.signalCode===null && child.pid) child.kill('SIGKILL');
      }
      const abort=()=>stop('Cancelled');
      signal.addEventListener('abort',abort,{once:true});
      const timer=setTimeout(()=>stop('Timeout'),mode==='timeout'?150:5000);
      child.on('error',()=>stop('Child error'));
      for(const stream of [child.stdin,child.stdout,child.stderr])
        stream.on('error',()=>stop('Pipe error'));
      child.stdout.on('data',chunk=>{
        if(mode!=='normal' || !sink.output(chunk)) stop('Output');
      });
      child.stderr.on('data',()=>stop('Stderr'));
      child.stdout.once('end',sink.stdoutEnd);
      child.stderr.once('end',sink.stderrEnd);
      // close follows exit and pipe closure. Never accept an eight-byte prefix.
      child.once('close',(status,signalCode)=>{
        stopped=true;
        clearTimeout(timer);
        signal.removeEventListener('abort',abort);
        try {
          if(mode==='short') {
            assert.equal(status,1);
            assert.equal(signalCode,null);
          }
          resolve(session.finish(sink.close(status,signalCode)));
        }
        catch(error) { reject(error); }
      });
      // Negative controls withhold all or part of the granted request.
      if(mode==='cancel') child.once('spawn',cancel);
      else if(mode!=='timeout') {
        child.stdin.end(mode==='short'?frame.subarray(0,5):frame,()=>child.stdin.destroy());
      }
    });
  }

  try {
    if(controls) {
      for(const [i,mode] of ['short','timeout','cancel'].entries()) {
        const reason=['Child status','Timeout','Cancelled'][i];
        await assert.rejects(launch(sessions[i],mode),e=>e.message===reason);
        assert.throws(()=>sessions[i].consume(hash(fs.readFileSync(exe))),/Lifetime/);
        console.log('Closed without result',reason);
      }
    } else {
      const results=[];
      for(const session of sessions) results.push(await launch(session));
      report(results);
    }
  } finally {
    process.removeListener('SIGINT',cancel);
    process.removeListener('SIGTERM',cancel);
  }
}
main().finally(()=>fs.rmSync(cwd,{recursive:true,force:true})).catch(error=>{console.error(error);process.exitCode=1;});
