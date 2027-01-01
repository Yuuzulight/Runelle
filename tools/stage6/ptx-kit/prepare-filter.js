'use strict';
const assert=require('node:assert/strict');
const {readFileSync,writeFileSync}=require('node:fs');
const {join}=require('node:path');
const {createHash}=require('node:crypto');
assert([2,3].includes(process.argv.length));
function pinned(ext,hash) {
  const bytes=readFileSync(join(__dirname,'filter.'+ext));
  assert.equal(createHash('sha256').update(bytes).digest('hex'),hash);
  return bytes.toString('ascii');
}
pinned('runelle','e9952c57909aa1ae7ad28e61863c12570fbd92c4b0f1951ddce44dddd822e835');
const ptx=pinned('ptx','282f9302f9d62301b63e26702c065dfd1273798d04ad0dde66515a2911cc9ea3');
const {input,expected}=require('./filter')(process.argv[2]);
writeFileSync('fixture.h',[
  'static const char kernel[] = '+JSON.stringify(ptx)+';',
  'static const uint64_t inputs[] = {'+input.flat().join(',\n')+'};',
  'static const uint64_t expected[] = {'+expected.flat().join(',\n')+'};',''
].join('\n'),{flag:'wx'});
