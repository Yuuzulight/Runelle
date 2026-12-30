'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function qualify(args) {
  if (args.length !== 3 || args[0] !== '--allow-dummy-video' ||
      args[1] !== '--allow-dummy-audio' || args[2] !== '--allow-synthetic-events')
    throw Error('Requires dummy video, dummy audio and synthetic events');
  if (process.platform !== 'linux' || process.arch !== 'x64') throw Error('Requires Linux x64');

  const cwd = fs.mkdtempSync('/tmp/runelle-shared-');
  const grants = ['--dummy-video', '--dummy-audio', '--synthetic-events'];
  function build(fault) {
    const exe = path.join(cwd, fault || 'shared');
    const result = spawnSync('/usr/bin/cc', ['-std=c11', '-Wall', '-Wextra', '-Werror',
      ...(fault ? ['-D' + fault] : []), path.join(__dirname, 'dummy.c'),
      '-l:libSDL2-2.0.so.0', '-o', exe], {
      cwd, env:{PATH:'/usr/bin:/bin', TMPDIR:cwd}, timeout:15000, killSignal:'SIGKILL', maxBuffer:16384,
    });
    assert.equal(result.status, 0, result.error?.message || result.stderr.toString());
    return exe;
  }
  function run(exe, status, flags = grants) {
    const result = spawnSync(exe, flags, {
      cwd, env:{SDL_AUDIODRIVER:'dummy', SDL_VIDEODRIVER:'dummy'},
      timeout:5000, killSignal:'SIGKILL', maxBuffer:1024,
    });
    assert.equal(result.status, status, result.error?.message || result.stderr.toString());
    assert.equal(result.stderr.length, 0);
    // Accepted bytes, full-queue refusals, drained bytes, discarded retry bytes.
    assert.deepEqual(result.stdout, Buffer.from(status ? '' : '1024 1 768 256\n'));
  }
  try {
    const exe = build();
    for (let mask = 0; mask < 7; mask++)
      run(exe, 2, grants.filter((_, i) => mask & (1 << i)));
    run(exe, 2, [...grants, 'extra']);
    run(exe, 0);
    run(build('TEST_LOST_AUDIO'), 7);
    run(build('TEST_LOST_CLOSE'), 8);
    run(exe, 0);
    console.log('Shared SDL lifecycle passed twice, 8 grant refusals, 2 isolation failures detected');
  } finally {
    fs.rmSync(cwd, {recursive:true, force:true});
  }
}

if (require.main === module) qualify(process.argv.slice(2));
