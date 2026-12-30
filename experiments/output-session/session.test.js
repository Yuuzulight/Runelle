'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { openOutput } = require('./session');
const { fixture, config, encodeReplay } = require('../sdl-audio/profile');
const { createApp } = require('../../runtime/app');
const { record, scene, capacity, handlers } = require('../sdl-dummy/fixtures');
const video = require('../sdl-dummy/profile');
const both = {allowDummyVideo:true,allowDummyAudio:true};
const draw = {allowDummyVideo:true}, play = {allowDummyAudio:true};

function track(grant=both, overrides={}) {
  const log = [], packets = [];
  const session = openOutput(grant,Object.fromEntries(['video','audio','close'].map(key =>
    [key,packet => {
      log.push(key);
      if (packet) packets.push(packet);
      return overrides[key] ? overrides[key](packet) : true;
    }])));
  return {session,log,packets};
}

test('grants are independent, explicit and fixed when the session opens', () => {
  for (const value of [null,{},Object.create(both),{allowDummyVideo:1},
    {get allowDummyAudio(){ throw Error('getter'); }},new Proxy(both,{})])
    assert.throws(() => track(value),/OutputDenied/);
  assert.throws(() => openOutput(both,{close(){},video(){}}),/MissingAdapter/);
  const grant = {...draw};
  const v = track(grant);
  grant.allowDummyAudio = true;
  assert.equal(v.session.writer,undefined);
  v.session.submit(record(scene).trace);
  assert.deepEqual(v.log,['video','close']);
  const a = track(play);
  a.session.submit(undefined,fixture(3,a.session.writer));
  assert.deepEqual(a.log,['audio','close']);
  for (const mode of [draw,play]) {
    const {session,log} = track(mode);
    assert.throws(() => session.submit(record(scene).trace,fixture(3)),/GrantMismatch/);
    assert.deepEqual(log,['close']);
  }
});

test('mixed batches match standalone encodings, clear both loans and close once', () => {
  for (const batches of [scene,capacity]) {
    const v = record(batches).trace;
    const {session,log,packets} = track(both,{
      video(p) {
        assert.deepEqual(p,video.encodeReplay(v,handlers));
        session.close();
        assert.throws(() => session.submit(v,a),/OutputClosed/);
        return true;
      },
      audio(p) { assert.deepEqual(p,encodeReplay(a)); return true; },
    });
    const a = fixture(batches.length,session.writer);
    session.submit(v,a);
    session.close();
    assert.throws(() => session.submit(v,a),/OutputClosed/);
    assert.deepEqual(log,['video','audio','close']);
    for (const p of packets) assert.deepEqual(p,Buffer.alloc(p.length));
  }
});

test('late replay or ordering errors refuse both outputs', () => {
  for (const [mutate,reason] of [
    [(v,a) => { a.frames[2].stateHash = ''; },/ReplayMismatch/],
    [(v,a) => { a.frames[2].events[0].seq = 0; },/InvalidEvent/],
    [(v,a) => a.frames.pop(),/FrameMismatch/],
    [v => { v.frames[2].commandsHash = ''; },/ReplayMismatch/],
    [v => { v.frames[2].events[0].seq = 1; },/VideoOrder/],
  ]) {
    const {session,log} = track();
    const v = record(scene).trace, a = fixture(3,session.writer);
    mutate(v,a);
    assert.throws(() => session.submit(v,a),reason);
    session.close();
    assert.deepEqual(log,['close']);
  }
});

test('valid replay with PCM outside the native fixture set refuses before video', () => {
  const {session,log} = track();
  const app = createApp(config);
  app.dispatch({type:'block',payload:Array(128).fill(0)});
  session.writer.pcm(0,app.stepFrame().state);
  assert.throws(() => session.submit(record([[]]).trace,app.exportTrace()),/UnsupportedPCM/);
  assert.deepEqual(log,['close']);
});

test('partial failure never retries or hides the first error behind cleanup', () => {
  for (const stage of ['video','audio','close']) {
    const original = Error(stage);
    const {session,log,packets} = track(both,{
      close(){ throw Error('cleanup'); },
      [stage](){ throw original; },
    });
    const a = fixture(3,session.writer);
    for (let i=0;i<2;i++)
      assert.throws(() => session.submit(record(scene).trace,a),e => e===original);
    session.close();
    assert.deepEqual(log,stage==='video' ? ['video','close'] : ['video','audio','close']);
    for (const p of packets) assert.deepEqual(p,Buffer.alloc(p.length));
  }
  for (const stage of ['video','audio']) {
    const {session,log} = track(both,{[stage]:() => false});
    const a = fixture(3,session.writer);
    assert.throws(() => session.submit(record(scene).trace,a),/Refused/);
    assert.deepEqual(log,stage==='video' ? ['video','close'] : ['video','audio','close']);
  }
});

test('first writer failure and early abort release without any output', () => {
  const {session,log} = track(both,{close(){throw Error('cleanup');}});
  assert.throws(() => session.writer.pcm(1,[]),/FrameOrder/);
  assert.throws(() => session.submit(),/FrameOrder/);
  session.close();
  assert.deepEqual(log,['close']);
  const aborted = track();
  fixture(3,aborted.session.writer);
  aborted.session.close();
  aborted.session.close();
  assert.throws(() => aborted.session.writer.pcm(3,[]),/OutputClosed/);
  assert.deepEqual(aborted.log,['close']);
});
