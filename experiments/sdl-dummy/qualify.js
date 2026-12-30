'use strict';
// No trace path, app callback, compiler, driver or device selector from CLI.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { encodeReplay, width, height } = require('./profile');
const { handlers, record, scene, capacity } = require('./fixtures');

function reference(frames) {
  // Original live commands in reverse paint order. No wire decoding here.
  const rgb = [];
  for (const frame of frames) {
    const commands = [...frame.commands].reverse();
    for (let y=0; y<height; y++) for (let x=0; x<width; x++) {
      const top = commands.find(({bounds:b}) =>
        x>=b.x && x<b.x+b.width && y>=b.y && y<b.y+b.height);
      const color = top ? parseInt(top.fill.slice(1),16) : 0;
      rgb.push(color>>>16,(color>>>8)&255,color&255);
    }
  }
  return Buffer.from(rgb);
}

function qualify() {
  if (process.argv.length !== 3 || process.argv[2] !== '--allow-dummy-video')
    throw Error('Requires --allow-dummy-video');
  if (process.platform !== 'linux' || process.arch !== 'x64') throw Error('Requires Linux x64');
  const cwd = fs.mkdtempSync('/tmp/runelle-sdl-');
  try {
    const exe = path.join(cwd,'dummy');
    const build = spawnSync('/usr/bin/cc',['-std=c11','-Wall','-Wextra','-Werror',
      path.join(__dirname,'dummy.c'),'-l:libSDL2-2.0.so.0','-o',exe],
      {cwd,env:{PATH:'/usr/bin:/bin',TMPDIR:cwd},timeout:15000});
    assert.equal(build.status,0,build.error?.message || build.stderr?.toString());
    function run(input,status,args=['--dummy-only']) {
      const r = spawnSync(exe,args,{cwd,input,env:{SDL_VIDEODRIVER:'dummy'},
        timeout:5000,killSignal:'SIGKILL',maxBuffer:8*width*height*3});
      assert.equal(r.status,status,r.error?.message || r.stderr?.toString());
      assert.equal(r.stderr.length,0);
      if (status) assert.equal(r.stdout.length,0);
      return r.stdout;
    }
    const packet = encodeReplay(record(scene).trace,handlers);
    run(packet,2,[]);
    run(packet,2,['--display']);
    for (const [pos,value] of [[0,0],[4,0],[4,9],[5,33],[6,1],[8,0],[9,49],[packet.length-1,1]]) {
      const damaged = Buffer.from(packet);
      damaged[pos] = value;
      run(damaged,3);
    }
    for (const invalid of [packet.subarray(0,4),packet.subarray(0,-1),
      Buffer.concat([packet,Buffer.of(0)]),Buffer.alloc(1806)]) run(invalid,3);
    for (const batches of [scene,capacity,scene]) {
      const {frames,trace} = record(batches);
      const actual = run(encodeReplay(trace,handlers),0);
      assert.deepEqual(actual,reference(frames));
    }
    console.log('SDL2 dummy video passed: 14 frames, 3 sessions, 14 refusals');
  } finally {
    fs.rmSync(cwd,{recursive:true,force:true});
  }
}
if (require.main === module) qualify();
