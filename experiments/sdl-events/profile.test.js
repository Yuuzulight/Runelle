'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { decode, record, verify } = require('./profile');
const full = Buffer.from([0,1,1,1,2,1,3,2,4,2,5,2,6,2,7,3]);

test('full queue preserves even a clamped action and stops at close', () => {
  const {trace,frames} = record(full);
  assert.equal(frames.length,8);
  assert.deepEqual(frames.map(f => f.state.x),[1,0,0,1,2,3,4,4]);
  assert.equal(frames[1].stateHash,frames[2].stateHash);
  assert.equal(frames[1].commandsHash,frames[2].commandsHash);
  assert.equal(frames.at(-1).state.closed,true);
  assert.deepEqual(frames.at(-1).commands,[]);
  assert.deepEqual(verify(trace,decode(full)).frames,frames);
  trace.frames[2].events[0].seq = 1;
  assert.throws(() => verify(trace,decode(full)),/EventOrder/);
});

test('reject unknown, missing, duplicated, excessive and post-close actions in order', () => {
  for (const [bytes,reason] of [
    [[],/EventLimit/],[[0],/EventPacket/],[[0,1],/MissingClose/],
    [[0,0,1,3],/UnknownAction/],[[0,255,1,3],/UnknownAction/],
    [[0,3,1,3],/AfterClose/],[[0,3,9,4],/AfterClose/],
    [[1,4],/EventOrder/],[[0,1,0,3],/EventOrder/],
    [[...full,8,3],/EventPacket/],
  ]) assert.throws(() => record(Buffer.from(bytes)),reason);
});

test('close-only session and repeated sessions start from isolated state', () => {
  const first = record(Buffer.of(0,3));
  assert.deepEqual(first.frames[0].state,{x:2,closed:true});
  assert.deepEqual(first.frames[0].commands,[]);
  record(full);
  assert.deepEqual(record(Buffer.of(0,3)),first);
});

test('bind the original events and queue profile before verifying replay hashes', () => {
  for (const [mutate,reason] of [
    [t => { t.initialState.x=0; },/ProfileMismatch/],
    [t => { t.overflow='drop_oldest'; },/ProfileMismatch/],
    [t => { t.limits.maxEvents=9; },/ProfileMismatch/],
    [t => t.frames[0].events.push({}),/EventBatch/],
    [t => { t.frames[0].events[0].type='right'; },/InputMismatch/],
    [t => { t.frames[0].events[0].type='unknown'; },/UnknownAction/],
    [t => { t.frames[0].events[0].payload=1; },/UnknownAction/],
    [t => { t.frames[7].stateHash=''; },/ReplayMismatch/],
    [t => { t.frames[7].commandsHash=''; },/ReplayMismatch/],
    [t => { t.frames[7].commandCount=1; },/ReplayMismatch/],
  ]) {
    const {trace} = record(full);
    mutate(trace);
    assert.throws(() => verify(trace,decode(full)),reason);
  }
});
