'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname,'../..');
const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'Runelle smoke '));
const prefix = path.join(dir,'local install');
const cli = path.join(prefix,'runelle-cli');
const app = path.join(dir,'sum app');
const file = name => path.join(root,name);
function invoke(cmd,args,status=0,env=process.env) {
  const p = spawnSync(cmd,args,{ cwd:dir, encoding:'utf8', timeout:150000, env });
  if (p.error) throw p.error;
  assert.equal(p.status,status,p.stderr);
  return (status ? p.stderr : p.stdout).trim();
}
try {
  invoke(process.execPath,[path.join(__dirname,'setup.js'),prefix]);
  const env = { ...process.env, PATH:path.dirname(process.execPath)+':'+process.env.PATH };
  const run = (...args) => invoke(cli,args,0,env);
  assert.equal(run('check',file('example.runelle')),'OK');
  assert.equal(run('invoke',file('example.runelle')),'Hello, Runelle!');
  assert.equal(run('run',file('span.runelle')),'13');
  const statistics = [file('examples/statistics/digits.runelle'),'--input',
    file('examples/statistics/sample.txt'),path.join(prefix,'stdlib/ascii.runelle'),
    path.join(prefix,'stdlib/bounds.runelle')];
  assert.equal(run('run-modules',...statistics),'bytes=10 digits=4 digitSum=12');
  for (const mode of ['experimental-win64-statistics','experimental-linux-x64-statistics'])
    assert.equal(invoke(cli,[mode,...statistics],1,env),'UnsupportedTarget');
  if (!process.argv.includes('--interpreter-only')) {
    for (const [name,value] of [['sum','10'],['compiler/digit','true'],['compiler/pick','-4']]) {
      const source = file(name+'.runelle');
      assert.equal(run('run',source),value);
      assert.equal(run('native',source),value);
    }
    run('build',file('sum.runelle'),'sum app');
    assert.equal(invoke(cli,['build',file('compiler/digit.runelle'),app],1,env),'EEXIST');
    assert.equal(invoke(app,[],0,{PATH:'/usr/bin:/bin'}),'10');
    assert.equal(invoke('/usr/bin/lipo',['-archs',app]),process.arch === 'arm64' ? 'arm64' : 'x86_64');
    assert.match(invoke(cli,['build',file('span.runelle'),'bad'],1,env),/UnsupportedData/);
    assert.ok(!fs.existsSync(path.join(dir,'bad')));
    fs.writeFileSync(path.join(dir,'overflow.runelle'),'program return add(2147483647,1)');
    assert.equal(invoke(cli,['native','overflow.runelle'],1,env),'Overflow');
  }
  console.log('Passed',process.arch,process.argv.includes('--interpreter-only') ? 'interpreter' : 'full');
} finally {
  fs.rmSync(dir,{recursive:true,force:true});
}
