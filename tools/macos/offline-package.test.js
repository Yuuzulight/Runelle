'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const hash = bytes => require('node:crypto').createHash('sha256').update(bytes).digest('hex');

// Independent expectation for a full source install. Do not derive the
// installed inventory from the directory being tested or from its hashes.
const files = [
  'cli.js', 'compiler/pure.js', 'tools/macos/app.js',
  'runelle/check.js', 'runelle/index.js', 'runelle/modules.js', 'runelle/pure.js',
  'runelle/replay.js', 'runelle/result.js', 'runelle/scalar-modules.js',
  'runelle/strings.js', 'runelle/verify.js',
  'pkg/errors.js', 'pkg/index.js', 'pkg/lockfile.js', 'pkg/manifest.js',
  'pkg/runner.js', 'pkg/semver.js',
  'stdlib/codec.js', 'stdlib/errors.js', 'stdlib/index.js', 'stdlib/json.js', 'stdlib/math.js',
  'stdlib/ascii.runelle', 'stdlib/bounds.runelle', 'stdlib/csv.runelle',
  'stdlib/decimal.runelle', 'stdlib/json.runelle', 'stdlib/math.runelle',
  'stdlib/scalar.runelle', 'stdlib/signed.runelle', 'stdlib/utf8.runelle',
  'bootstrap/prelink-validate.js', 'bootstrap/provenance.js',
  'tools/diagnostics/index.js', 'tools/diagnostics/schema.js',
  'tools/token-positions.js', 'tools/delimiters/index.js',
  'tools/lsp/check-module.js', 'tools/lsp/definition.js',
  'tools/lsp/bin.js', 'tools/lsp/index.js', 'tools/lsp/protocol.js', 'tools/lsp/server.js',
  'tools/profiler/index.js', 'tools/profiler/profiler.js',
];
const mac = process.platform === 'darwin';
test((mac ? 'Installed' : 'Staged') + ' offline default modules, pinned inputs and tamper refusal', t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'Runelle offline package ')));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const prefix = path.join(root,'local prefix');
  const checkout = path.resolve(__dirname,'../..');
  const sums = new Map();
  for (const line of fs.readFileSync(path.join(__dirname,'SHA256SUMS'),'utf8').trimEnd().split('\n')) {
    const match = /^([a-f0-9]{64})  (\S+)$/.exec(line);
    assert.ok(match && !sums.has(match[2]),line);
    sums.set(match[2],match[1]);
  }
  const env = { PATH:path.dirname(process.execPath), HOME:root, TMPDIR:root };
  function call(args,status=0) {
    const p = spawnSync(process.execPath,args,{cwd:root,env,encoding:'utf8',timeout:15000});
    assert.ifError(p.error);
    assert.equal(p.status,status,p.stdout+p.stderr);
    assert.equal(p.stderr,'');
    return p.stdout;
  }
  // On macOS exercise the actual installer. Elsewhere build a test fixture
  // with the same bytes while leaving the installer's host guard intact.
  if (mac) call([path.join(__dirname,'setup.js'),prefix]);
  const expected = new Map();
  for (const rel of files) {
    const bytes = fs.readFileSync(path.join(checkout,rel));
    assert.equal(hash(bytes),sums.get(rel),rel);
    const name = rel === 'cli.js' ? 'runelle-cli' : rel;
    const content = rel === 'cli.js' ? Buffer.concat([Buffer.from('#!/usr/bin/env node\n'),bytes]) : bytes;
    expected.set(name,content);
    if (!mac) {
      const dest = path.join(prefix,name);
      fs.mkdirSync(path.dirname(dest),{recursive:true});
      fs.writeFileSync(dest,content,{flag:'wx'});
    }
  }
  function inventory() {
    const names = fs.readdirSync(prefix,{recursive:true,withFileTypes:true}).filter(x=>!x.isDirectory())
      .map(x=>{
        assert.ok(x.isFile());
        return path.relative(prefix,path.join(x.parentPath,x.name)).split(path.sep).join('/');
      });
    assert.deepEqual(names.sort(),[...expected.keys()].sort());
    for (const [name,bytes] of expected) assert.deepEqual(fs.readFileSync(path.join(prefix,name)),bytes,name);
  }
  inventory();
  // Exercise the installed CLI in a process with no source checkout access,
  // write grants, subprocesses or global module lookup.
  const { encodeMessage, createMessageParser } = require('../lsp/protocol');
  const entryUri = 'untitled:/package/main', libUri = 'untitled:/package/math';
  const open = (uri, text) => ({ method: 'textDocument/didOpen',
    params: { textDocument: { uri, languageId: 'runelle', version: 1, text } } });
  const lookup = id => ({ id, method: 'textDocument/definition', params: {
    textDocument: { uri: entryUri }, position: { line: 2, character: 9 } } });
  const requests = [
    { id: 1, method: 'initialize', params: { capabilities: {} } },
    { method: 'initialized', params: {} },
    open(entryUri, 'system\r\naccess math.twice\r\nreturn twice(3)'), lookup(2),
    open(libUri, 'domain math\nexport art twice(x:Int)->Int { return add(x,x) }'), lookup(3),
    { method: 'textDocument/didClose', params: { textDocument: { uri: libUri } } }, lookup(4),
    { id: 5, method: 'shutdown' }, { method: 'exit' },
  ];
  const input = Buffer.concat(requests.map(req => encodeMessage({ jsonrpc: '2.0', ...req })));
  const session = spawnSync(process.execPath, ['--permission','--allow-fs-read='+prefix,
    '--no-global-search-paths',path.join(prefix,'runelle-cli'),'lsp'],
    { cwd:root, env, input, timeout:15000, maxBuffer:65536 });
  assert.ifError(session.error);
  assert.equal(session.status,0,session.stderr.toString());
  assert.equal(session.stderr.length,0);
  const frames = [];
  createMessageParser(msg => frames.push(msg),assert.fail).feed(session.stdout);
  const replies = frames.filter(frame => frame.id);
  assert.deepEqual(replies.map(frame => frame.id),[1,2,3,4,5]);
  assert.equal(replies[0].result.capabilities.definitionProvider,true);
  assert.deepEqual(replies.slice(1).map(frame => frame.result),[null,
    { uri:libUri, range:{ start:{ line:1,character:11 }, end:{ line:1,character:16 } } },null,null]);
  assert.deepEqual(frames.filter(frame => frame.method === 'textDocument/publishDiagnostics' &&
    frame.params.uri === entryUri).map(frame => frame.params.diagnostics.map(d => d.code)),
    [['MissingModule'],[],['MissingModule']]);
  inventory();
  const report = JSON.parse(call(['--permission','--allow-fs-read='+prefix,
    path.join(prefix,'runelle-cli'),'doctor','--format=json']));
  assert.equal(report.ok,true);
  const profiles = Object.fromEntries(report.result.profiles.map(p=>[p.id,p.status]));
  assert.equal(profiles.interpreter,'files-present');
  assert.equal(profiles['scalar-wasm-parity'],'missing-files');
  assert.equal(profiles.statistics,process.arch==='x64' && ['linux','win32'].includes(process.platform)
    ? 'missing-files' : 'unsupported-host');
  for (const name of ['math','utf8','csv']) {
    const caller = path.join(root,name);
    fs.mkdirSync(caller);
    const app = path.join(caller,'app');
    fs.mkdirSync(app);
    fs.writeFileSync(path.join(app,'runelle.pkg.json'),JSON.stringify({
      schemaVersion:1,name:'offline-'+name,version:'1.0.0',offline:true,
      entry:'main.runelle',stdlib:[name],dependencies:{},
    }));
    const source = name === 'math' ? 'program import math.gcd return gcd(120,48)' :
      fs.readFileSync(path.join(checkout,'stdlib/examples',name+'.runelle'));
    fs.writeFileSync(path.join(app,'main.runelle'),source);
    const input = path.join(caller,'sample.bin');
    const base = ['--permission','--allow-fs-read='+prefix,'--allow-fs-read='+caller,
      path.join(prefix,'runelle-cli')];
    function pkg(action,args=[],status=0) {
      const out = JSON.parse(call([...base,'--format=json','pkg',action,app,...args],status));
      assert.equal(out.ok,status===0,JSON.stringify(out));
      return out;
    }
    const lock = pkg('lock').result;
    const file = name+'.runelle';
    const rel = 'stdlib/'+file;
    assert.deepEqual(lock.lockfile.stdlib,[{name,path:file,sha256:sums.get(rel),size:expected.get(rel).length}]);
    const raw = call([...base,'pkg','lock',app]);
    assert.equal(lock.lockfileDigest,'sha256:'+hash(raw));
    fs.writeFileSync(path.join(app,'runelle.lock.json'),raw,{flag:'wx'});
    assert.deepEqual(pkg('check').result.checkedModules,['stdlib/'+name]);
    const args = name === 'math' ? [] : ['--input',input];
    if (name !== 'math') {
      fs.writeFileSync(input,name === 'utf8' ? Buffer.from([0xe2,0x82]) : '"open');
      assert.equal(pkg('run',args).result.value,false);
      fs.writeFileSync(input,name === 'utf8' ? '€' : 'a,b');
    }
    assert.equal(pkg('run',args).result.value,name === 'math' ? 24 : true);
    const installed = path.join(prefix,rel);
    fs.appendFileSync(installed,'\n');
    for (const action of ['check','run'])
      assert.equal(pkg(action,action==='run'?args:[],1).diagnostic.code,'TamperedDigest');
    fs.writeFileSync(installed,expected.get(rel));
  }
  inventory();
});
