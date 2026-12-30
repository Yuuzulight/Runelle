'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { fixture, encodeReplay } = require('./profile');
const { openDummyAudio } = require('./commands');

function qualify() {
  const allowDummyAudio = process.argv.length === 3 && process.argv[2] === '--allow-dummy-audio';
  if (!allowDummyAudio)
    throw Error('Requires --allow-dummy-audio');
  if (process.platform !== 'linux' || process.arch !== 'x64') throw Error('Requires Linux x64');
  const sizes = [1,8,3,8];
  const cwd = fs.mkdtempSync('/tmp/runelle-audio-');
  try {
    const exe = path.join(cwd,'dummy');
    const build = spawnSync('/usr/bin/cc',['-std=c11','-Wall','-Wextra','-Werror',
      path.join(__dirname,'dummy.c'),'-l:libSDL2-2.0.so.0','-o',exe],
      {cwd,env:{PATH:'/usr/bin:/bin',TMPDIR:cwd},timeout:15000});
    assert.equal(build.status,0,build.error?.message || build.stderr?.toString());
    function run(input,status,args=['--dummy-output-only']) {
      const r = spawnSync(exe,args,{cwd,input,env:{SDL_AUDIODRIVER:'dummy'},
        timeout:5000,killSignal:'SIGKILL',maxBuffer:1024,encoding:'utf8'});
      assert.equal(r.status,status,r.error?.message || r.stderr);
      assert.equal(r.stderr,'');
      if (status) assert.equal(r.stdout,'');
      return r.stdout;
    }
    const full = encodeReplay(fixture(8));
    run(full,2,[]);
    run(full,2,['--allow-dummy-video']);
    run(full,2,['--dummy-output-only','extra']);
    for (const [offset,value] of [[0,0],[4,0],[4,9],[5,1],[262,0],[7,0],[2060,0]]) {
      const bad = Buffer.from(full);
      bad[offset] = value;
      run(bad,3);
    }
    for (const bad of [full.subarray(0,4),full.subarray(0,-1),Buffer.concat([full,Buffer.of(0)])])
      run(bad,3);
    for (const [i,bytes] of [256,2048,768,2048].entries()) {
      const session = openDummyAudio({allowDummyAudio},packet => {
        assert.equal(run(packet,0),'queued=' + bytes + ' remaining=0 closed\n');
        return true;
      });
      try {
        const trace = fixture(sizes[i],session.writer);
        session.submit(trace);
      } finally {
        session.close();
      }
    }
    console.log('SDL2 dummy playback passed: 4 sessions, 20 blocks, 5120 PCM bytes, 13 refusals');
  } finally {
    fs.rmSync(cwd,{recursive:true,force:true});
  }
}
if (require.main === module) qualify();
