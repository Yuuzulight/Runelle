'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { run } = require('../runelle/pure');

const read = file => fs.readFileSync(path.join(__dirname, file), 'utf8');
const libs = [read('chunks.runelle')];
const example = read('examples/chunks.runelle');
const call = (name, ...args) => run(
  'program import chunks.' + name + ' return ' + name + '(' + args.join(',') + ')',
  undefined, libs);

test('chunks partition the input with no gaps or empty trailing block', () => {
  for (const width of [1, 2, 3, 16, 31, 256]) {
    for (const size of [0, 1, width - 1, width, width + 1, 2 * width, 2 * width + 1]) {
      let index = 0;
      for (let start = 0; start < size; start += width) {
        assert.equal(call('chunkStart',size,width,index), start);
        assert.equal(call('chunkLength',size,width,index), Math.min(width, size - start));
        index++;
      }
      assert.equal(call('chunkCount',size,width), index);
      assert.equal(call('chunkStart',size,width,index), -1);
      assert.equal(call('chunkLength',size,width,index), -1);
    }
  }
});

test('chunks guard signed extremes before division, multiplication and subtraction', () => {
  const min = -2147483648, max = 2147483647;
  for (const size of [min, -1, 0, 1, max - 1, max]) {
    for (const width of [min, -1, 0, 1, 2, 16, max - 1, max]) {
      // Use unbounded arithmetic for a separate ceiling and end calculation.
      const n = BigInt(size), w = BigInt(width);
      const count = n < 0n || w <= 0n ? -1 : Number((n + w - 1n) / w);
      assert.equal(call('chunkCount',size,width), count);
      for (const index of new Set([min, -1, 0, 1, count - 1, count, max - 1, max])) {
        const start = BigInt(index) * w;
        const valid = index >= 0 && w > 0n && start < n;
        const end = start + w < n ? start + w : n;
        assert.equal(call('chunkStart',size,width,index), valid ? Number(start) : -1);
        assert.equal(call('chunkLength',size,width,index), valid ? Number(end - start) : -1);
      }
    }
  }
});

test('chunks preserve import visibility, type checks and eager argument faults', () => {
  const fault = code => e => e.detail?.code === code;
  assert.throws(() => run(example, Buffer.alloc(0)), fault('MissingModule'));
  assert.throws(() => call('remainingWidth',8,4,0), fault('PrivateExport'));
  assert.throws(() => call('chunkCount',8,true), fault('Type'));
  assert.throws(() => call('chunkStart',-1,0,'div(1,0)'), fault('Division'));
  assert.throws(() => call('chunkLength','add(2147483647,1)','div(1,0)',0), fault('Overflow'));
});

test('imported byte sum handles every input length through 256 within shared limits', () => {
  for (let size = 0; size <= 256; size++) {
    const input = Buffer.from(Array.from({length:size}, (_, i) => (i * 73 + size) & 255));
    assert.equal(run(example,input,libs), input.reduce((a,b) => a + b, 0));
  }
  const full = Buffer.alloc(256,255);
  for (let i = 0; i < 2; i++) assert.equal(run(example,full,libs), 65280);
  assert.throws(() => run(example,Buffer.alloc(257),libs), e => e.detail?.code === 'InputLimit');
});
