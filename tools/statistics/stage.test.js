'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const files = require('./files.json');
const root = path.resolve(__dirname,'../..');
const stage = path.join(__dirname,'stage.js');
const linux = process.platform === 'linux';
const supported = (linux || process.platform === 'win32') && process.arch === 'x64';

test('offline statistics prefix relocates and retains the checked CLI boundary',t=>{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'statistics offline '));
  t.after(()=>fs.rmSync(tmp,{recursive:true,force:true,maxRetries:3}));
  const cwd = path.join(tmp,'user work');
  fs.mkdirSync(cwd);
  const env = { TEMP:tmp, TMP:tmp, TMPDIR:tmp, PATH:cwd };
  if (process.platform === 'win32') env.SystemRoot = env.WINDIR = process.env.SystemRoot;
  function invoke(args,status=0,overrides={}) {
    const p = spawnSync(process.execPath,args,{ cwd, env:{...env,...overrides},
      timeout:90000, encoding:'utf8' });
    if (p.error) throw p.error;
    assert.equal(p.status,status,p.stdout+p.stderr);
    return p;
  }

  const prefix = path.join(tmp,'new prefix');
  if (!supported) {
    assert.equal(invoke([stage,prefix],1).stderr,'UnsupportedTarget\n');
    assert(!fs.existsSync(prefix));
    return;
  }
  const names = [...Object.keys(files.common),...Object.keys(files[process.platform])].sort();
  assert.equal(names.length,linux ? 29 : 32);
  assert.equal(invoke([stage,prefix]).stdout,'Verified '+names.length+' statistics files for '+process.platform+' x64\n');
  assert.equal(invoke([stage,prefix],1).stderr,'EEXIST\n');
  const moved = path.join(tmp,'moved application');
  fs.renameSync(prefix,moved);
  const actual = fs.readdirSync(moved,{recursive:true}).filter(name=>
    fs.lstatSync(path.join(moved,name)).isFile()).map(name=>name.split(path.sep).join('/')).sort();
  assert.deepEqual(actual,names);
  for(const name of names)
    assert.deepEqual(fs.readFileSync(path.join(moved,name)),fs.readFileSync(path.join(root,name)),name);

  const cli = path.join(moved,'cli.js');
  const rows = JSON.parse(invoke([cli,'doctor','--format=json']).stdout).result.profiles;
  const stats = rows.find(row=>row.id==='statistics');
  assert.equal(stats.layout,'source');
  assert.match(stats.requirements.join(' '),linux ? /GNU binutils/ : /MSVC/);
  assert.equal(rows.find(row=>row.id==='formatter').status,'missing-files');
  assert.equal(JSON.parse(invoke([cli,'format','--help','--format=json']).stdout).result.entryPresent,false);
  const entry = path.join(moved,'examples/statistics/digits.runelle');
  const libs = ['ascii','bounds'].map(n=>path.join(moved,'stdlib',n+'.runelle'));
  const file = 'sample input.bin';
  const input = path.join(cwd,file);
  fs.copyFileSync(path.join(moved,'examples/statistics/sample.txt'),input);
  const args = [entry,'--input',file,...libs];
  const shared = 'experimental-statistics';
  const windows = 'experimental-win64-statistics', elf = 'experimental-linux-x64-statistics';
  const expected = 'bytes=10 digits=4 digitSum=12';
  const overrides = {RUNELLE_LINK:'refuse'};
  function refused(code,mode=shared,params=args,env={}) {
    const p = invoke([cli,'--format=json',mode,...params],1,env);
    assert.equal(p.stderr,'');
    const d = JSON.parse(p.stdout);
    assert.equal(d.command,mode);
    assert.equal(d.ok,false);
    assert.equal(d.diagnostic.code,code,p.stdout);
  }
  function interpreted() {
    assert.equal(invoke([cli,'run-modules',...args],0,overrides).stdout,expected+'\n');
  }
  interpreted();
  const p = invoke([cli,shared,...args,'--format=json']);
  assert.equal(p.stderr,'');
  assert.deepEqual(JSON.parse(p.stdout),{
    schemaVersion:'1.0', command:shared, ok:true, exitCode:0, result:expected
  });
  assert.equal(invoke([cli,linux ? elf : windows,...args]).stdout,expected+'\n');
  refused('UnsupportedTarget',linux ? windows : elf);
  refused('UnsupportedToolchainOverride',shared,args,overrides);
  refused('UnsupportedStatisticsSource',shared,[entry,'--input',file,...libs.slice().reverse()]);
  fs.writeFileSync(input,Buffer.alloc(256,57));
  assert.equal(invoke([cli,shared,...args]).stdout,'bytes=256 digits=256 digitSum=2304\n');
  fs.writeFileSync(input,Buffer.alloc(257));
  refused('InputLimit');
  fs.copyFileSync(path.join(moved,'examples/statistics/sample.txt'),input);
  const backend = path.join(moved,'compiler/experimental',linux ? 'statistics-linux-cli.js' : 'statistics-cli.js');
  fs.renameSync(backend,backend+'.off');
  refused('UnsupportedProfile');
  interpreted();
  fs.renameSync(backend+'.off',backend);

  // Restage from an isolated copy with a damaged data file. Never run altered code.
  const tools = path.join(moved,'tools/statistics');
  fs.mkdirSync(tools,{recursive:true});
  for(const name of ['stage.js','files.json']) fs.copyFileSync(path.join(__dirname,name),path.join(tools,name));
  fs.appendFileSync(entry,' ');
  assert.equal(invoke([path.join(tools,'stage.js'),prefix],1).stderr,
    'IntegrityMismatch: examples/statistics/digits.runelle\n');
  assert(!fs.existsSync(prefix));
  console.log('Relocated statistics prefix',names.length,expected);
});
