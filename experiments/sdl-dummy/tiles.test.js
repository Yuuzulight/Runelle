'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { recordTiles, layers } = require('./tiles');
const { scene, capacity } = require('./fixtures');
const { encodeTiles } = require('./profile');
const { openOutput } = require('../output-session/session');
const { fixture } = require('../sdl-audio/profile');

test('RDV2 preserves row-major RGBA, transparency and serialized replay', () => {
  const layer = {rects:[],tile:{x:62,y:46,w:2,h:2,rgba:'ff0000ff00ff00000000ffff112233ff'}};
  const {trace} = recordTiles([layer]);
  layer.tile.rgba = '';
  const packet = encodeTiles(trace);
  assert.equal(packet.toString('hex'),'5244563201003e2e0202ff0000ff00ff00000000ffff112233ff');
  assert.deepEqual(encodeTiles(JSON.parse(JSON.stringify(trace))),packet);
  assert.equal(encodeTiles(recordTiles(layers(capacity,true)).trace).length,10029);
});

test('reject tile bounds, malformed byte count, partial alpha and mixed profiles', () => {
  const {trace} = recordTiles(layers(scene));
  const tile = trace.frames[1].events[0].payload.tile;
  for (const change of [{x:-1},{y:48},{x:64},{w:0},{h:17},{w:1.5},{x:Number.MAX_SAFE_INTEGER}])
    assert.throws(() => recordTiles([{rects:[],tile:{...tile,...change}}]),/TileBounds/);
  for (const rgba of ['','000000','1234567890','gg0000ff','FF0000FF',null])
    assert.throws(() => recordTiles([{rects:[],tile:{...tile,rgba}}]),/TileBytes/);
  tile.rgba = '12345680';
  assert.throws(() => encodeTiles(trace),/TileAlpha/);
  trace.frames[1].events[0].type = 'draw';
  assert.throws(() => encodeTiles(trace),/VideoOrder/);
});

test('last tile tampering and capability failures suppress both outputs', () => {
  for (const grant of [{allowDummyAudio:true},{allowDummyAudio:true,allowDummyVideo:true}]) {
    const calls = [];
    const session = openOutput(grant,{
      video() { calls.push('video'); return true; },
      audio() { calls.push('audio'); return true; },
      close() { calls.push('close'); throw Error('cleanup'); },
    });
    const {trace} = recordTiles(layers(scene));
    const tile = trace.frames[2].events[0].payload.tile;
    tile.rgba = 'ff' + tile.rgba.slice(2);
    const audio = fixture(3,session.writer);
    for (let i=0;i<2;i++) assert.throws(() => session.submit(trace,audio),
      grant.allowDummyVideo ? /ReplayMismatch/ : /VideoGrantMismatch/);
    session.close();
    assert.deepEqual(calls,['close']);
  }
});

test('failed tile submission clears borrowed bytes and suppresses audio', () => {
  let borrowed, closes = 0;
  const session = openOutput({allowDummyVideo:true,allowDummyAudio:true},{
    video(p) { borrowed = p; return false; },
    audio() { assert.fail('unexpected audio'); },
    close() { closes++; },
  });
  const {trace} = recordTiles(layers(capacity,true));
  const audio = fixture(8,session.writer);
  assert.throws(() => session.submit(trace,audio),/VideoRefused/);
  session.close();
  assert.deepEqual(borrowed,Buffer.alloc(10029));
  assert.equal(closes,1);
});
