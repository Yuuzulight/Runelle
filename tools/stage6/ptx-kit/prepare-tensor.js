'use strict';
const assert=require('node:assert/strict');
const {readFileSync,writeFileSync}=require('node:fs');
const {join}=require('node:path');
const {createHash}=require('node:crypto');
assert([2,3].includes(process.argv.length));
function pinned(ext,hash) {
  const bytes=readFileSync(join(__dirname,'tensor.'+ext));
  assert.equal(createHash('sha256').update(bytes).digest('hex'),hash);
  return bytes.toString('ascii');
}
pinned('runelle','cedcbfec733e20e9836e7732017e1d02dd612b12e623ad6b6091f6968e6185b7');
const ptx=pinned('ptx','473ff891fd27e9b129e66573f16e70e52b387547e67eb24589051a6b66e859b5');
const {input,expected}=require('./tensor')(process.argv[2]);
writeFileSync('fixture.h',[
  'static const char kernel[] = '+JSON.stringify(ptx)+';',
  'static const uint64_t inputs[] = {'+input.flat().join(',\n')+'};',
  'static const uint64_t expected[] = {'+expected.flat().join(',\n')+'};',''
].join('\n'),{flag:'wx'});
