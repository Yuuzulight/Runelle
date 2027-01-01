'use strict';
// Use independently signed, mutable local routes to exercise rollback and bad data.
// No signing key crosses the native process boundary.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const exec = require('node:util').promisify(require('node:child_process').execFile);
const {createBundle,sha256Hex} = require('../../registry/registry-server');

module.exports = async function graphChecks(binary,home,store,origin,ca,routes,requests) {
  const base=path.join(store,'.graph-app');
  const lock=path.join(base,'registry.lock');
  const trust=fs.mkdtempSync(path.join(home,'trust-'));
  const publishers=new Map();
  const expires=Math.floor(Date.now()/1000)+3600;
  const prefix=name=>'/v1/packages/'+name+'/';
  const pem=name=>path.join(trust,name+'.pem');
  const index=name=>prefix(name)+'signed-index';
  const url=(name,v)=>prefix(name)+v+'/archive';
  let count=0;
  function set(name,serial,versions,expiry=expires) {
    if (!publishers.has(name)) {
      const {privateKey,publicKey}=crypto.generateKeyPairSync('ed25519');
      fs.writeFileSync(pem(name),publicKey.export({type:'spki',format:'pem'}),{mode:0o600});
      publishers.set(name,privateKey);
    }
    const sign=bytes=>crypto.sign(null,bytes,publishers.get(name)).toString('hex');
    let snapshot='runelle-index/v1 '+name+' '+serial+' '+expiry+'\n';
    for (const [version,deps] of Object.entries(versions)) {
      const dir=fs.mkdtempSync(path.join(home,'input-'));
      fs.writeFileSync(path.join(dir,'runelle.pkg'),'name='+name+'\nversion='+version+'\n'+deps);
      const bytes=createBundle(dir).archiveBytes;
      routes.set(url(name,version),bytes);
      snapshot+=[version,bytes.length,sha256Hex(bytes),sign(bytes)].join(' ')+'\n';
    }
    routes.set(index(name),Buffer.from(sign(Buffer.from(snapshot))+'\n'+snapshot));
  }
  const state=()=>fs.existsSync(lock)?fs.readFileSync(lock):null;
  async function invoke(error,locked=false,range='*',repair) {
    const before=state();
    const n=requests.length;
    let output;
    try {
      output=await exec(binary,[locked?'graph-locked':'graph-update','app',range,store,trust,
        origin,'--test-loopback'],{timeout:10000,env:{PATH:'/nonexistent',LC_ALL:'C',SSL_CERT_FILE:ca,RUNELLE_REPAIR_GRAPH:repair}});
    } catch(e) {
      if (!error) throw e;
      assert.equal(e.code,1,e.message);
      assert.match(e.stderr,error);
      assert.equal(e.stdout,'');
      assert.deepEqual(state(),before);
    }
    assert.equal(Boolean(output),!error,String(error));
    if (locked || repair) assert.equal(requests.length,n);
    if (repair) assert.deepEqual(state(),before);
    count++;
    return output?.stdout.trim();
  }

  const repair=error=>invoke(error,true,'*','1');
  const quarantines=()=>fs.readdirSync(base).filter(s=>s.startsWith('.quarantine-'));
  const diamond='registry_dep left *\nregistry_dep right *\n';
  set('app',1,{'1.0.0':diamond});
  set('left',1,{'1.0.0':'registry_dep leaf ^1.0.0\n','2.0.0':'registry_dep leaf ^2.0.0\n'});
  set('right',1,{'1.0.0':'registry_dep leaf ~1.1.0\n'});
  set('leaf',2,{'1.0.0':'','1.1.0':'','2.0.0':''});
  await invoke(/missing graph lock|private owned/,true);
  const first=await invoke();
  assert.deepEqual(fs.readdirSync(first).sort(),['app','leaf','left','right']);
  assert.match(fs.readFileSync(path.join(first,'leaf/src/runelle.pkg'),'utf8'),/version=1\.1\.0/);
  assert.match(fs.readFileSync(path.join(first,'left/src/runelle.pkg'),'utf8'),/version=1\.0\.0/);
  const pristine=state();
  assert.equal(await invoke(),first);
  assert.deepEqual(state(),pristine);
  assert.equal(await invoke(null,true),first);
  await invoke(/constraint changed/,true,'1.0.0');
  const key=fs.readFileSync(pem('leaf'));
  fs.writeFileSync(pem('leaf'),fs.readFileSync(pem('app')));
  await invoke(/publisher changed/,true);
  fs.writeFileSync(pem('leaf'),key);
  const leafIndex=routes.get(index('leaf'));
  const bad=Buffer.from(leafIndex);
  bad[0]=bad[0]===48?49:48;
  routes.set(index('leaf'),bad);
  await invoke(/publisher signature/);
  routes.set(index('leaf'),leafIndex);
  const leaf=routes.get(url('leaf','1.1.0'));
  routes.set(url('leaf','1.1.0'),Buffer.from(leaf).fill(0));
  await invoke(/archive integrity/);
  routes.set(url('leaf','1.1.0'),leaf);
  fs.writeFileSync(lock,pristine.subarray(0,pristine.length-1));
  await invoke(/framing/,true);
  fs.writeFileSync(lock,pristine);
  const file=path.join(first,'leaf/src/runelle.pkg');
  const body=fs.readFileSync(file);
  fs.unlinkSync(file);
  fs.symlinkSync(pem('app'),file);
  await invoke(/unexpected package/,true);
  // A broken source tree grants no permission to replace a lock or get new bytes.
  const originalGeneration=fs.statSync(first).ino;
  const appKey=fs.readFileSync(pem('app'));
  const appFile=path.join(first,'app/src/runelle.pkg');
  const appBody=fs.readFileSync(appFile);
  fs.writeFileSync(appFile,'broken');
  await invoke(/requires graph-locked/,false,'*','1');
  await invoke(/value 1/,true,'*','true');
  await invoke(/constraint changed/,true,'1.0.0','1');
  fs.renameSync(lock, lock+'.saved');
  await repair(/missing graph lock/);
  fs.renameSync(lock+'.saved',lock);
  fs.writeFileSync(lock,pristine.subarray(0,pristine.length-1));
  await repair(/framing/);
  fs.writeFileSync(lock,pristine);
  // A genuine but expired snapshot cannot authorize even offline repairs.
  const expiredBody=Buffer.from(leafIndex.subarray(129).toString().replace(
    'leaf 2 '+expires+'\n','leaf 2 1000000000\n'));
  const expiredIndex=crypto.sign(null,expiredBody,publishers.get('leaf')).toString('hex')+'\n'+expiredBody;
  const expiredState=Buffer.from(pristine.toString().replace(leafIndex.toString(),expiredIndex));
  const expiredPath=path.join(base,sha256Hex(expiredState));
  fs.renameSync(first,expiredPath);
  fs.writeFileSync(lock,expiredState);
  await repair(/expired dependency/);
  fs.renameSync(expiredPath,first);
  fs.writeFileSync(lock,pristine);
  fs.writeFileSync(pem('leaf'),appKey);
  await repair(/publisher changed/);
  fs.writeFileSync(pem('leaf'),key);
  const archive=path.join(first,'right/archive');
  const original=fs.readFileSync(archive);
  fs.writeFileSync(archive,Buffer.alloc(original.length));
  await repair(/archive integrity/);
  fs.unlinkSync(archive);
  await repair(/file open/);
  fs.symlinkSync(pem('app'),archive);
  await repair(/file open/);
  fs.unlinkSync(archive);
  fs.writeFileSync(archive,original,{mode:0o600});
  assert.deepEqual(quarantines(),[]);
  assert.equal(fs.statSync(first).ino,originalGeneration);
  assert.equal(fs.readFileSync(appFile,'utf8'),'broken');
  assert.equal(await repair(),first);
  assert.deepEqual(fs.readFileSync(appFile),appBody);
  assert.deepEqual(fs.readFileSync(file),body);
  assert.deepEqual(fs.readFileSync(pem('app')),appKey);
  assert.equal(quarantines().length,1);
  const displaced=path.join(base,quarantines()[0]);
  assert.equal(fs.statSync(displaced).ino,originalGeneration);
  assert.equal(fs.readlinkSync(path.join(displaced,'leaf/src/runelle.pkg')),pem('app'));
  assert.equal(fs.readFileSync(path.join(displaced,'app/src/runelle.pkg'),'utf8'),'broken');
  assert.equal(await invoke(null,true),first);
  const repairedGeneration=fs.statSync(first).ino;
  assert.equal(await repair(),first);
  assert.equal(fs.statSync(first).ino,repairedGeneration);
  assert.equal(quarantines().length,1);
  set('leaf',1,{'1.1.0':''});
  await invoke(/snapshot rollback/);
  set('leaf',2,{'1.1.0':''});
  await invoke(/snapshot rollback/);
  set('leaf',3,{'1.1.0':'# rebound\n'});
  await invoke(/replacement/);
  set('leaf',3,{'1.1.0':''},1);
  await invoke(/expired/);
  set('leaf',3,{'1.0.0':''});
  await invoke(/no compatible/);
  set('app',2,{'1.0.1':'registry_dep app *\n'});
  await invoke(/no compatible/);
  set('app',2,{'1.0.1':'registry_dep absent *\n'});
  await invoke(/file open/);
  assert(!requests.includes(index('absent')));
  set('app',2,{'1.0.1':'registry_dep ../escape *\n'});
  await invoke(/invalid dependency/);
  assert.deepEqual(state(),pristine);
  assert.equal(await invoke(null,true),first);
  set('app',2,{'1.0.1':''});
  const second=await invoke();
  assert.notEqual(second,first);
  assert.match(state().toString(),/\nfloor leaf /);
  assert.equal(await invoke(null,true),second);
  // Recovery with inactive floors preserves the exact lock and prior generations.
  const previousFloor=state();
  fs.unlinkSync(path.join(second,'app/src/runelle.pkg'));
  await invoke(/missing package entry/,true);
  await repair();
  assert.deepEqual(state(),previousFloor);
  assert.equal(await invoke(null,true),second);
  assert.deepEqual(fs.readFileSync(file),body);
  set('app',3,{'1.0.2':'registry_dep LEAF *\n'});
  await invoke(/publisher name alias/);
  assert(!requests.includes(index('LEAF')));
  set('app',3,{'1.0.2':'registry_dep con *\n'});
  await invoke(/invalid dependency name/);
  assert(!requests.includes(index('con')));
  set('app',3,{'1.0.2':'registry_dep leaf *\n'});
  await invoke(/no compatible/);
  set('leaf',4,{'1.2.0':''});
  const third=await invoke();
  assert.deepEqual(fs.readdirSync(third).sort(),['app','leaf']);
  assert.equal(await invoke(null,true),third);
  set("leaf","18446744073709551615",{"1.2.0":""});
  const last=await invoke();
  set("leaf","9223372036854775807",{"1.2.0":""});
  await invoke(/snapshot rollback/);
  assert.equal(await invoke(null,true),last);
  console.log('Passed '+count+' dependency graph checks');
};
