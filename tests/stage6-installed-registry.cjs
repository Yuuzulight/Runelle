'use strict';
// Explicit acceptance rehearsal against a locally built, trusted Linux x64 kit.
// Node is only the loopback publisher and harness. The installed CLI has no PATH.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const exec = require('node:util').promisify(require('node:child_process').execFile);
const {startIndex} = require('../tools/stage6/registry/local-index.cjs');

async function exercise(kit, home) {
  const env = {LC_ALL:'C', PATH:'/usr/bin:/bin'};
  const run = (cmd, args, vars=env) => exec(cmd,args,{cwd:home,env:vars,timeout:180000});
  await exec(process.execPath,[require.resolve('../tools/ci/package-stage6-release'),'--verify',kit]);
  const tools = path.join(kit,'tools/stage6');
  const install = path.join(home,'clean install');
  await run('sh',[path.join(tools,'install-native.sh'),install]);
  const ca=path.join(home,'server.pem'), secret=path.join(home,'server.key');
  await run('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
    '-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1','-keyout',secret,'-out',ca]);
  const other=path.join(home,'other.pem');
  await run('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
    '-subj','/CN=unrelated','-keyout',other+'.key','-out',other]);
  const tls={cert:fs.readFileSync(ca),key:fs.readFileSync(secret)};
  const service=await startIndex([
    {name:'app',version:'1.0.0',deps:{math:'^1.0.0',tools:'*'}},
    {name:'tools',version:'1.0.0',deps:{math:'~1.1.0'}},
    {name:'math',version:'1.1.0'},{name:'math',version:'1.2.0'},
  ],{tls,serial:'18446744073709551615',expires:'18446744073709551615'});
  let hits=0;
  const stall=https.createServer(tls,()=>{hits++;});
  try {
    await new Promise((resolve,reject)=>{
      stall.once('error',reject);
      stall.listen(0,'127.0.0.1',resolve);
    });
    const slow='https://127.0.0.1:'+stall.address().port;
    let expected;
    for (const transport of ['curl','runtime']) {
      const runtime=transport==='runtime';
      const out=path.join(home,transport+' build');
      const vars={...env,OUT:out,RUNELLE_RC6:path.join(kit,'bin/rc6')};
      if (runtime) vars.RUNELLE_RUNTIME_SRC=path.join(kit,'runtime/runtime-stage6-vheap.c');
      await run('sh',[path.join(tools,'registry/build.sh')],vars);
      const bin=path.join(install,'bin');
      const companion=path.join(bin,'runelle2-registry');
      fs.copyFileSync(path.join(out,'runelle2-registry'),companion,fs.constants.COPYFILE_EXCL);
      const {stdout:libs}=await run('readelf',['-d',companion]);
      assert.equal(libs.includes('libcurl'),!runtime);
      if (runtime) assert.match(libs,/libssl\.so\.3/);
      const store=fs.mkdtempSync(path.join(home,transport+' store '));
      const trust=runtime ? {SSL_CERT_FILE:ca} : {RUNELLE_TEST_CA:ca};
      const invoke=async (mode,origin=service.origin,options=trust,root=store)=>{
        const args=['registry',mode,'app','*',root,service.keyDir,origin,'--test-loopback'];
        const result=await exec(path.join(bin,'runelle2'),args,
          {cwd:home,timeout:8000,env:{LC_ALL:'C',PATH:'/nonexistent',...options}});
        return result.stdout.trim();
      };
      const rejected=err=>err.code===1 && err.stdout==='' && /download rejected/.test(err.stderr);
      const before=service.requests.length;
      await assert.rejects(invoke('graph-update',service.origin,
        {SSL_CERT_FILE:other,RUNELLE_TEST_CA:other}),rejected);
      assert.equal(service.requests.length,before);
      const first=await invoke('graph-update');
      assert.equal(service.requests.length,before+6);
      assert.match(fs.readFileSync(path.join(first,'math/src/runelle.pkg'),'utf8'),/version = 1\.1\.0/);
      const lockPath=path.join(store,'.graph-app/registry.lock');
      const lock=fs.readFileSync(lockPath);
      if (expected) assert.deepEqual(lock,expected);
      expected=lock;
      assert.equal(await invoke('graph-locked',service.origin,{RUNELLE_REGISTRY_TIMEOUT_MS:'0'}),first);
      assert.equal(service.requests.length,before+6);
      // Tamper with one transitive dependency, keeping the record length and
      // metadata grammar intact. Authentication must fail before tree access.
      const forged=Buffer.from(lock);
      const signed='runelle-index/v1 math 18446744073709551615 18446744073709551615';
      const at=forged.indexOf(signed);
      assert.ok(at>0);
      forged[at+signed.length-1]=52; // still a fresh canonical uint64
      fs.writeFileSync(lockPath,forged);
      await assert.rejects(invoke('graph-locked'),err=>
        err.code===1 && err.stdout==='' && /publisher signature/.test(err.stderr));
      assert.deepEqual(fs.readFileSync(lockPath),forged);
      fs.writeFileSync(lockPath,lock);
      const archive=path.join(first,'math/archive');
      const cached=fs.readFileSync(archive);
      const damaged=Buffer.from(cached);
      damaged[damaged.length-1]^=1;
      fs.writeFileSync(archive,damaged);
      for (const opts of [{},{RUNELLE_REPAIR_GRAPH:'1'}]) {
        await assert.rejects(invoke('graph-locked',service.origin,opts),err=>
          err.code===1 && err.stdout==='' && /archive integrity/.test(err.stderr));
        assert.deepEqual(fs.readFileSync(lockPath),lock);
        assert.deepEqual(fs.readFileSync(archive),damaged);
      }
      fs.writeFileSync(archive,cached);
      assert.equal(service.requests.length,before+6);
      const file=path.join(first,'math/src/runelle.pkg');
      const original=fs.readFileSync(file);
      fs.writeFileSync(file,'damaged');
      await assert.rejects(invoke('graph-locked'),err=>err.code===1 && /installed file differs/.test(err.stderr));
      assert.equal(await invoke('graph-locked',service.origin,{RUNELLE_REPAIR_GRAPH:'1'}),first);
      assert.deepEqual(fs.readFileSync(file),original);
      assert.deepEqual(fs.readFileSync(path.join(store,'.graph-app/registry.lock')),lock);
      assert.equal(service.requests.length,before+6);
      const fresh=fs.mkdtempSync(path.join(home,'timeout '));
      const previous=hits;
      await assert.rejects(invoke('graph-update',slow,{...trust,RUNELLE_REGISTRY_TIMEOUT_MS:'500'},fresh),rejected);
      assert.equal(hits,previous+1);
      assert.equal(fs.existsSync(path.join(fresh,'.graph-app/registry.lock')),false);
      fs.unlinkSync(companion);
      console.log('PASS',transport,'installed CLI, trust refusal, diamond, signed metadata, offline lock and repair, stalled HTTPS');
    }
    await exec('sha256sum',['--quiet','-c','SHA256SUMS'],{cwd:install,env});
  } finally {
    stall.close();
    stall.closeAllConnections();
    await service.close();
  }
}

(async()=>{
  assert.equal(process.argv.length,3,'expected trusted kit directory');
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'rn installed registry '));
  try { await exercise(path.resolve(process.argv[2]),home); }
  finally { fs.rmSync(home,{recursive:true,force:true}); }
})().catch(err=>{console.error(err);process.exitCode=1;});
