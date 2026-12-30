'use strict';
// Only the pinned, generated corpus can reach execution. No files or
// program text from the caller, no runtime input or tool overrides.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {join} = require('node:path');
const {spawnSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const {graphs16} = require('../module-graph/graphs');
const {run} = require('../../../runelle/pure');
const {compileModule16} = require('./source');
const {expectedImage,exact} = require('./image-check');
const {buildModule16Image,buildImage} = require('./image');

const target = 'linux-x64';
assert.equal(process.platform+'-'+process.arch,target);
assert.deepEqual(process.argv.slice(2),['--linux-x64']);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const cases = [...graphs16()];
assert.equal(cases.length,33);
const sample = cases[0];
assert.throws(() => buildImage(sample.entry,target),e => e.detail?.code==='UnsupportedModules');
assert.throws(() => buildModule16Image(sample.entry,[],target),/Invalid module sources/);
assert.throws(() => buildModule16Image(sample.entry,sample.libs,'windows-x64'),/Requires Linux/);
assert.throws(() => buildModule16Image(sample.entry,sample.libs,target,true),/Invalid compiler options/);
assert.throws(() => buildModule16Image(sample.entry,sample.libs.slice(1),target),
  e => e.detail?.code==='MissingModule' && e.detail.reference==='Seed.seed');
assert.throws(() => buildModule16Image('program input Bytes import Left.west import Right.east return sub(west(),east())',
  sample.libs,target),e => e.detail?.code==='UnsupportedBytes');

// Pin the ordered object and independent image expectations from #350
// before building any executable. The reference model counts expressions.
const rows = cases.map(({name,entry,libs,want,cost}) => {
  const {object,type} = compileModule16(entry,libs,target);
  const expected = expectedImage(object.subarray(496));
  assert.equal(type,typeof want==='boolean'?'Bool':'Int');
  const tags = {Overflow:2147483648n,Division:2147483649n,Limit:2147483650n};
  if (typeof want==='string')
    assert.throws(() => run(entry,undefined,libs),e => e.detail?.code===want);
  else assert.equal(run(entry,undefined,libs),want);
  const word = typeof want==='string'?tags[want]:BigInt(want);
  const remaining = Math.max(0,10000-cost);
  const record = Buffer.alloc(32);
  for (const offset of [0,16]) {
    record.writeBigInt64LE(word,offset);
    record.writeBigUInt64LE(BigInt(remaining),offset+8);
  }
  const pin = [name,type,want,cost,hash(object),hash(expected)];
  return {entry,libs,expected,record,pin,remaining};
});
const digest = hash(JSON.stringify(rows.map(row => row.pin)));
assert.equal(digest,'51c4b0217360a61db471ea6c977a27ff19cc1dd8d13bd05854dc913efd8a78b6');

const cwd = fs.mkdtempSync('/tmp/runelle-module-image-');
function replay(image,expected,record) {
  const file = join(cwd,'program');
  fs.writeFileSync(file,image,{flag:'wx',mode:0o500});
  const fd = fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try {
    fs.unlinkSync(file);
    exact(fs.readFileSync(fd),expected);
    assert.deepEqual(fs.readdirSync(cwd),[]);
    const child = spawnSync('/proc/self/fd/3',[],{
      cwd,env:{},stdio:['ignore','pipe','pipe',fd],
      timeout:5000,killSignal:'SIGKILL',maxBuffer:4096,
    });
    assert.ifError(child.error);
    assert.equal(child.signal,null);
    assert.equal(child.status,0);
    assert.equal(child.stderr.length,0);
    assert.deepEqual(child.stdout,record);
    assert.deepEqual(fs.readdirSync(cwd),[]);
  } finally {
    fs.closeSync(fd);
  }
}
try {
  for (const {entry,libs,expected,record,pin,remaining} of rows) {
    const [name,type,want,,,sha] = pin;
    const first = buildModule16Image(entry,libs,target);
    assert.equal(first.type,type);
    exact(first.image,expected);
    const second = buildModule16Image(entry,[...libs].reverse(),target);
    assert.deepEqual(second,first);
    replay(second.image,expected,record);
    console.log(name,type,want,remaining,'left',expected.length,'bytes',sha);
  }
  console.log('33 static programs, 66 matching builds, 66 observations',digest);
} finally {
  fs.rmSync(cwd,{recursive:true,force:true});
}
