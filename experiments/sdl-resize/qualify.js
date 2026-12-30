'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { cases, bad } = require('./fixtures');
const { record, reference } = require('./profile');

function qualify() {
  if (process.argv.length !== 4 || process.argv[2] !== '--allow-dummy-video' ||
      process.argv[3] !== '--allow-synthetic-events') throw Error('Requires dummy video and synthetic events');
  if (process.platform !== 'linux' || process.arch !== 'x64') throw Error('Requires Linux x64');
  const cwd = fs.mkdtempSync('/tmp/runelle-resize-');
  function build(abort) {
    const exe = path.join(cwd, abort ? 'abort' : 'resize');
    const r = spawnSync('/usr/bin/cc', ['-std=c11','-Wall','-Wextra','-Werror',
      ...(abort ? ['-DTEST_ABORT_FRAME'] : []), path.join(__dirname,'dummy.c'),
      '-l:libSDL2-2.0.so.0','-o',exe], {
      cwd, env:{PATH:'/usr/bin:/bin',TMPDIR:cwd}, timeout:15000, maxBuffer:16384,
    });
    assert.equal(r.status, 0, r.error?.message || r.stderr?.toString());
    return exe;
  }
  function run(exe, input, status, args = ['--dummy-video','--synthetic-events']) {
    const r = spawnSync(exe, args, {cwd, input, env:{SDL_VIDEODRIVER:'dummy'},
      timeout:5000, killSignal:'SIGKILL', maxBuffer:98304});
    assert.equal(r.status, status, r.error?.message || r.stderr?.toString());
    assert.equal(r.stderr.length, 0);
    if (status) assert.equal(r.stdout.length, 0);
    return r.stdout;
  }
  try {
    const exe = build(false);
    for (const args of [[],['--dummy-video'],['--synthetic-events'],['--dummy-video','--synthetic-events','extra']])
      run(exe, cases[0], 2, args);
    for (const input of bad) run(exe, input, 3);
    run(build(true), cases[1], 8);
    for (const input of cases) {
      const expected = reference(input, record(input));
      const live = run(exe, input, 0);
      assert.equal(live.length, expected.length);
      assert.ok(live.equals(expected), 'RGBA mismatch');
      assert.ok(run(exe, input, 0).equals(live), 'Repeat mismatch');
      console.log(input[4]-1, 'resizes, RGBA bytes', live.length, createHash('sha256').update(live).digest('hex'));
    }
    console.log('Dummy resize passed, 2 runs per trace,', bad.length+4, 'refusals, 1 cleanup probe');
  } finally {
    fs.rmSync(cwd, {recursive:true, force:true});
  }
}
if (require.main === module) qualify();
