'use strict';
const assert=require('node:assert/strict');
const {readFileSync,writeFileSync}=require('node:fs');
const {join}=require('node:path');
const {createHash}=require('node:crypto');
assert([2,3].includes(process.argv.length));
function pinned(ext,hash) {
  const bytes=readFileSync(join(__dirname,'matrix.'+ext));
  assert.equal(createHash('sha256').update(bytes).digest('hex'),hash);
  return bytes.toString('ascii');
}
pinned('runelle','387ac7dd4fd258dfc7656e84dda2d33a8d7fd21abdd0fd86df757b645a47c6c0');
const ptx=pinned('ptx','4131247af358c20d3dce2bff928070ab0459e4fe5c08d2a7b514e5f3cb5afe98');
const {input,expected}=require('./matrix')(process.argv[2]);
writeFileSync('fixture.h',[
  '#define MATRIX_CASE 1',
  'static const char kernel[] = '+JSON.stringify(ptx)+';',
  'static const uint64_t inputs[] = {'+input.flat().join(',\n')+'};',
  'static const uint64_t expected[] = {'+expected.flat().join(',\n')+'};',''
].join('\n'),{flag:'wx'});
