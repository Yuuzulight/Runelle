'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { openDummyAudio } = require('./commands');
const { fixture, encodeReplay } = require('./profile');

const grant = Object.freeze({allowDummyAudio:true});
function offline() {
  const calls = [];
  const session = openDummyAudio(grant,packet => {
    calls.push(Buffer.from(packet));
    return true;
  });
  return { ...session, calls };
}

test('dummy audio requires an explicit own grant and a host sink', () => {
  for (const denied of [null,{},true,{allowDummyVideo:true},{allowDummyAudio:1},
    new Proxy(grant,{}),Object.create(grant),{get allowDummyAudio() { throw Error('getter'); }}])
    assert.throws(() => openDummyAudio(denied,() => true),/AudioDenied/);
  assert.throws(() => openDummyAudio(grant),/MissingAdapter/);
  assert.deepEqual(Object.keys(offline().writer),['pcm']);
});

test('commands snapshot values and submit exactly once after replay', () => {
  const trace = fixture(1);
  const samples = [...trace.frames[0].events[0].payload];
  const session = offline();
  session.writer.pcm(0,samples);
  samples.fill(42);
  assert.equal(session.calls.length,0);
  session.submit(trace);
  session.close();
  session.close();
  assert.throws(() => session.writer.pcm(1,samples),/AudioClosed/);
  assert.throws(() => session.submit(trace),/AudioClosed/);
  assert.deepEqual(session.calls,[encodeReplay(trace)]);
});

test('invalid blocks poison the whole batch at the first fault', () => {
  const hole = Array(128).fill(0);
  delete hole[127];
  const getter = Array(128).fill(0);
  Object.defineProperty(getter,0,{get() { throw Error('getter'); }});
  for (const [samples,reason] of [[hole,/InvalidSample/],[getter,/InvalidSample/],
    [new Proxy([],{}),/BlockSize/],[Array(127),/BlockSize/],[Array(129),/BlockSize/],
    ...[-32769,32768,1.5,true,NaN,Infinity].map(v => [Array(128).fill(v),/InvalidSample/])]) {
    const session = offline();
    const trace = fixture(1,session.writer);
    let fault;
    assert.throws(() => session.writer.pcm(1,samples),e => {
      fault = e;
      return reason.test(e.message);
    });
    assert.throws(() => session.writer.pcm(5,[]),e => e === fault);
    assert.throws(() => session.submit(trace),e => e === fault);
    assert.equal(session.calls.length,0);
  }
});

test('check capacity before order and order before sample shape', () => {
  const full = offline();
  const trace = fixture(8,full.writer);
  assert.throws(() => full.writer.pcm(0,[]),/CommandLimit/);
  assert.throws(() => full.submit(trace),/CommandLimit/);
  assert.equal(full.calls.length,0);
  const empty = offline();
  assert.throws(() => empty.submit(trace),/EmptyAudio/);
  const wrong = offline();
  assert.throws(() => wrong.writer.pcm(1,[]),/FrameOrder/);
  const duplicate = offline();
  fixture(1,duplicate.writer);
  assert.throws(() => duplicate.writer.pcm(0,[]),/FrameOrder/);
});

test('live sample disagreement, missing commands and tampered replay never reach the sink', () => {
  const altered = offline();
  const trace = fixture(2);
  altered.writer.pcm(0,trace.frames[0].events[0].payload);
  altered.writer.pcm(1,Array(128).fill(0));
  assert.throws(() => altered.submit(trace),/AudioReplayMismatch/);
  const short = offline();
  fixture(1,short.writer);
  assert.throws(() => short.submit(trace),/AudioReplayMismatch/);
  const bad = offline();
  const original = fixture(8,bad.writer);
  original.frames[7].stateHash = '';
  assert.throws(() => bad.submit(original),/ReplayMismatch/);
  for (const session of [altered,short,bad]) assert.equal(session.calls.length,0);
});

test('abort, adapter failure and reentrant submit never duplicate output', () => {
  const aborted = offline();
  const saved = fixture(1,aborted.writer);
  aborted.close();
  assert.throws(() => aborted.submit(saved),/AudioClosed/);
  assert.equal(aborted.calls.length,0);
  for (const mode of ['success','throw','refuse']) {
    let borrowed, calls = 0;
    const session = openDummyAudio(grant,packet => {
      calls++;
      borrowed = packet;
      assert.deepEqual(packet,encodeReplay(trace));
      assert.throws(() => session.submit(trace),/AudioClosed/);
      if (mode === 'throw') throw Error('DummyFailure');
      return mode === 'success';
    });
    const trace = fixture(8,session.writer);
    if (mode === 'success') session.submit(trace);
    else assert.throws(() => session.submit(trace),mode === 'throw' ? /DummyFailure/ : /AdapterRefused/);
    assert.deepEqual(borrowed,Buffer.alloc(2061));
    assert.throws(() => session.submit(trace));
    assert.equal(calls,1);
  }
});
