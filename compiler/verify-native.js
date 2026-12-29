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
function reportDifference(a,b) {
  const timestamp = pe => pe.readUInt32LE(0x3c) + 8;
  const ta = timestamp(a), tb = timestamp(b);
  console.error('PE lengths',a.length,b.length,'COFF TimeDateStamp offsets',ta,tb,
    'values',a.readUInt32LE(ta),b.readUInt32LE(tb));
  for (let i = 0; i < Math.max(a.length,b.length); i++) {
    if (a[i] === b[i]) continue;
    const field = ta === tb && i >= ta && i < ta+4 ? 'COFF TimeDateStamp' : 'unclassified';
    console.error('PE byte',i.toString(16),field,a[i],b[i]);
  }
}
let equal = 0;
for (const [index,[text,expected]] of cases.entries()) {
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
  console.log('Case',index+1,'COFF SHA256',hash(a.obj),'PE pair',hash(a.pe),hash(b.pe));
  if (!a.pe.equals(b.pe)) reportDifference(a.pe,b.pe);
}
console.log('Interpreter and two PE runs per case passed, identical COFF pairs',cases.length);
console.log('PE byte equality observed',equal,'of',cases.length,'pairs');
assert.equal(equal,cases.length,'Linked PE bytes differ');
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

// Normal users should not need the CI-provided toolchain overrides. Exercise
// the native CLI from a separate working directory with an ordinary file path.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'Runelle user workspace '));
try {
  const file = path.join(dir, 'sum example.runelle');
  fs.copyFileSync(path.resolve(__dirname, '../sum.runelle'), file);
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (['RUNELLE_LINK', 'RUNELLE_KERNEL32'].includes(key.toUpperCase())) delete env[key];
  }
  const result = spawnSync(process.execPath, [path.resolve(__dirname, '../cli.js'), 'native', file], {
    cwd: dir, env, encoding: 'utf8', windowsHide: true, timeout: 30000,
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), '10');
  assert.equal(result.stderr.trim(), '');
  console.log('Native CLI automatic toolchain discovery passed: sum example.runelle -> 10');
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
