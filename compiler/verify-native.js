'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { run } = require('../runelle/pure');
const { native, nativeConstants, nativeModules } = require('./native');
const { cases, invalid } = require('./scalar-cases');
const spellCases = require('../examples/system/spell-scalar-cases');
const weaveCases = require('../examples/system/weave-scalar-cases');
const constantCases = require('../examples/constants/compiled-cases');
const moduleCases = require('../examples/modules/compiled-cases');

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
function verifyCases(controls, label = '') {
  let equal = 0;
  for (const [index,[text,expected]] of controls.entries()) {
    const source = /^(?:program|system)\b/.test(text) ? text : 'program ' + text;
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
    console.log(label+'Case',index+1,'COFF SHA256',hash(a.obj),'PE pair',hash(a.pe),hash(b.pe));
    if (!a.pe.equals(b.pe)) reportDifference(a.pe,b.pe);
  }
  console.log(label+'Interpreter and two PE runs per case passed, identical COFF pairs',controls.length);
  console.log(label+'PE byte equality observed',equal,'of',controls.length,'pairs');
  assert.equal(equal,controls.length,'Linked PE bytes differ');
}
verifyCases(cases);
verifyCases(spellCases, 'Spell alias: ');
verifyCases(weaveCases, 'Weave: ');
// Keep all previous corpus cases unchanged. Compare the explicitly opted-in
// constant profile to independent inline controls as actual linked Windows PE.
let constantEqual=0;
for (const {name,source,inline,expected} of constantCases) {
  assert.equal(outcome(()=>run(source)),expected,name);
  assert.equal(outcome(()=>run(inline)),expected,name);
  let a,b;
  assert.equal(outcome(()=>nativeConstants(source,(obj,pe)=>{a={obj,pe}})),expected,name);
  assert.equal(outcome(()=>native(inline,(obj,pe)=>{b={obj,pe}})),expected,name);
  assert.ok(a&&b,name);
  assert.deepEqual(a.obj,b.obj,name);
  if(a.pe.equals(b.pe)) constantEqual++;
  else reportDifference(a.pe,b.pe);
  console.log('Compiled constant:',name,'COFF SHA256',hash(a.obj),'PE pair',hash(a.pe),hash(b.pe));
}
console.log('Compiled constant: PE byte equality observed',constantEqual,'of',constantCases.length,'pairs');
assert.equal(constantEqual,constantCases.length,'Compiled constant linked PE bytes differ');

for (const {name,source,sources,inline,expected} of moduleCases) {
  assert.equal(outcome(()=>run(source,undefined,sources)),expected,name);
  assert.equal(outcome(()=>run(inline)),expected,name);
  const builds=[];
  assert.equal(outcome(()=>nativeModules(source,[...sources].reverse(),(obj,pe)=>builds.push({obj,pe}))),expected,name);
  assert.equal(outcome(()=>native(inline,(obj,pe)=>builds.push({obj,pe}))),expected,name);
  const [a,b]=builds;
  assert.deepEqual(a.obj,b.obj,name);
  if (!a.pe.equals(b.pe)) reportDifference(a.pe,b.pe);
  assert.deepEqual(a.pe,b.pe,name);
  console.log('Module',name,'COFF SHA256',hash(a.obj),'PE pair',hash(a.pe),hash(b.pe));
}
console.log('Compiled module and equivalent inline PE parity passed',moduleCases.length);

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
