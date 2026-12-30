'use strict';
// Private entry only. Never accepts a command, path, environment, handle,
// stream or executable payload from a caller.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {hash}=require('./corpus');
const {report}=require('./runtime-driver');
const receiver=require('./child-frame');
assert.equal(process.arch,'x64');
assert(['linux','win32'].includes(process.platform));
const win=process.platform==='win32';
const build=win?require('./child-windows'):require('./child-linux');

async function main() {
  const args=process.argv.slice(2);
  const controls=args.length===1 && args[0]==='--controls';
  const controller=new AbortController();
  const cancel=()=>controller.abort();
  const cwd=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'divparts-child-'));
  const exe=path.join(cwd,win?'leaf.exe':'leaf');
  process.once('SIGINT',cancel);
  process.once('SIGTERM',cancel);

  function launch(session,mode='normal') {
    const signal=controller.signal;
    signal.throwIfAborted();
    const frame=session.consume(hash(fs.readFileSync(exe)));
    const sink=receiver();
    return new Promise((resolve,reject)=>{
      const child=spawn(exe,[],{cwd,shell:false,windowsHide:true,stdio:['pipe','pipe','pipe'],
        env:win?{SystemRoot:process.env.SystemRoot}:{}});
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
      const sessions=build(cwd,['--case','83','2'],3);
      for(const [i,mode] of ['short','timeout','cancel'].entries()) {
        const reason=['Child status','Timeout','Cancelled'][i];
        await assert.rejects(launch(sessions[i],mode),e=>e.message===reason);
        assert.throws(()=>sessions[i].consume(hash(fs.readFileSync(exe))),/Lifetime/);
        console.log('Closed without result',reason);
      }
    } else {
      const sessions=build(cwd,args,1),results=[];
      for(const session of sessions) results.push(await launch(session));
      report(results);
    }
  } finally {
    process.removeListener('SIGINT',cancel);
    process.removeListener('SIGTERM',cancel);
    fs.rmSync(cwd,{recursive:true,force:true,maxRetries:3});
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
