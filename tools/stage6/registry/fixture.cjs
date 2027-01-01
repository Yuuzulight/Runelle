'use strict';
// Exercise the real Stage-6 command. Keys exist only for this loopback fixture.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const exec = require('node:util').promisify(require('node:child_process').execFile);
const {createBundle,sha256Hex} = require('../../registry/registry-server');
const binary = path.resolve(process.argv[2]);
const home = fs.mkdtempSync(path.join(os.tmpdir(),'rn-registry-'));
const store = path.join(home,'store');
const key = path.join(home,'key.pem');
const lock = path.join(store,'math_lib','registry.lock');
const publisher = crypto.generateKeyPairSync('ed25519');
const stranger = crypto.generateKeyPairSync('ed25519');
const pem = k => k.publicKey.export({type:'spki',format:'pem'});
const sign = (data,k=publisher) => crypto.sign(null,data,k.privateKey).toString('hex');
const artifacts = new Map();
const requests = [];
let rawResponse, snapshot, redirect=false, yanked=false, origin;
function respond(req,res) {
  requests.push(req.url);
  if (rawResponse) return req.socket.end(rawResponse);
  if (redirect) return res.writeHead(302,{Location:'/redirected'}).end();
  if (req.url==='/v1/packages/math_lib/signed-index') return res.end(snapshot);
  const data = artifacts.get(req.url);
  if (!data) return res.writeHead(404).end();
  res.setHeader('X-Runelle-Yanked',String(yanked));
  res.end(data);
}
const runtime = process.argv[3]==='--runtime-tls';
let server, fixtureCA;
const archive = v => '/v1/packages/math_lib/'+v+'/archive';
function bundle(version, value=42) {
  const dir = fs.mkdtempSync(path.join(home,'bundle-'));
  fs.mkdirSync(path.join(dir,'src'));
  fs.writeFileSync(path.join(dir,'runelle.pkg'),'name=math_lib\nversion='+version+'\n');
  fs.writeFileSync(path.join(dir,'src/lib.runelle'),'program return '+value+'\n');
  return createBundle(dir).archiveBytes;
}
function row(version, data=bundle(version), k=publisher) {
  artifacts.set(archive(version),data);
  return [version,data.length,sha256Hex(data),sign(data,k)].join(' ');
}
function index(serial, rows, {name='math_lib',expires=Math.floor(Date.now()/1000)+3600,k=publisher}={}) {
  const payload = Buffer.from(['runelle-index/v1 '+name+' '+serial+' '+expires,...rows,''].join('\n'));
  return Buffer.concat([Buffer.from(sign(payload,k)+'\n'),payload]);
}
let checks=0;
async function cli(error, {mode='update',range='^1.0.0',pub=key,base=origin,flag=true,name='math_lib',root=store,ca}={}) {
  const args = [mode,name,range,root,pub,base];
  if (flag) args.push('--test-loopback');
  const before = fs.existsSync(lock) ? fs.readFileSync(lock) : null;
  const count = requests.length;
  let result;
  try { result=await exec(binary,args,{timeout:10000,env:{LC_ALL:'C',PATH:'/nonexistent',RUNELLE_TEST_CA:ca,SSL_CERT_FILE:runtime && flag ? (base===origin ? fixtureCA : ca) : undefined}}); }
  catch (e) {
    if (!error) throw e;
    assert.equal(e.code,1,e.message);
    assert.match(e.stderr,error);
    assert.equal(e.stdout,'');
    assert.deepEqual(fs.existsSync(lock) ? fs.readFileSync(lock) : null,before,'failed update changed lock');
  }
  if (mode==='locked') assert.equal(requests.length,count,'locked used the network');
  assert.equal(Boolean(result),!error,String(error));
  checks++;
  return result?.stdout.trim();
}

async function main() {
  fs.mkdirSync(store,{mode:0o700});
  fs.writeFileSync(key,pem(publisher),{mode:0o600});
  const ca = path.join(home,'server.pem');
  const secret = path.join(home,'server.key');
  await exec('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
    '-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1','-keyout',secret,'-out',ca]);
  fixtureCA=ca;
  server = runtime ? require('node:https').createServer({cert:fs.readFileSync(ca),key:fs.readFileSync(secret)},respond)
                   : http.createServer(respond);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  origin = (runtime?'https':'http')+'://127.0.0.1:'+server.address().port;
  const a=row('1.0.0'), b=row('1.9.0'), pre=row('1.10.0-rc.1'), major=row('2.0.0');
  snapshot=index(2,[a,b,pre,major]);
  await cli(/origin/,{flag:false,base:'http://127.0.0.1:1'});
  await cli(/origin/,{base:'http://localhost:1234'});
  await cli(/decimal/,{base:origin+'@example.invalid'});
  await cli(/invalid request/,{name:'../escape'});
  await cli(/invalid version/,{range:'^1.02.0'});
  assert.equal(requests.length,0);
  redirect=true;
  await cli(/download rejected/);
  redirect=false;
  assert.deepEqual(requests,['/v1/packages/math_lib/signed-index']);
  if (runtime) {
    // A valid signature must never excuse ambiguous HTTP framing.
    const length='Content-Length: '+snapshot.length;
    for (const fields of [
      [length,length], [length,'Transfer-Encoding: chunked'], ['Content-Length: 10000000'],
      ['Content-Length: '+(snapshot.length+1)], ['Content-Length: '+(snapshot.length-1)],
      [length,'Content-Encoding: gzip'], [length,'X-Long: '+'a'.repeat(9000)]
    ]) {
      rawResponse=Buffer.concat([Buffer.from(['HTTP/1.1 200 OK',...fields,'',''].join('\r\n')),snapshot]);
      await cli(/download rejected/);
    }
    rawResponse=null;
  }
  const location=await cli();
  assert.deepEqual(requests.slice(-2),['/v1/packages/math_lib/signed-index',archive('1.9.0')]);
  const entry=path.join(location,'src/lib.runelle');
  assert.equal(fs.readFileSync(entry,'utf8'),'program return 42\n');
  assert.equal(await cli(null,{mode:'locked'}),location);
  await cli(/constraint changed/,{mode:'locked',range:'*'});
  const pristine=fs.readFileSync(lock);
  fs.writeFileSync(lock,'corrupt\n');
  await cli(/publisher or registry/);
  fs.writeFileSync(lock,pristine);
  fs.writeFileSync(key,pem(stranger));
  await cli(/publisher or registry/);
  fs.writeFileSync(key,pem(publisher));
  const link=path.join(home,'link');
  fs.symlinkSync(key,link);
  await cli(/file open/,{pub:link});
  fs.chmodSync(key,0o666);
  await cli(/unsafe/);
  fs.chmodSync(key,0o600);
  fs.writeFileSync(entry,'tampered');
  await cli(/installed file/,{mode:'locked'});
  fs.unlinkSync(entry);
  fs.symlinkSync(key,entry);
  await cli(/unexpected package/,{mode:'locked'});
  fs.unlinkSync(entry);
  fs.writeFileSync(entry,'program return 42\n',{mode:0o600});
  const c=row('1.10.0');
  // Sign every malformed value so these exercise native policy after OpenSSL.
  // An invalid row, even one unrelated to the selected range, blocks download.
  const sized=size=>major.replace(/^([^ ]+) [^ ]+ /,'$1 '+size+' ');
  const indexOnly=async (data,reason)=>{
    const start=requests.length;
    snapshot=data;
    await cli(reason);
    assert.deepEqual(requests.slice(start),['/v1/packages/math_lib/signed-index']);
  };
  for (const v of ['0','01','-1','+1','1x','18446744073709551616','100000000000000000000']) {
    await indexOnly(index(v,[c]),/bad positive decimal/);
    await indexOnly(index(3,[c],{expires:v}),/bad positive decimal/);
    await indexOnly(index(3,[c,sized(v)]),/bad positive decimal/);
  }
  await indexOnly(index(3,[c,sized(16777217)]),/archive too large/);
  await indexOnly(index(3,[c,sized('18446744073709551615')]),/archive too large/);
  await indexOnly(index(3,[sized(16777216)]),/no matching version/);
  await indexOnly(index('01',[c],{k:stranger}),/publisher signature/);
  const max='18446744073709551615';
  snapshot=index(max,[c],{expires:max});
  const upper=fs.mkdtempSync(path.join(home,'upper-'));
  const accepted=await cli(null,{root:upper});
  assert.equal(await cli(null,{root:upper,mode:'locked'}),accepted);
  snapshot=index('18446744073709551614',[c],{expires:max});
  await cli(/snapshot rollback/,{root:upper});
  assert.equal(await cli(null,{root:upper,mode:'locked'}),accepted);
  for (const [bad,reason] of [
    [index(1,[c]),/snapshot rollback/],
    [index(2,[c]),/equivocation/],
    [index(3,[a]),/version rollback/],
    [index(3,[c],{expires:1}),/expired/],
    [index(3,[c],{name:'different'}),/identity/],
    [index(3,[c],{k:stranger}),/signature/],
    [index(3,[c,c]),/ambiguous/],
    [index(3,[c,a]),/unordered/],
    [index(3,[pre,major]),/no matching/],
    [Buffer.alloc(262145),/download rejected/],
  ]) {
    snapshot=bad;
    await cli(reason);
  }
  snapshot=index(3,[row('1.9.0',bundle('1.9.0',99))]);
  await cli(/replacement/);
  snapshot=index(3,[row('1.10.0',bundle('1.10.0'),stranger)]);
  await cli(/signature/);
  snapshot=index(3,[c]);
  artifacts.set(archive('1.10.0'),bundle('1.10.0',77));
  await cli(/archive integrity/);
  artifacts.set(archive('1.10.0'),Buffer.alloc(65536));
  await cli(/download rejected/);
  const original=bundle('1.10.0');
  for (const [mutate,reason] of [
    [x=>x.files[1].path='../escape',/unsafe|unsorted/],
    [x=>x.files[1].sha256='0'.repeat(64),/hash/],
    [x=>x.files[1].contentBase64='!!!!',/base64/],
    [x=>x.files[1].symlink='outside',/bundle/],
    [x=>x.name='other',/mismatch/],
  ]) {
    const data=JSON.parse(original);
    mutate(data);
    snapshot=index(3,[row('1.10.0',Buffer.from(JSON.stringify(data)))]);
    await cli(reason);
  }
  assert.deepEqual(fs.readFileSync(lock),pristine);
  snapshot=index(3,[row('1.10.0',original)]);
  yanked=true;
  await cli(/download rejected/);
  yanked=false;
  const dest=path.join(store,'math_lib',sha256Hex(original));
  fs.symlinkSync(home,dest);
  await cli(/private owned/);
  fs.unlinkSync(dest);
  assert.equal(await cli(),path.join(dest,'src'));
  assert.equal(await cli(null,{mode:'locked'}),path.join(dest,'src'));
  snapshot=index(4,[a,b]);
  await cli(/version rollback/);
  assert.equal(fs.existsSync(path.join(home,'escape')),false);
  // The production path must ignore test roots. No requests leave literal loopback.
  const tlsStore = path.join(home,'tls-store');
  fs.mkdirSync(tlsStore,{mode:0o700});
  const tls = require('node:https').createServer({cert:fs.readFileSync(ca),key:fs.readFileSync(secret)},respond);
  await new Promise(resolve=>tls.listen(0,'127.0.0.1',resolve));
  try {
    const base='https://127.0.0.1:'+tls.address().port;
    snapshot=index(3,[row('1.10.0',original)]);
    await cli(/download rejected/,{root:tlsStore,base,ca,flag:false});
    await cli(/requires (RUNELLE_TEST_CA|SSL_CERT_FILE)/,{root:tlsStore,base});
    assert.equal(await cli(null,{root:tlsStore,base,ca}),path.join(tlsStore,'math_lib',sha256Hex(original),'src'));
  } finally { tls.close(); }
  await require('./graph-fixture.cjs')(binary,home,store,origin,runtime?ca:undefined,artifacts,requests);
  console.log('Passed '+checks+' native registry checks');
}
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{
  server?.close();
  fs.rmSync(home,{recursive:true,force:true});
});
