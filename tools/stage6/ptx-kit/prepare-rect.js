'use strict';
const assert=require('node:assert/strict');
const {readFileSync,writeFileSync}=require('node:fs');
const {join}=require('node:path');
const {createHash}=require('node:crypto');
assert([2,3].includes(process.argv.length));
function pinned(ext,hash) {
  const bytes=readFileSync(join(__dirname,'rect.'+ext));
  assert.equal(createHash('sha256').update(bytes).digest('hex'),hash);
  return bytes.toString('ascii');
}
pinned('runelle','a263de2055b24a3f660abf8100468a5feb6755c7e9cd92b7129a7b5c383adec1');
const ptx=pinned('ptx','74429024d869fd253de3865d7f7765af6c4cc1f2169710b8dff9118296ee6d58');
const {input,expected}=require('./rect')(process.argv[2]);
writeFileSync('fixture.h',[
  '#define RECT_CASE 1',
  'static const char kernel[] = '+JSON.stringify(ptx)+';',
  'static const uint64_t inputs[] = {'+input.flat().join(',\n')+'};',
  'static const uint64_t expected[] = {'+expected.flat().join(',\n')+'};',''
].join('\n'),{flag:'wx'});
