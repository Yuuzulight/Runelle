'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function qualify(args) {
  if (args.length !== 2 || args[0] !== '--allow-dummy-video' ||
      args[1] !== '--allow-synthetic-events') throw Error('Requires dummy video and synthetic events');
  if (process.platform !== 'linux' || process.arch !== 'x64') throw Error('Requires Linux x64');

  const cwd = fs.mkdtempSync('/tmp/runelle-lifecycle-');
  const grants = ['--dummy-video', '--synthetic-events'];
  function build(foreign) {
    const exe = path.join(cwd, foreign ? 'foreign' : 'lifecycle');
    const result = spawnSync('/usr/bin/cc', ['-std=c11', '-Wall', '-Wextra', '-Werror',
      ...(foreign ? ['-DTEST_FOREIGN'] : []), path.join(__dirname, 'dummy.c'),
      '-l:libSDL2-2.0.so.0', '-o', exe], {
      cwd, env: {PATH:'/usr/bin:/bin', TMPDIR:cwd}, timeout:15000, killSignal:'SIGKILL', maxBuffer:16384,
    });
    assert.equal(result.status, 0, result.error?.message || result.stderr.toString());
    return exe;
  }
  function run(exe, status, flags = grants) {
    const result = spawnSync(exe, flags, {
      cwd, env: {SDL_VIDEODRIVER:'dummy'}, timeout:5000, killSignal:'SIGKILL', maxBuffer:1024,
    });
    assert.equal(result.status, status, result.error?.message || result.stderr.toString());
    assert.equal(result.stderr.length, 0);
    assert.deepEqual(result.stdout, Buffer.from(status ? '' : 'A-.C-B'));
  }
  try {
    const exe = build(false);
    for (const flags of [[], [grants[0]], [grants[1]], [...grants, 'extra']]) run(exe, 2, flags);
    run(exe, 0);
    run(build(true), 7);
    run(exe, 0);
    console.log('Dummy lifecycle passed twice (A-.C-B), 4 grant refusals, 1 foreign ID cleanup');
  } finally {
    fs.rmSync(cwd, {recursive:true, force:true});
  }
}

if (require.main === module) qualify(process.argv.slice(2));
