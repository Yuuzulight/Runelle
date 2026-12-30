'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { run } = require('../runelle/pure');

const read = name => fs.readFileSync(path.join(__dirname, name + '.runelle'), 'utf8');
const windows = read('windows');
const example = read('examples/windows');
const libraries = [windows, read('scalar')];
const call = (name, ...args) => run(
  'program import windows.' + name + ' return ' + name + '(' + args.join(',') + ')',
  undefined, [windows]);

test('runtime width and stride select complete windows with overlaps, gaps or exact fits', () => {
  const prefix = 'program input Bytes import windows.';
  const args = 'sub(length(input()),3),byte(input(),0),byte(input(),1)';
  const count = prefix + 'windowCount return windowCount(' + args + ')';
  const start = prefix + 'windowStart return windowStart(' + args + ',byte(input(),2))';
  for (const [width,stride] of [[1,1],[4,2],[4,4],[3,7],[16,5],[255,255]]) {
    for (const size of [0,1,3,4,5,6,7,8,9,16,17,33,253]) {
      const input = Buffer.alloc(size + 3);
      input[0] = width;
      input[1] = stride;
      let index = 0;
      for (let offset = 0; offset + width <= size; offset += stride) {
        input[2] = index++;
        assert.equal(run(start,input,[windows]), offset);
      }
      input[2] = index;
      assert.equal(run(start,input,[windows]), -1);
      assert.equal(run(count,input,[windows]), index);
    }
  }
  for (const input of [Buffer.from([0,1,0]), Buffer.from([1,0,0])]) {
    assert.equal(run(count,input,[windows]), -1);
    assert.equal(run(start,input,[windows]), -1);
  }
});

test('checked extremes reject invalid geometry before division or multiplication', () => {
  const min = -2147483648, max = 2147483647;
  for (const [size,width,stride] of [
    [min,1,1],[-1,1,1],[max,min,1],[max,1,min],[max,0,1],[0,1,0],
    [0,max,max],[max-1,max,1],[max,max,max],[max,1,1],[max,1,2],
    [max,2,max],[max,1,max-1],[max,65536,65535],[max,max-1,1],
  ]) {
    const n = BigInt(size), w = BigInt(width), step = BigInt(stride);
    const valid = n >= 0n && w > 0n && step > 0n;
    // Count eligible starting positions using a wide ceiling division.
    const count = !valid ? -1 : w > n ? 0 : Number((n - w + step) / step);
    assert.equal(call('windowCount',size,width,stride), count);
    for (const index of new Set([min,-1,0,1,count-1,count,max-1,max])) {
      const offset = BigInt(index) * step;
      const fits = valid && index >= 0 && offset + w <= n;
      assert.equal(call('windowStart',size,width,stride,index), fits ? Number(offset) : -1);
    }
  }
});

test('window imports preserve type errors, input limits and first argument faults', () => {
  const fault = code => e => e.detail?.code === code;
  assert.throws(() => run(example,Buffer.alloc(4),[windows]), fault('MissingModule'));
  assert.throws(() => run(example,Buffer.alloc(257),libraries), fault('InputLimit'));
  assert.throws(() => call('windowStart',10,4,2,true), fault('Type'));
  assert.throws(() => call('windowStart',-1,0,0,'div(1,0)'), fault('Division'));
  assert.throws(() => call('windowCount','add(2147483647,1)','div(1,0)',0), fault('Overflow'));
});

test('peak sum scans aligned full windows for every legal input length', () => {
  for (let size = 0; size <= 256; size++) {
    const data = Buffer.from(Array.from({length:size}, (_,i) => (73*i + i*i + size) & 255));
    let best = -1;
    for (let start = 0; start + 4 <= size; start += 2) {
      best = Math.max(best, data.subarray(start,start+4).reduce((a,b) => a+b,0));
    }
    assert.equal(run(example,data,libraries), best);
  }
  // An unaligned peak and an incomplete high-valued tail must be ignored.
  assert.equal(run(example,Buffer.from([0,9,9,9,9,0]),libraries),27);
  assert.equal(run(example,Buffer.from([0,0,0,0,255]),libraries),0);
  assert.equal(run(example,Buffer.alloc(256),libraries),0);
  const full = Buffer.alloc(256,255);
  for (const order of [libraries,[...libraries].reverse(),libraries])
    assert.equal(run(example,full,order),1020);
});
