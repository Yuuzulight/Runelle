'use strict';
// Run only in the host driver's fresh temporary directory with an installed SDK.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {execFile}=require('node:child_process');
const exec=require('node:util').promisify(execFile);
const {startIndex}=require('../tools/stage6/registry/local-index.cjs');
const prefix=path.resolve(process.argv[2]);
const cli=path.join(prefix,'bin/runelle2.exe');
const companion=path.join(prefix,'bin/runelle2-registry.exe');
const keys=path.resolve('trust'),store=path.resolve('store'),base=path.join(store,'.graph-app');
const lock=path.join(base,'registry.lock');
const ca=path.resolve('ca.pem');
const env={...process.env,SSL_CERT_FILE:ca,SSL_CERT_DIR:path.resolve('empty')};
const ps=(script,vars)=>exec('powershell.exe',['-NoProfile','-NonInteractive','-Command',
  "$ErrorActionPreference='Stop'; "+script],{env:{...env,...vars},timeout:30000});

// Use only the current SID. Exercise actual NTFS ACLs, including denial of
// generation creation while existing files remain readable.
async function protect(dir,rights='FullControl',extra=false) {
  await ps(`
    $id=[Security.Principal.WindowsIdentity]::GetCurrent().User
    $acl=[Security.AccessControl.DirectorySecurity]::new()
    # Changing the test DACL back after denying creation requires WRITE_DAC
    # only. Never request WRITE_OWNER on the restricted store directory.
    if ($env:INITIAL -eq 'yes') { $acl.SetOwner($id) }
    $acl.SetAccessRuleProtection($true,$false)
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
      $id,$env:RIGHTS,'ContainerInherit,ObjectInherit','None','Allow'))
    if ($env:EXTRA -eq 'yes') {
      $system=[Security.Principal.SecurityIdentifier]::new('S-1-5-18')
      $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($system,'Read','Allow'))
    }
    [IO.Directory]::SetAccessControl($env:DEST,$acl)
  `,{DEST:dir,RIGHTS:rights,INITIAL:dir===base?'no':'yes',EXTRA:extra?'yes':'no'});
}

async function main() {
  assert.equal(process.platform,'win32');
  assert.match(fs.readFileSync(path.join(prefix,'SHA256SUMS'),'utf8'),/  bin\/runelle2-registry.exe$/m);
  for (const dir of [keys,store]) { fs.mkdirSync(dir); await protect(dir); }
  let fault,kill;
  const tls={cert:fs.readFileSync(ca),key:fs.readFileSync('server.key')};
  const service=await startIndex([
    {name:'app',version:'1.0.0',deps:{tools:'1.0.0',math:'^1.0.0'},files:{
      'lib.runelle':'module app\nimport tools\nimport math\nexport fn answer() -> i64 { return twice() + base() }\n'}},
    {name:'tools',version:'1.0.0',deps:{math:'~1.1.0'},files:{
      'lib.runelle':'module tools\nimport math\nexport fn twice() -> i64 { return base() * 2i64 }\n'}},
    {name:'math',version:'1.1.0',files:{'lib.runelle':'module math\nexport fn base() -> i64 { return 14i64 }\n'}},
    {name:'math',version:'1.2.0'}
  ],{tls,serial:3,testFault:url=>{
    if(kill && url.endsWith('/math/signed-index')) { kill(); kill=null; }
    return fault && url==='/v1/packages/math/'+fault.endpoint && fault.kind;
  }});
  const args=(mode,dir=store)=>[mode,'app','1.0.0',dir,keys,service.origin,'--test-loopback'];
  const invoke=async(mode,overrides={},dir=store)=>(await exec(cli,['registry',...args(mode,dir)],
    {env:{...env,...overrides},timeout:16000})).stdout.trim();
  const locked=(options,dir)=>invoke('graph-locked',options,dir);
  const update=()=>invoke('graph-update');
  const refuse=(call,reason)=>assert.rejects(call,e=>e.code===1 && !e.stdout && reason.test(e.stderr));
  const repair={RUNELLE_REPAIR_GRAPH:'1'};
  let active;
  try {
    for(const [name,file] of service.keys) fs.writeFileSync(path.join(keys,name+'.pem'),fs.readFileSync(file));
    await ps(`
      $id=[Security.Principal.WindowsIdentity]::GetCurrent().User
      foreach ($file in [IO.Directory]::GetFiles($env:DEST)) {
        # Persist clears the dirty flags. Construct a new descriptor per key.
        $acl=[Security.AccessControl.FileSecurity]::new()
        $acl.SetOwner($id)
        $acl.SetAccessRuleProtection($true,$false)
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($id,'FullControl','Allow'))
        [IO.File]::SetAccessControl($file,$acl)
        $actual=[IO.File]::GetAccessControl($file)
        if (!$actual.GetOwner([Security.Principal.SecurityIdentifier]).Equals($id)) { throw 'key owner' }
      }
    `,{DEST:keys});
    await refuse(invoke('graph-update',{SSL_CERT_FILE:path.resolve('missing')}),/download rejected/);
    assert.equal(service.requests.length,0);
    const first=await update().catch(err=>{
      console.error('Requests before refusal',service.requests);
      throw err;
    });
    assert.equal(await locked(),first);
    const saved=fs.readFileSync(lock);
    assert.match(saved.toString(),/active math [a-f0-9]{64} 1\.1\.0 /);
    const unchanged=async()=>{
      assert.deepEqual(fs.readFileSync(lock),saved);
      assert.equal(await locked(),first);
    };
    for(const [endpoint,kind,reason] of [['signed-index','expired',/expired dependency/],
      ['signed-index','rollback',/snapshot rollback/],['signed-index','tamper',/publisher signature/],
      ['1.1.0/archive','tamper',/archive integrity/]]) {
      fault={endpoint,kind};
      await refuse(update(),reason);
      fault=null;
      await unchanged();
    }
    console.log('PASS installed NTFS CLI, TLS, transitive graph, stale metadata and archive refusals');
    const source=path.join(first,'math/src/lib.runelle'),archive=path.join(first,'math/archive');
    const cached=fs.readFileSync(archive),original=fs.readFileSync(source);
    const bad=Buffer.from(cached); bad[0]^=1;
    fs.writeFileSync(archive,bad);
    await refuse(locked(repair),/archive integrity/);
    fs.writeFileSync(archive,cached);
    await protect(keys,'FullControl',true);
    await refuse(locked(),/private owner ACL/);
    await protect(keys);
    const alias=path.resolve('store-link');
    fs.symlinkSync(store,alias,'junction');
    await refuse(locked({},alias),/unsafe store entry/);
    fs.unlinkSync(alias);
    const linked=path.resolve('duplicate');
    fs.linkSync(source,linked);
    await refuse(locked(repair),/unsafe store entry/);
    fs.unlinkSync(linked);
    const tree=path.dirname(source),moved=path.resolve('saved-source');
    fs.renameSync(tree,moved);
    fs.symlinkSync(moved,tree,'junction');
    await refuse(locked(repair),/unsafe store entry/);
    fs.unlinkSync(tree);
    fs.renameSync(moved,tree);
    await unchanged();
    console.log('PASS ambiguous ACL, hard link, root and nested reparse refusals');
    const pending=exec(companion,args('graph-update'),{env,timeout:15000});
    let contender;
    kill=()=>{
      contender=require('node:child_process').spawnSync(companion,args('graph-locked'),{env,timeout:6000});
      pending.child.kill();
    };
    await assert.rejects(pending);
    assert.equal(kill,null);
    assert.equal(contender.status,1);
    assert.match(contender.stderr.toString(),/store open failed/);
    await unchanged();
    await protect(base,'ReadAndExecute, ChangePermissions');
    try { await refuse(update(),/cannot create store directory|cannot create graph/); }
    finally { await protect(base); }
    console.log('PASS exclusive guard, cancellation, denied store write');
    await unchanged();
    // An open reader withholding FILE_SHARE_DELETE must block commit.
    const result=await ps(`
      $handle=[IO.File]::Open($env:LOCKFILE,'Open','Read','Read')
      try {
        & $env:CLIENT graph-update app 1.0.0 $env:STORE $env:KEYS $env:ORIGIN --test-loopback
        if ($LASTEXITCODE -ne 1) { throw 'expected blocked publication' }
      } finally { $handle.Dispose() }
    `,{LOCKFILE:lock,CLIENT:companion,STORE:store,KEYS:keys,ORIGIN:service.origin});
    assert.match(result.stderr,/selector exchange failed/);
    await unchanged();
    console.log('PASS interrupted fetch, denied write, blocked selector rename and prior graph replay');
    const next=await update();
    assert.notEqual(next,first);
    assert.deepEqual(fs.readFileSync(source),original);
    assert.equal(await locked(),next);
    const previous=fs.readFileSync(lock,'utf8').split('\n').slice(1);
    const damaged=path.join(next,'math/src/lib.runelle');
    fs.writeFileSync(damaged,'changed');
    await refuse(locked(),/installed file differs/);
    const count=service.requests.length;
    active=await locked(repair);
    assert.equal(service.requests.length,count);
    assert.notEqual(active,next);
    assert.equal(fs.readFileSync(damaged,'utf8'),'changed');
    assert.deepEqual(fs.readFileSync(lock,'utf8').split('\n').slice(1),previous);
  } finally { await service.close(); }
  assert.equal(await locked(),active);
  const app=path.resolve('consumer.exe');
  fs.writeFileSync('consumer.runelle','program\nimport app\nextern fn r6_print_i64(x:i64) -> i64\n'+
    'fn main() -> i64 { r6_print_i64(answer()) return 0i64 }\n');
  const lib=name=>path.join(active,name,'src/lib.runelle');
  await exec(cli,['build-graph','--module','math='+lib('math'),'--module','tools='+lib('tools')+':math',
    '--module','app='+lib('app')+':tools,math','--module','consumer=consumer.runelle:app',
    '--entry','consumer','--cache-dir',path.resolve('build'),'-o',app],{timeout:60000});
  assert.equal((await exec(app,[])).stdout.trim(),'42');
  console.log('PASS authenticated recovery, immutable generations and offline Windows consumer 42');
}
main().catch(err=>{console.error(err);process.exitCode=1;});
