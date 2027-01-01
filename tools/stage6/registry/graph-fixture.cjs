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
  async function invoke(error,locked=false,range='*') {
    const before=state();
    const n=requests.length;
    let output;
    try {
      output=await exec(binary,[locked?'graph-locked':'graph-update','app',range,store,trust,
        origin,'--test-loopback'],{timeout:10000,env:{PATH:'/nonexistent',LC_ALL:'C',SSL_CERT_FILE:ca}});
    } catch(e) {
      if (!error) throw e;
      assert.equal(e.code,1,e.message);
      assert.match(e.stderr,error);
      assert.equal(e.stdout,'');
      assert.deepEqual(state(),before);
    }
    assert.equal(Boolean(output),!error,String(error));
    if (locked) assert.equal(requests.length,n);
    count++;
    return output?.stdout.trim();
  }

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
  fs.unlinkSync(file);
  fs.writeFileSync(file,body,{mode:0o600});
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
