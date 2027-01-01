'use strict';
const assert=require('node:assert/strict');
const {readFileSync,writeFileSync}=require('node:fs');
const {join}=require('node:path');
const {createHash}=require('node:crypto');
assert([2,3].includes(process.argv.length));
function pinned(ext,hash) {
  const bytes=readFileSync(join(__dirname,'window.'+ext));
  assert.equal(createHash('sha256').update(bytes).digest('hex'),hash);
  return bytes.toString('ascii');
}
pinned('runelle','182e8d2743fef1f9be3a681b2efcafbbc72d990f32415d2267e00b99ac84d8c4');
const ptx=pinned('ptx','55c3ff4f829108dafea0d06a7ee06ad3e4ce374c0558d244348b5c13de1a197b');
const {input,expected}=require('./window')(process.argv[2]);
writeFileSync('fixture.h',[
  '#define WINDOW_CASE 1',
  'static const char kernel[] = '+JSON.stringify(ptx)+';',
  'static const uint64_t inputs[] = {'+input.flat().join(',\n')+'};',
  'static const uint64_t expected[] = {'+expected.flat().join(',\n')+'};',''
].join('\n'),{flag:'wx'});
