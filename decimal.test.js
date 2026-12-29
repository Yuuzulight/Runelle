'use strict';
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { run, parseScalar } = require('./runelle/pure');
const read = path => readFileSync(path+'.runelle','utf8');
const libs = ['signed','decimal','scalar','ascii','bounds'].map(name => read('stdlib/'+name));
const entry = read('examples/system/decimal');
const report = raw => run(entry,Buffer.from(raw),libs);
const fault = (code,action) => assert.throws(action,e => e.detail?.code === code);
// Compose the actual Incantation declarations with the signed entry. Keep both
// standalone programs unchanged and use a distinct tier to expose mixups.
const incantation = read('examples/system/incantation');
const declarations = incantation.slice(incantation.indexOf('form Incantation'),incantation.lastIndexOf('return cast'));
const combined = entry.replace('art unsignedStep',declarations+'art unsignedStep')
  .replace('report(finishDecimal(p,negative))',
    'report(cast(generate Incantation(finishDecimal(p,negative),100,50)))');
const sample = readFileSync('examples/system/decimal.txt');
assert.equal(run(entry,sample,libs),'value=-42 width=3');
assert.equal(run(combined,Buffer.from('007'),[...libs].reverse()),'value=70 width=2');
assert.equal(run(combined,Buffer.from('bad'),libs),'invalid');
fault('Overflow',() => run(combined,Buffer.from('214748365'),libs));
fault('DuplicateModule',() => run(entry,sample,[...libs,libs[0]]));
fault('DuplicateImport',() => run(entry.replace('access signed.parseByte',
  'access signed.parseByte access signed.parseByte'),sample,libs));
for (const [raw,expected] of [
  ['0','value=0 width=1'], ['-000','value=0 width=1'],
  ['00042','value=42 width=2'], ['-00042','value=-42 width=3'],
  ['2147483647','value=2147483647 width=10'],
  ['-2147483648','value=-2147483648 width=11'],
  ['0'.repeat(256),'value=0 width=1'],
  ['-'+'0'.repeat(245)+'2147483648','value=-2147483648 width=11'],
]) assert.equal(report(raw),expected);
for (const bad of ['', '-', '+1', '--1', '1-2', ' 1', '1\n', '1.5', [49,0,50], [255],
  'x'+'9'.repeat(255), '2147483648x', '-214748364x9'])
  assert.equal(report(bad),'invalid');
for (const raw of ['2147483648','-2147483649','2147483649x','2147483650','-2147483650'])
  fault('Overflow',() => report(raw));
fault('InputLimit',() => report('0'.repeat(257)));
fault('UnsupportedModules',() => parseScalar(entry));

const call = expr => run('program import signed.decimalByte return '+expr,undefined,libs);
for (const [x,text] of [[0,'0'],[9,'9'],[10,'10'],[-10,'-10'],[10001,'10001'],
  [2147483647,'2147483647'],[-2147483648,'-2147483648']]) {
  for (let i = 0; i < text.length; i++)
    assert.equal(call('decimalByte('+x+','+i+')'),text.charCodeAt(i));
  for (const i of [-2147483648,-1,text.length,2147483647])
    assert.equal(call('decimalByte('+x+','+i+')'),-1);
}
console.log('Signed decimal checks passed');
