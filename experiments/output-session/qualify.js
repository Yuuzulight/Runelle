'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { openOutput } = require('./session');
const { fixture } = require('../sdl-audio/profile');
const { record, scene, capacity } = require('../sdl-dummy/fixtures');

const { recordTiles, layers } = require('../sdl-dummy/tiles');

function reference(frames) {
  const rgb = Buffer.alloc(frames.length*64*48*3);
  for (const {frameIndex,commands,state} of frames) {
    for (const {bounds:{x,y,width,height},fill} of commands) {
      const color = parseInt(fill.slice(1),16);
      for (let row=y; row<y+height; row++)
        for (let col=x; col<x+width; col++)
          rgb.writeUIntBE(color,((frameIndex*48+row)*64+col)*3,3);
    }
    if (state.tile) {
      const {x,y,w,h,rgba} = state.tile;
      for (let i=0; i<w*h; i++) {
        const pixel = parseInt(rgba.slice(i*8,i*8+8),16);
        if ((pixel & 255) === 0) continue;
        const offset = (frameIndex*48+y+Math.floor(i/w))*64+x+i%w;
        rgb.writeUIntBE(pixel>>>8,offset*3,3);
      }
    }
  }
  return rgb;
}

function run(grant, batches, tiled=false) {
  const n = batches.length;
  const live = grant.allowDummyVideo ? (tiled ? recordTiles(batches) : record(batches)) : undefined;
  let cwd, closes = 0;
  const order = [];
  function native(kind, input) {
    cwd ??= fs.mkdtempSync('/tmp/runelle-output-');
    const video = kind === 'video';
    const source = path.join(__dirname,video ? '../sdl-dummy' : '../sdl-audio','dummy.c');
    const exe = path.join(cwd,kind);
    const build = spawnSync('/usr/bin/cc',['-std=c11','-Wall','-Wextra','-Werror',
      source,'-l:libSDL2-2.0.so.0','-o',exe],
      {cwd,env:{PATH:'/usr/bin:/bin',TMPDIR:cwd},timeout:15000});
    assert.equal(build.status,0,build.error?.message || build.stderr?.toString());
    const result = spawnSync(exe,[video ? (tiled ? '--dummy-tiles' : '--dummy-only') : '--dummy-output-only'],{
      cwd,input,env:{SDL_VIDEODRIVER:'dummy',SDL_AUDIODRIVER:'dummy'},
      timeout:5000,killSignal:'SIGKILL',maxBuffer:73728,
    });
    assert.equal(result.status,0,result.error?.message || result.stderr?.toString());
    assert.equal(result.stderr.length,0);
    order.push(kind);
    return result.stdout;
  }
  const session = openOutput(grant,{
    video(packet) {
      assert.deepEqual(native('video',packet),reference(live.frames));
      return true;
    },
    audio(packet) {
      assert.equal(native('audio',packet).toString(),'queued=' + n*256 + ' remaining=0 closed\n');
      return true;
    },
    close() {
      closes++;
      if (cwd) fs.rmSync(cwd,{recursive:true,force:true});
    },
  });
  try {
    const trace = grant.allowDummyAudio ? fixture(n,session.writer) : undefined;
    session.submit(live?.trace,trace);
  } finally { session.close(); }
  assert.deepEqual(order,[...(live ? ['video'] : []),...(grant.allowDummyAudio ? ['audio'] : [])]);
  assert.equal(closes,1);
  console.log(n,tiled ? 'tile frames passed' : 'frames passed',order.join(' then '),'with one host cleanup');
}

if (require.main === module) {
  const flags = process.argv.slice(2);
  const allowDummyVideo = flags.includes('--allow-dummy-video');
  const allowDummyAudio = flags.includes('--allow-dummy-audio');
  if (!flags.length || flags.length !== Number(allowDummyVideo)+Number(allowDummyAudio))
    throw Error('Use --allow-dummy-video and/or --allow-dummy-audio once each');
  if (process.platform !== 'linux' || process.arch !== 'x64') throw Error('Requires Linux x64');
  const grant = {allowDummyVideo,allowDummyAudio};
  for (const frames of [scene,capacity]) run(grant,frames);
  if (allowDummyVideo) {
    run(grant,layers(scene),true);
    run(grant,layers(capacity,true),true);
  }
}
