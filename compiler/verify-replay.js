'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-replay-'));
const source = path.join(dir, 'program.runelle');
const evidence = path.join(dir, 'evidence.json');
function cli(mode, status, report) {
  const args = ['cli.js',mode,source];
  if (report) {
    fs.writeFileSync(evidence,JSON.stringify(report));
    args.push(evidence);
  }
  const out = spawnSync(process.execPath,args,{ encoding:'utf8', windowsHide:true, timeout:10000 });
  assert.equal(out.status,status,out.stderr);
  return out;
}

try {
  fs.writeFileSync(source,'program fn f(x:Int)->Int requires lt(x,2147483647) ' +
    '{return add(x,1)} return div(1,0)');
  const [proof] = JSON.parse(cli('verify',0).stdout);
  const scope = 'annotated function only; no root or caller guarantee';
  const clean = cli('replay',0,[proof]).stdout;
  assert.deepEqual(JSON.parse(clean),[{...proof,scope}]);
  assert.equal(cli('replay',0,[{...proof, root:'proved', scope:'whole program',
    extra:{caller:'proved'}, witness:{root:'proved'}}]).stdout,clean);
  assert.match(cli('run',1).stderr,/Division/);
  const unknown = { ...proof, status:'unknown', reason:{root:'proved'} };
  assert.deepEqual(JSON.parse(cli('replay',1,[unknown]).stdout),
    [{name:'f', obligations:proof.obligations, status:'unknown', scope}]);
  fs.writeFileSync(source,'program fn f(x:Int)->Int ensures true {return add(x,1)} return 0');
  const [failure] = JSON.parse(cli('verify',1).stdout);
  assert.deepEqual(JSON.parse(cli('replay',1,[failure]).stdout),[{...failure,scope}]);
  failure.witness.root = 'proved';
  const invalid = cli('replay',1,[failure]);
  assert.equal(invalid.stdout,'');
  assert.match(invalid.stderr,/InvalidCertificate/);
  console.log('Canonical CLI replay passed');
} finally {
  fs.rmSync(dir,{recursive:true,force:true});
}
