'use strict';
const assert=require('node:assert/strict');
const {readFileSync,writeFileSync}=require('node:fs');
const {join}=require('node:path');
const {createHash}=require('node:crypto');
assert([2,3].includes(process.argv.length));
function pinned(ext,hash) {
  const bytes=readFileSync(join(__dirname,'gather.'+ext));
  assert.equal(createHash('sha256').update(bytes).digest('hex'),hash);
  return bytes.toString('ascii');
}
pinned('runelle','e8e100e0d8711d8388b66a0423d47c90d061e6e955c0e27069e65fca08880be6');
const ptx=pinned('ptx','235b70c79ec49891aa28b7a631fbc00d0484f32ae37661394f1354a11d277ab9');
const {input,expected}=require('./gather')(process.argv[2]);
writeFileSync('fixture.h',[
  'static const char kernel[] = '+JSON.stringify(ptx)+';',
  'static const uint64_t inputs[] = {'+input.flat().join(',\n')+'};',
  'static const uint64_t expected[] = {'+expected.flat().join(',\n')+'};',''
].join('\n'),{flag:'wx'});
