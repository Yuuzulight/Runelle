'use strict';
// Run from repo root in a trusted, guarded native Mac session.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
assert.equal(process.platform, 'darwin');
assert.equal(process.arch, 'arm64');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-'));
console.log('Artifacts retained in', tmp);
function run(cmd, args, status, input = '') {
  const r = spawnSync(cmd, args, {input: Buffer.from(input,'hex'), timeout:15000});
  if (r.error) throw r.error;
  assert.equal(r.status, status, [cmd,...args,r.signal,r.stderr.toString()].join(' '));
  return r.stdout;
}
const native = '../../fixtures/overlap/native/';
const cases = [
  {file:'typed',status:42}, {file:'byte',status:0,output:'2a'},
  ...require('../../fixtures/params.json'),
  {source:'system return 42',status:42},
  {source:'system return write(256)',status:2},
  {source:'system return write(-1)',status:2},
  {source:'system return get(1048576)',status:2},
  {source:'system return sub(-2147483648,1)',status:3},
  {source:'system return mul(65536,65536)',status:3},
  {source:'system art main()->Int{write(65) return add(2147483647,1)}',status:3,output:'41'},
  {source:'system art main()->Int{return main()}',status:5},
  {source:'system return 2147483648',invalid:true},
  {source:'system return write()',invalid:true},
  {source:'system art main()->Int{return 42} return 1',invalid:true}
];
for (const [id,c] of cases.entries()) {
  const exe = path.join(tmp,'case' + id);
  const src = c.file ? path.join(__dirname,native,c.file+'.runelle') : exe+'.runelle';
  if (!c.file) fs.writeFileSync(src,c.source);
  const asm = run(process.execPath,[path.join(__dirname,'emit.js'),src],c.invalid ? 2 : 0);
  if (c.invalid) { assert.equal(asm.length,0); continue; }
  fs.writeFileSync(exe+'.s',asm);
  run('sh',['bootstrap/darwin/package.sh','arm64',exe+'.s',exe],0);
  assert.equal(run('lipo',['-archs',exe],0).toString().trim(),'arm64');
  assert.equal(run(exe,[],c.status & 255,c.input).toString('hex'),c.output || '');
}
console.log('Passed',cases.length,'cases');
