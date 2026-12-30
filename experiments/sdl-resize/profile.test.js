'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { cases, bad } = require('./fixtures');
const { decode, record, reference } = require('./profile');

test('resize trace covers every pixel, resets the viewport and ends with one close', () => {
  for (const bytes of cases) {
    const trace = record(bytes);
    const image = reference(bytes, trace);
    const events = decode(bytes);
    assert.equal(events.at(-1).type, 'close');
    let p = 0;
    for (const {seq:i,payload:{width:w,height:h}} of events.slice(0,-1)) {
      for (let y=0; y<h; y++) for (let x=0; x<w; x++) {
        const rgb = y === h-1 ? [70,80,90+i] : 2*x+1 >= w ? [40,50+i,60] : [10+i,20,30];
        assert.equal(image.readUInt32BE(p), rgb[0]*16777216 + rgb[1]*65536 + rgb[2]*256 + 255);
        p += 4;
      }
    }
    assert.equal(p, image.length);
    assert.ok(p <= 98304);
  }
});

test('reject malformed order, missing close and excess per-frame or total allocation', () => {
  for (const input of bad) assert.throws(() => record(input), /Packet|EventOrder|MissingClose|UnexpectedEvent|Dimensions|PixelLimit/);
  assert.throws(() => record(bad[6]), /PixelLimit/);
});

test('bind replay to sequence, dimensions, initial state, limits and command hashes', () => {
  const bytes = cases[1];
  for (const mutate of [
    t => t.frames[1].events[0].seq++,
    t => t.frames[0].events[0].payload.width++,
    t => t.initialState = {},
    t => t.limits.maxEvents++,
    t => t.frames[3].commandsHash = '',
    t => t.frames[4].stateHash = '',
  ]) {
    const trace = record(bytes);
    mutate(trace);
    assert.throws(() => reference(bytes, trace), /InputMismatch|ReplayMismatch/);
  }
});

test('opt-in CLI requires both flags and refuses extra arguments before any SDL work', () => {
  const video = '--allow-dummy-video', events = '--allow-synthetic-events';
  for (const args of [[], [events], [video], [video,events,'extra']]) {
    const r = spawnSync(process.execPath, [path.join(__dirname,'qualify.js'), ...args],
      {encoding:'utf8',timeout:5000});
    assert.equal(r.status, 1);
    assert.match(r.stderr, /Requires dummy video and synthetic events/);
    assert.equal(r.stdout, '');
  }
});
