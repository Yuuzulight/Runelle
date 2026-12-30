'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { record } = require('./profile');

function qualify() {
  const flags = process.argv.slice(2);
  if (flags.length!==2 || !flags.includes('--allow-dummy-video') ||
      !flags.includes('--allow-synthetic-events')) throw Error('Requires dummy video and synthetic events');
  if (process.platform!=='linux' || process.arch!=='x64') throw Error('Requires Linux x64');
  const cwd = fs.mkdtempSync('/tmp/runelle-events-');
  try {
    const exe = path.join(cwd,'events');
    const build = spawnSync('/usr/bin/cc',['-std=c11','-Wall','-Wextra','-Werror',
      path.join(__dirname,'dummy.c'),'-l:libSDL2-2.0.so.0','-o',exe],
      {cwd,env:{PATH:'/usr/bin:/bin',TMPDIR:cwd},timeout:15000});
    assert.equal(build.status,0,build.error?.message || build.stderr?.toString());
    function run(input,status,args=['--dummy-video','--synthetic-events']) {
      const r = spawnSync(exe,args,{cwd,input,env:{SDL_VIDEODRIVER:'dummy'},
        timeout:5000,killSignal:'SIGKILL',maxBuffer:256});
      assert.equal(r.status,status,r.error?.message || r.stderr?.toString());
      assert.equal(r.stderr.length,0);
      if (status) assert.equal(r.stdout.length,0);
      return r.stdout;
    }
    const packet = codes => Buffer.from([82,68,69,49,codes.length,...codes]);
    for (const args of [[],['--dummy-video'],['--synthetic-events'],['--dummy-video','--audio']])
      run(packet([3]),2,args);
    for (const bad of [packet([]),packet([0,3]),packet([4,3]),packet([1]),packet([3,2,3]),
      packet([3,3]),packet([1,2,1,2,1,2,1,2,3]),packet([3]).subarray(0,5),
      Buffer.from('XXXX\x01\x03'),Buffer.concat([packet([3]),Buffer.of(0)])]) run(bad,3);

    for (const [actions,positions] of [
      [[3],[2]], [[2,1,2,3],[3,2,3,3]],
      [[1,1,1,2,2,2,2,3],[1,0,0,1,2,3,4,4]],
      [[2,2,2,1,1,1,1,3],[3,4,4,3,2,1,0,0]],
    ]) {
      const input = packet(actions);
      const bytes = run(input,0);
      assert.deepEqual(bytes,Buffer.from(actions.flatMap((code,i) => [i,code])));
      const {frames,trace} = record(bytes);
      assert.deepEqual(record(run(input,0)).trace,trace);
      assert.equal(frames.length,positions.length);
      for (const [i,x] of positions.entries()) {
        const closed = i===positions.length-1;
        assert.deepEqual(frames[i].state,{x,closed});
        assert.deepEqual(frames[i].commands,closed ? [] : [
          {op:'rect',id:'cursor',bounds:{x,y:0,width:1,height:1},fill:'#ffffff'},
        ]);
      }
    }
    console.log('SDL2 synthetic events passed: 8 sessions, 42 events, 14 refusals');
  } finally { fs.rmSync(cwd,{recursive:true,force:true}); }
}
if (require.main === module) qualify();
