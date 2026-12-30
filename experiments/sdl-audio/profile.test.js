'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../../runtime/app');
const { fixture, encodeReplay, config } = require('./profile');

function record(payload, type='block', seq=0) {
  const app = createApp(config);
  app.dispatch({type,payload,seq},{preserveSeq:true});
  app.stepFrame();
  return app.exportTrace();
}

test('replayed signed samples use little endian and preserve source order', () => {
  const input = fixture(8);
  const original = JSON.stringify(input);
  const packet = encodeReplay(input);
  assert.equal(packet.length,2061);
  assert.equal(packet.subarray(0,12).toString('hex'),'5244413108000080ff7f0000');
  for (const [index,frame] of input.frames.entries()) {
    const start = 5 + 257*index;
    assert.equal(packet[start],index);
    const block = Array.from({length:128},(_,i) => packet.readInt16LE(start+1+i*2));
    assert.deepEqual(block,frame.events[0].payload);
  }
  assert.equal(packet.readInt16LE(2059),31403);
  packet.fill(0);
  assert.equal(JSON.stringify(input),original);
  assert.deepEqual(encodeReplay(input),encodeReplay(fixture(8)));
});

test('invalid signed values, fractional values, type and block length fail closed', () => {
  for (const bad of [-32769,32768,0.5,null,true,'1']) {
    const samples = Array(128).fill(0);
    samples[127] = bad;
    assert.throws(() => encodeReplay(record(samples)),/InvalidSample/);
  }
  for (const bad of [0,[],Array(127).fill(0),Array(129).fill(0)])
    assert.throws(() => encodeReplay(record(bad)),/BlockSize/);
});

test('bound batch size, event identity and order before returning any bytes', () => {
  assert.throws(() => encodeReplay(fixture(0)),/FrameLimit/);
  const tooMany = fixture(8);
  tooMany.frames.push(tooMany.frames[0]);
  assert.throws(() => encodeReplay(tooMany),/FrameLimit/);
  const block = Array(128).fill(0);
  assert.throws(() => encodeReplay(record(block,'draw')),/InvalidEvent/);
  assert.throws(() => encodeReplay(record(block,'block',1)),/InvalidEvent/);
  const reversed = fixture(2);
  reversed.frames.reverse();
  assert.throws(() => encodeReplay(reversed),/ReplayMismatch/);
});

test('late payload, command count or hash changes prevent replay', () => {
  for (const change of [
    frame => { frame.events[0].payload[127] = 0; },
    frame => { frame.commandCount = 1; },
    frame => { frame.commandsHash = ''; },
  ]) {
    const trace = fixture(8);
    change(trace.frames.at(-1));
    assert.throws(() => encodeReplay(trace),/ReplayMismatch/);
  }
});
