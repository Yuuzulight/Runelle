'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {spawnSync} = require('node:child_process');

function workspace(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'Runelle private path '));
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true,maxRetries:3}));
  const env = {PATH:cwd, TMPDIR:cwd};
  if (process.platform === 'win32') env.WINDIR = env.SystemRoot = process.env.SystemRoot;
  function call(args, extraEnv={}, root=__dirname, status=0, prefix=[]) {
    // No subprocesses, native addons or workers. Only native needs temporary writes.
    const p = spawnSync(process.execPath,['--permission','--allow-fs-read=*',...prefix,
      path.join(root,'cli.js'),...args], {cwd,encoding:'utf8',env:{...env,...extraEnv},timeout:10000});
    if (p.error) throw p.error;
    assert.equal(p.status,status,p.stdout+p.stderr);
    assert.equal(p.stderr,'');
    assert(!p.stdout.includes('Runelle private path'));
    assert(!p.stdout.includes('PRIVATE_SENTINEL'));
    return p.stdout;
  }
  function inspect(...args) {
    const doc = JSON.parse(call(['doctor','--format=json'],...args));
    assert.equal(doc.schemaVersion,'1.0');
    assert.equal(doc.ok,true);
    assert.equal(doc.command,'doctor');
    assert.equal(doc.exitCode,0);
    assert.equal(doc.result.automaticFallback,false);
    assert.equal(doc.result.inspection,'metadata-only');
    return Object.fromEntries(doc.result.profiles.map(p=>[p.id,p]));
  }
  return {cwd,call,inspect};
}

test('doctor reports the local command surface without launching discovery', t=>{
  const {call,inspect} = workspace(t);
  const rows = inspect();
  const text = call(['--format','text','doctor']);
  assert.match(text,/No automatic fallback/);
  for (const row of Object.values(rows)) {
    assert(text.includes(row.id+' ['+row.commands.join(', ')+'] '+row.status));
  }
  assert.equal(rows.interpreter.status,'files-present');
  assert.equal(rows.formatter.status,'files-present');
  assert.equal(rows['scalar-wasm-parity'].checks.rustc,'not-observed');
  assert.deepEqual(rows['scalar-wasm-parity'].commands,['node compiler/verify-pure.js']);
  assert.equal(JSON.parse(call(['--format=json','doctor','extra'],{},__dirname,1)).diagnostic.code,'Usage');
  assert.equal(call(['run',path.join(__dirname,'sum.runelle')]),'10\n');
  if (process.platform==='win32' && process.arch==='x64') {
    assert.equal(rows['scalar-coff'].status,'files-present');
    assert.deepEqual(rows['scalar-coff'].commands,['native']);
    assert.deepEqual(rows['scalar-rust'].commands,['build']);
    assert.equal(rows['scalar-rust'].status,'unsupported-host');
    assert.equal(rows.statistics.status,'files-present');
  }
  if (['linux','win32'].includes(process.platform) && process.arch==='x64') {
    const blocked = inspect({RUNELLE_LINK:'PRIVATE_SENTINEL'});
    assert.equal(blocked.statistics.status,'invalid-configuration');
  }
});

test('a copied CLI diagnoses missing files without importing project code', t=>{
  const {cwd,inspect} = workspace(t);
  fs.copyFileSync(path.join(__dirname,'cli.js'),path.join(cwd,'cli.js'));
  fs.mkdirSync(path.join(cwd,'runelle'));
  fs.writeFileSync(path.join(cwd,'runelle/check.js'),"throw Error('must not load');");
  const rows = inspect({},cwd);
  assert.equal(rows.interpreter.status,'missing-files');
  assert(rows.interpreter.missing.includes('runelle/pure.js'));
  assert(!rows.interpreter.missing.includes('runelle/check.js'));
  assert.equal(rows['scalar-wasm-parity'].status,'missing-files');
});

test('tool files are candidates only and paths and overrides stay private', t=>{
  const {cwd,inspect,call} = workspace(t);
  const file = path.join(cwd,process.platform==='win32' ? 'rustc.exe' : 'rustc');
  fs.writeFileSync(file,'metadata fixture only',{mode:0o700});
  const rows = inspect();
  assert.equal(rows['scalar-wasm-parity'].checks.rustc,'candidate');
  if (process.platform==='linux' && process.arch==='x64') {
    assert.equal(rows['scalar-rust'].checks.rustc,'candidate');
    const bad = {RUNELLE_RUSTC:'PRIVATE_SENTINEL'};
    const blocked = inspect(bad);
    assert.equal(blocked['scalar-rust'].status,'invalid-configuration');
    assert.equal(blocked['scalar-wasm-parity'].checks.rustc,'candidate');
    const unavailable = {PATH:cwd,RUNELLE_RUSTC:path.join(cwd,'PRIVATE_SENTINEL')};
    assert.equal(inspect(unavailable)['scalar-rust'].status,'tool-not-observed');
    assert.equal(inspect({PATH:'.'})['scalar-rust'].checks.absolutePATH,'invalid');
    for(const [env,code] of [[bad,'RustCompilerPath'],[unavailable,'RustCompilerUnavailable']]) {
      const d = JSON.parse(call(['native',path.join(__dirname,'sum.runelle'),'--format=json'],env,__dirname,1,['--allow-fs-write='+cwd]));
      assert.equal(d.diagnostic.code,code);
    }
  }
});
