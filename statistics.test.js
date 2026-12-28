'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { run } = require('./runelle/pure');
const read = file => fs.readFileSync(file,'utf8');
const entry = read('examples/statistics/digits.runelle');
const ascii = read('stdlib/ascii.runelle');
const bounds = read('stdlib/bounds.runelle');
const libraries = [ascii,bounds];

// Literal expectations independent of the classification and aggregation code.
for (const [input,expected] of [
  [Buffer.alloc(0),'bytes=0 digits=0 digitSum=0'],
  [fs.readFileSync('examples/statistics/sample.txt'),'bytes=10 digits=4 digitSum=12'],
  [Buffer.from([47,48,57,58]),'bytes=4 digits=2 digitSum=9'],
  [Buffer.from([255,0,192,175,128]),'bytes=5 digits=0 digitSum=0'],
  [Buffer.from([255,49,0,57,128]),'bytes=5 digits=2 digitSum=10'],
  [Buffer.alloc(15,50),'bytes=15 digits=15 digitSum=30'],
  [Buffer.alloc(16,51),'bytes=16 digits=16 digitSum=48'],
  [Buffer.from('...............78'),'bytes=17 digits=2 digitSum=15'],
  // One digit, two digits, three digits, then a partial fourth batch.
  [Buffer.from('1...............'+'..............24'+'....359.........'+'08'),
    'bytes=50 digits=8 digitSum=32'],
  [Buffer.alloc(255,57),'bytes=255 digits=255 digitSum=2295'],
  [Buffer.alloc(256,57),'bytes=256 digits=256 digitSum=2304'],
  [Buffer.alloc(256,255),'bytes=256 digits=0 digitSum=0'],
]) {
  assert.equal(run(entry,input,libraries),expected);
  assert.equal(run(entry,input,[bounds,ascii]),expected);
}
for (const [input,libs,code] of [
  [undefined,libraries,'MissingInput'],
  ['123',libraries,'InputType'],
  [Buffer.alloc(257),libraries,'InputLimit'],
  [Buffer.alloc(0),[ascii],'MissingModule'],
  [Buffer.alloc(0),[bounds],'MissingModule'],
]) assert.throws(() => run(entry,input,libs),e => e.detail?.code === code);
for (const target of [require('./runelle/verify').verify,require('./runelle/replay').replay,
  require('./compiler/pure').emitPure])
  assert.throws(() => target(entry),e => e.detail?.code === 'UnsupportedModules');
console.log('Input statistics checks passed');
