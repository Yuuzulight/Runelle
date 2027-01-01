'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const {execFile, spawn} = require('node:child_process');
const {promisify} = require('node:util');
const {once} = require('node:events');
const {startIndex} = require('../tools/stage6/registry/local-index.cjs');
const {verifyBundle} = require('../tools/registry/registry-server');
const binary = process.env.RUNELLE_REGISTRY_BIN;
const app = {name: 'demo', version: '1.0.0', deps: {math: '^1.0.0'},
  files: {'src/main.runelle': 'program return 42\n'}};
const math = {name: 'math', version: '1.10.0', files: {'src/lib.runelle': 'program return 7\n'}};
const catalog = [app, math, {name:'math', version:'1.9.0'}, {name:'math', version:'2.0.0'}];
const prefix = '/v1/packages/';
function request(origin, target, method = 'GET', headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({hostname:'127.0.0.1', port:new URL(origin).port,
      path:target, method, headers, agent:false}, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({status:res.statusCode, headers:res.headers, body:Buffer.concat(chunks)}));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end();
  });
}

test('local signed index has exact byte coverage, strict ordering and no write or key routes', async t => {
  const payload = Buffer.from([0,255]);
  const versions = ['9007199254740993.0.0', '1.0.0', '1.0.0-rc.10', '1.0.0-rc.2', '9007199254740992.0.0'];
  const service = await startIndex([app, ...versions.map(version =>
    ({name:'math', version, files:{'src/data':payload}}))], {serial:'18446744073709551615'});
  t.after(() => service.close());
  payload.fill(1);
  const {origin, keys, keyDir} = service;
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  if (process.platform !== 'win32') assert.equal(fs.statSync(keyDir).mode & 0o777, 0o700);
  assert.deepEqual(fs.readdirSync(keyDir).sort(), ['demo.pem','math.pem']);
  for (const key of keys.values()) {
    if (process.platform !== 'win32') assert.equal(fs.statSync(key).mode & 0o777, 0o600);
    assert.match(fs.readFileSync(key,'utf8'), /^-----BEGIN PUBLIC KEY-----/);
  }
  const pub = fs.readFileSync(keys.get('math'));
  const route = prefix + 'math/signed-index';
  const index = await request(origin, route);
  assert.equal(index.status,200);
  const signature = Buffer.from(index.body.subarray(0,128).toString(),'hex');
  const signed = index.body.subarray(129);
  assert.ok(crypto.verify(null,signed,pub,signature));
  assert.ok(!crypto.verify(null,signed.subarray(0,-1),pub,signature));
  assert.ok(!crypto.verify(null,signed,fs.readFileSync(keys.get('demo')),signature));
  const [header, ...rows] = signed.toString().trimEnd().split('\n');
  assert.match(header,/^runelle-index\/v1 math 18446744073709551615 [1-9][0-9]*$/);
  assert.deepEqual(rows.map(row => row.split(' ')[0]),
    ['1.0.0-rc.2','1.0.0-rc.10','1.0.0','9007199254740992.0.0','9007199254740993.0.0']);
  for (const row of rows) {
    const [version,size,digest,sig] = row.split(' ');
    const {status,headers,body} = await request(origin,prefix+'math/'+version+'/archive');
    assert.equal(status,200);
    assert.equal(headers['x-runelle-yanked'],'false');
    assert.equal(String(body.length),size);
    assert.equal(crypto.createHash('sha256').update(body).digest('hex'),digest);
    assert.ok(crypto.verify(null,body,pub,Buffer.from(sig,'hex')));
    const {decodedFiles} = verifyBundle(body,'math',version);
    assert.deepEqual(decodedFiles[1].content,Buffer.from([0,255]));
  }
  for (const method of ['POST','PUT','DELETE','PATCH','HEAD']) {
    const res = await request(origin,route,method);
    assert.equal(res.status,405);
    assert.equal(res.headers.allow,'GET');
  }
  for (const target of ['/math.pem',route+'?key=1',prefix+'math/../demo/signed-index',
    prefix+'math/%2e%2e/signed-index',prefix+'demo/1.0.1/archive',prefix+'demo//signed-index'])
    assert.equal((await request(origin,target)).status,404);
  assert.equal((await request(origin,route,'GET',{Host:'example.invalid'})).status,400);
  assert.deepEqual((await request(origin,route)).body,index.body);
  await service.close();
  assert.ok(!fs.existsSync(keyDir));
});

test('reject ambiguous, unsafe or malformed fixture inputs before listening', async () => {
  for (const [rows, reason] of [
    [[], /fixture size/],
    [[app, {...app,version:'1.0.0+build'}], /duplicate/],
    [[{...app,name:'../escape'}], /name/],
    [[{...app,version:'1.0.0-01'}], /prerelease/],
    [[{...app,deps:{math:'*\nregistry_dep fake *'}}], /version/],
    [[{...app,files:{'runelle.pkg':'override'}}], /reserved/],
    [[{...app,files:{'../escape':'x'}}], /unsafe/],
    [[{...app,files:{'Src/a':'x','src/b':'y'}}], /collision/],
    [[{...app,files:{'file':{symlink:'x'}}}], /file bytes/],
    [Array(513).fill(app), /too many versions/],
  ]) await assert.rejects(startIndex(rows),reason);
  for (const serial of [0, '01', '18446744073709551616', Number.MAX_SAFE_INTEGER + 1])
    await assert.rejects(startIndex([app],{serial}),/serial/);
});

test('command emits only local public trust paths and cleans up at shutdown', {skip:process.platform === 'win32', timeout:10000}, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'rn-index-cli-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const file = path.join(root,'fixture.json');
  fs.writeFileSync(file,JSON.stringify(catalog));
  const child = spawn(process.execPath,[require.resolve('../tools/stage6/registry/local-index.cjs'),file]);
  t.after(() => { if (child.exitCode === null) child.kill(); });
  const line = require('node:readline').createInterface({input:child.stdout});
  const [text] = await once(line,'line');
  const {origin,keyDir,keys} = JSON.parse(text);
  assert.equal(keys.demo,path.join(keyDir,'demo.pem'));
  assert.equal((await request(origin,prefix+'demo/signed-index')).status,200);
  const done = once(child,'exit');
  child.kill('SIGTERM');
  assert.deepEqual(await done,[0,null]);
  assert.ok(!fs.existsSync(keyDir));
});

test('native client accepts distinct pinned publishers and rejects missing trust and stale metadata', {
  skip: binary ? false : 'set RUNELLE_REGISTRY_BIN to a trusted native runelle2-registry',
  timeout:30000,
}, async t => {
  const store = fs.mkdtempSync(path.join(os.tmpdir(),'rn-index-consumer-'));
  t.after(() => fs.rmSync(store,{recursive:true,force:true}));
  const service = await startIndex(catalog);
  t.after(() => service.close());
  const stale = await startIndex(catalog,{expires:1});
  t.after(() => stale.close());
  function run(mode, name, range, {server = service, publisher = name, loopback = true} = {}) {
    const args = [mode,name,range,store,server.keys.get(publisher),server.origin];
    if (loopback) args.push('--test-loopback');
    return promisify(execFile)(path.resolve(binary),args,{timeout:5000,env:{LC_ALL:'C',PATH:'/nonexistent'}})
      .then(result => result.stdout.trim());
  }
  const fails = (promise, message) => assert.rejects(promise, err =>
    err.code === 1 && err.stdout === '' && message.test(err.stderr));
  await fails(run('update','demo','*',{loopback:false}),/origin/);
  assert.equal(service.requests.length,0);
  await fails(run('update','demo','*',{server:stale}),/expired/);
  await fails(run('update','demo','*',{publisher:'math'}),/publisher signature/);
  await fails(run('update','math','^3.0.0'),/no matching version/);
  assert.ok(!fs.existsSync(path.join(store,'demo','registry.lock')));
  assert.ok(!service.requests.some(url => url.endsWith('/archive')));
  const appDir = await run('update','demo','*');
  assert.equal(fs.readFileSync(path.join(appDir,'runelle.pkg'),'utf8'),
    'name = demo\nversion = 1.0.0\nregistry_dep math ^1.0.0\n');
  // #387 resolves one package per invocation. Explicitly fetch the declared dependency.
  const libDir = await run('update','math','^1.0.0');
  assert.equal(fs.readFileSync(path.join(libDir,'src/lib.runelle'),'utf8'),'program return 7\n');
  assert.deepEqual(service.requests.slice(-4), ['demo/signed-index','demo/1.0.0/archive',
    'math/signed-index','math/1.10.0/archive'].map(s => prefix+s));
  const count = service.requests.length;
  assert.equal(await run('locked','demo','*'),appDir);
  assert.equal(await run('locked','math','^1.0.0'),libDir);
  await fails(run('locked','demo','*',{publisher:'math'}),/publisher or registry/);
  assert.equal(service.requests.length,count);
});
