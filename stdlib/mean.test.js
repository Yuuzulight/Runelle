'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { run } = require('../runelle/pure');

const read = name => fs.readFileSync(path.join(__dirname,name + '.runelle'),'utf8');
const example = read('examples/mean');
const libs = [read('mean'),read('scalar')];
const call = (total,count,fallback) => run(
  'program import mean.roundedMeanOr return roundedMeanOr(' +
    [total,count,fallback].join(',') + ')', undefined, libs);

// Wide reference: compare the two neighboring signed integers by distance
// to the exact rational, starting from the lower one even for negative totals.
function oracle(total,count) {
  const n = BigInt(total), d = BigInt(count);
  const lo = n < 0n ? (n - d + 1n) / d : n / d;
  const mid = (2n * lo + 1n) * d;
  if (2n * n === mid) return Number(lo % 2n === 0n ? lo : lo + 1n);
  return Number(2n * n < mid ? lo : lo + 1n);
}

test('rounded mean chooses the even neighbor on positive and negative ties', () => {
  for (const [total,count,result] of [
    [0,3,0],[1,2,0],[3,2,2],[5,2,2],[7,2,4],
    [-1,2,0],[-3,2,-2],[-5,2,-2],[-7,2,-4],
    [4,3,1],[5,3,2],[-4,3,-1],[-5,3,-2],
  ]) assert.equal(call(total,count,99),result);
});

test('rounded mean covers Int extremes and distances too large to double', () => {
  const min = -2147483648, max = 2147483647;
  for (const count of [1,2,3,4,7,16,127,255,256,65535,1073741824,max-1,max]) {
    const half = Math.floor(count/2);
    for (const total of [min,min+1,-count,-half-1,-half,0,half,half+1,count,max-1,max]) {
      assert.equal(call(total,count,42),oracle(total,count),total + '/' + count);
    }
  }
});

test('nonpositive counts use the fallback after checked arguments evaluate', () => {
  for (const count of [-2147483648,-1,0]) {
    assert.equal(call(-2147483648,count,2147483647),2147483647);
    assert.equal(call(123,count,-129),-129);
  }
  const fault = code => e => e.detail?.code === code;
  assert.throws(() => call('add(2147483647,1)',0,'div(1,0)'),fault('Overflow'));
  assert.throws(() => call(9,3,'div(1,0)'),fault('Division'));
  assert.throws(() => call(1,true,0),fault('Type'));
  assert.throws(() => run(example,Buffer.alloc(0),[libs[0]]),fault('MissingModule'));
});

test('signed byte mean covers all lengths, all byte values and the input cap', () => {
  for (let size = 0; size <= 256; size++) {
    const bytes = Buffer.from(Array.from({length:size}, (_,i) => (i*73+size) & 255));
    const sum = Array.from(bytes.keys()).reduce((total,i) => total + bytes.readInt8(i),0);
    assert.equal(run(example,bytes,libs),size ? oracle(sum,size) : -129);
  }
  for (const [bytes,expected] of [
    [Buffer.alloc(256,128),-128],[Buffer.alloc(256,127),127],
    [Buffer.from([254,255]),-2],[Buffer.from([255,0]),0],[Buffer.from([2,3]),2],
  ]) {
    assert.equal(run(example,bytes,libs),expected);
    assert.equal(run(example,bytes,[...libs].reverse()),expected);
  }
  assert.throws(() => run(example,Buffer.alloc(257),libs),e => e.detail?.code === 'InputLimit');
});
