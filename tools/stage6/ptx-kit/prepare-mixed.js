'use strict';
const assert=require('node:assert/strict');
const {readFileSync,writeFileSync}=require('node:fs');
const {join}=require('node:path');
const {createHash}=require('node:crypto');
assert([2,3].includes(process.argv.length));
function pinned(ext,hash) {
  const bytes=readFileSync(join(__dirname,'mixed.'+ext));
  assert.equal(createHash('sha256').update(bytes).digest('hex'),hash);
  return bytes.toString('ascii');
}
pinned('runelle','78f7ec00fc23ff305e586b1c0f126c2efc1b894fee339c78f7fecbcee27bd4b9');
const ptx=pinned('ptx','cc49a3b1dd145c61b140d89c81f5f8f0c5d0f5606135c6aa2f2f38858591aa93');
const {input,expected}=require('./mixed')(process.argv[2]);
writeFileSync('fixture.h',[
  'static const char kernel[] = '+JSON.stringify(ptx)+';',
  'static const uint64_t inputs[] = {'+input.flat().join(',\n')+'};',
  'static const uint64_t expected[] = {'+expected.flat().join(',\n')+'};',''
].join('\n'),{flag:'wx'});
