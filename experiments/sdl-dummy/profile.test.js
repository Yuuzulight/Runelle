'use strict';
// Offline by default. No subprocess, system graphics library or device.
const assert = require('node:assert/strict');
const test = require('node:test');
const { createApp } = require('../../runtime/app');
const { encodeReplay } = require('./profile');
const { handlers, record, scene, capacity } = require('./fixtures');

test('serialized replay preserves order, edge pixels, blank frames and source hashes', () => {
  const {trace} = record(scene);
  const original = JSON.stringify(trace);
  const wire = encodeReplay(trace,handlers);
  assert.deepEqual(wire,Buffer.from([
    82,68,86,49,3,
    3,0,0,64,48,18,52,86,3,4,31,18,255,0,128,10,10,15,20,0,255,51,
    2,63,47,1,1,254,253,252,0,0,1,1,1,2,3,
    0,
  ]));
  wire.fill(0);
  assert.equal(encodeReplay(trace,handlers).toString('ascii',0,4),'RDV1');
  assert.equal(JSON.stringify(trace),original);
});

test('a mismatched final frame refuses the entire batch before output', () => {
  for (const [field,bad] of [['stateHash',''],['commandsHash',''],['frameIndex',0],['commandCount',2]]) {
    const {trace} = record(scene);
    trace.frames.at(-1)[field] = bad;
    assert.throws(() => encodeReplay(trace,handlers),e =>
      e.detail?.code === 'ReplayMismatch' && e.detail.field === field);
  }
});

test('profile bounds are narrower than app limits', () => {
  const encode = batches => encodeReplay(record(batches).trace,handlers);
  assert.equal(encode(capacity).length,1805);
  assert.throws(() => encode([]),/FrameLimit/);
  assert.throws(() => encode([...capacity,[]]),/FrameLimit/);
  assert.throws(() => encode([scene[0],[...capacity[0],capacity[0][0]]]),/RectangleLimit/);
  for (const rect of [[-1,0,2,2],[0,-1,2,2],[63,0,2,1],[0,47,1,2],
    [0,0,1,0],[0,0,0,1],[0,0,Number.MAX_SAFE_INTEGER,1]])
    assert.throws(() => encode([scene[0],[[...rect,'#abcdef']]]),/OutsideViewport/);
  for (const fill of ['red','#fff','#010203ff','#gg0000','123456'])
    assert.throws(() => encode([[[0,0,1,1,fill]]]),/InvalidColor/);
});

test('text, containers and exhausted app budgets cannot produce a packet', () => {
  const box = {x:0,y:0,width:1,height:1};
  for (const view of [
    (_,c) => c.text('t',box,'hello'),
    (_,c) => { c.beginContainer('root',box); c.endContainer('root'); },
  ]) {
    const config = {initialState:[],reducer:handlers.reducer,view};
    const app = createApp(config);
    app.stepFrame();
    assert.throws(() => encodeReplay(app.exportTrace(),config),/UnsupportedCommand/);
  }
  for (const [limit,code] of [['maxCommands','CommandLimit'],['maxFrameFuel','BudgetExceeded']]) {
    const {trace} = record(scene);
    trace.limits[limit] = 1;
    assert.throws(() => encodeReplay(trace,handlers),e => e.detail?.code === code);
  }
});
