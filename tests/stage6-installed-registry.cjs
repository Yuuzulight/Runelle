'use strict';
// Explicit acceptance rehearsal against a locally built, trusted native POSIX kit.
// Node is only the loopback publisher and harness. Registry calls have no PATH. Linking uses system cc.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const exec = require('node:util').promisify(require('node:child_process').execFile);
const {startIndex} = require('../tools/stage6/registry/local-index.cjs');

async function exercise(kit, home) {
  const apple=process.platform==='darwin';
  const target=apple?'arm64-macho':process.arch==='arm64'?'arm64-elf':'x64-elf';
  const portable=target!=='x64-elf'||process.env.RUNELLE_TEST_PY_INSTALL==='1';
  const env = {LC_ALL:'C', PATH:'/usr/bin:/bin'};
  if (apple) {
    for (const key of ['OPENSSL_ROOT_DIR','CURL_ROOT_DIR']) {
      assert.ok(path.isAbsolute(process.env[key]));
      env[key]=process.env[key];
    }
    env.PATH=path.join(env.OPENSSL_ROOT_DIR,'bin')+':'+env.PATH;
  }
  const python=process.env.RUNELLE_TEST_PYTHON || 'python3';
  const run = (cmd, args, vars=env) => exec(cmd,args,{cwd:home,env:vars,timeout:180000});
  await exec(process.execPath,[require.resolve('../tools/ci/package-stage6-release'),'--verify',kit]);
  const tools = path.join(kit,'tools/stage6');
  const installer=path.join(tools,'install-native.'+(portable?'py':'sh'));
  const installSDK=(prefix,transport)=>portable
    ? run(python,['-I',installer,prefix,'--registry',transport])
    : run('sh',[installer,prefix],{...env,RUNELLE_INSTALL_REGISTRY:transport});
  const invalid=path.join(home,'invalid');
  await assert.rejects(installSDK(invalid,'unknown'),
    err=>err.code===2 && /RUNELLE_INSTALL_REGISTRY|invalid choice/.test(err.stderr));
  assert.equal(fs.existsSync(invalid),false);
  const ca=path.join(home,'server.pem'), secret=path.join(home,'server.key');
  await run('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
    '-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1','-keyout',secret,'-out',ca]);
  const other=path.join(home,'other.pem');
  await run('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
    '-subj','/CN=unrelated','-keyout',other+'.key','-out',other]);
  const tls={cert:fs.readFileSync(ca),key:fs.readFileSync(secret)};
  const offline=[];
  let fault;
  const service=await startIndex([
    {name:'app',version:'1.0.0',deps:{math:'^1.0.0',tools:'1.0.0'},files:{
      'lib.runelle':'module app\nimport tools\nimport math\nexport fn answer() -> i64 { return twice() + base() }\n'}},
    {name:'app',version:'1.0.1'},
    {name:'tools',version:'1.0.0',deps:{math:'~1.1.0'},files:{
      'lib.runelle':'module tools\nimport math\nexport fn twice() -> i64 { return base() * 2i64 }\n'}},
    {name:'math',version:'1.1.0',files:{
      'lib.runelle':'module math\nexport fn base() -> i64 { return 14i64 }\n'}},
    {name:'math',version:'1.2.0'},
  ],{tls,serial:'18446744073709551615',expires:'18446744073709551615',
    testFault:url=>fault && url===fault.route && fault.kind});
  let hits=0;
  const stall=https.createServer(tls,()=>{hits++;});
  try {
    await new Promise((resolve,reject)=>{
      stall.once('error',reject);
      stall.listen(0,'127.0.0.1',resolve);
    });
    const slow='https://127.0.0.1:'+stall.address().port;
    const keys=fs.mkdtempSync(path.join(home,'trusted '));
    for (const [name,file] of service.keys) fs.copyFileSync(file,path.join(keys,name+'.pem'));
    let expected;
    for (const transport of ['curl','runtime']) {
      const runtime=transport==='runtime';
      const install=path.join(home,transport+' clean install');
      await installSDK(install,transport);
      assert.match(fs.readFileSync(path.join(install,'SHA256SUMS'),'utf8'),/  bin\/runelle2-registry$/m);
      const bin=path.join(install,'bin');
      assert.equal(fs.readFileSync(path.join(bin,'runelle2.target'),'utf8'),target);
      assert.match(fs.readFileSync(path.join(install,'SHA256SUMS'),'utf8'),/  bin\/runelle2\.target$/m);
      const companion=path.join(bin,'runelle2-registry');
      const {stdout:libs}=await run(apple?'otool':'readelf',[apple?'-L':'-d',companion]);
      assert.equal(libs.includes('libcurl'),!runtime);
      if (runtime) assert.match(libs,apple?/libssl\.3\.dylib/:/libssl\.so\.3/);
      const store=fs.mkdtempSync(path.join(home,transport+' store '));
      const trust=runtime ? {SSL_CERT_FILE:ca} : {RUNELLE_TEST_CA:ca};
      const invoke=async (mode,origin=service.origin,options=trust,root=store)=>{
        const args=['registry',mode,'app','1.0.0',root,keys,origin,'--test-loopback'];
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
      // Compare the entire store, including the current generation and lock.
      const snapshot=()=>fs.readdirSync(store,{recursive:true}).sort().map(name=>{
        const file=path.join(store,name);
        return [name,fs.lstatSync(file).isDirectory()?null:fs.readFileSync(file)];
      });
      const saved=snapshot();
      for (const [kind,endpoint,reason] of [
        ['expired','signed-index',/expired dependency/],
        ['rollback','signed-index',/dependency snapshot rollback/],
        ['tamper','signed-index',/publisher signature/],
        ['tamper','1.1.0/archive',/archive integrity/],
      ]) {
        fault={kind,route:'/v1/packages/math/'+endpoint};
        await assert.rejects(invoke('graph-update'),err=>
          err.code===1 && err.stdout==='' && reason.test(err.stderr));
        fault=null;
        assert.deepEqual(snapshot(),saved);
      }
      const fresh=fs.mkdtempSync(path.join(home,'timeout '));
      const previous=hits;
      await assert.rejects(invoke('graph-update',slow,{...trust,RUNELLE_REGISTRY_TIMEOUT_MS:'500'},fresh),rejected);
      assert.equal(hits,previous+1);
      assert.equal(fs.existsSync(path.join(fresh,'.graph-app/registry.lock')),false);
      offline.push(async()=>{
        const graph=await invoke('graph-locked',service.origin,{});
        assert.equal(graph,first);
        const src=path.join(home,'consumer.runelle');
        const exe=path.join(home,transport+' consumer');
        fs.writeFileSync(src,'program\nimport app\nextern fn r6_print_i64(x:i64) -> i64\n'+
          'fn main() -> i64 { r6_print_i64(answer()) return 0i64 }\n');
        const lib=name=>path.join(graph,name,'src/lib.runelle');
        await run(path.join(bin,'runelle2'),['build-graph',
          '--module','math='+lib('math'),'--module','tools='+lib('tools')+':math',
          '--module','app='+lib('app')+':tools,math','--module','consumer='+src+':app',
          '--entry','consumer','--cache-dir',path.join(home,transport+' cache'),'-o',exe]);
        assert.equal((await run(exe,[])).stdout.trim(),'42');
        assert.deepEqual(snapshot(),saved);
        // Registry TLS must not activate TLS in ordinary applications.
        if (target==='x64-elf') await run(python,['-I',path.join(__dirname,'stage6-installed-io.py'),install]);
        await run(python,['-I',path.join(__dirname,'stage6-installed-tls.py'),kit,install]);
        if (apple) await exec('shasum',['-a','256','-c','SHA256SUMS'],{cwd:install,env});
        else await exec('sha256sum',['--quiet','-c','SHA256SUMS'],{cwd:install,env});
        console.log('PASS',transport,'installed CLI, HTTPS graph, stale and tampered refusals, repair, timeout, offline consumer 42');
      });
    }
    await service.close();
    for (const replay of offline) await replay();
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
