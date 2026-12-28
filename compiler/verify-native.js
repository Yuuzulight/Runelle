'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { run } = require('../runelle/pure');
const { native } = require('./native');
const { cases, invalid } = require('./scalar-cases');

// Only system tools on PATH. Use absolute Node and linker paths.
process.env.PATH = process.env.SystemRoot + '\\System32';
for (const [bad,code] of invalid) {
  assert.throws(() => native('program ' + bad), e => e.detail?.code === code && e.detail.line === 1);
}
function outcome(fn) {
  try { return fn(); }
  catch (e) {
    if (!['Overflow','Division','Limit'].includes(e.detail?.code)) throw e;
    return e.detail.code;
  }
}
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
let equal = 0;
for (const [text,expected] of cases) {
  const source = text.startsWith('program') ? text : 'program ' + text;
  const reference = outcome(() => run(source));
  assert.equal(reference,expected);
  const builds = [];
  for (let i = 0; i < 2; i++) {
    const result = outcome(() => native(source,(obj,pe) => builds.push({obj,pe})));
    assert.equal(result,reference,source);
  }
  const [a,b] = builds;
  assert.deepEqual(a.obj,b.obj);
  if (a.pe.equals(b.pe)) equal++;
  if (text.startsWith('program')) console.log('COFF SHA256',hash(a.obj),'PE pair',hash(a.pe),hash(b.pe));
}
console.log('Interpreter and two PE runs per case passed, identical COFF pairs',cases.length);
console.log('PE byte equality observed',equal,'of',cases.length,'pairs (informational only)');
for (const [file,status,output] of [
  ['sum.runelle',0,'10'], ['compiler/pick.runelle',0,'-4'],
  ['compiler/digit.runelle',0,'true'], ['example.runelle',1,'Syntax'],
]) {
  const p = spawnSync(process.execPath,['cli.js','native',file],{
    encoding:'utf8',windowsHide:true,timeout:30000,
  });
  if (p.error) throw p.error;
  assert.equal(p.status,status,p.stderr);
  assert.equal(p.stdout.trim(),status ? '' : output);
  assert.equal(p.stderr.trim(),status ? output : '');
}
console.log('Native CLI passed');
