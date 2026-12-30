'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function verify(bytes) {
  // Each of three sessions retries the one block rejected at the two-block cap.
  const full = '768 1 768 0\n';
  const aborted = '768 1 512 256\n';
  assert.deepEqual(bytes, Buffer.from(full + aborted + full));
}

function qualify(args) {
  if (args.length !== 1 || args[0] !== '--allow-dummy-audio') throw Error('Requires dummy audio');
  if (process.platform !== 'linux' || process.arch !== 'x64') throw Error('Requires Linux x64');
  const cwd = fs.mkdtempSync('/tmp/runelle-audio-restart-');
  try {
    const exe = path.join(cwd, 'restart');
    const build = spawnSync('/usr/bin/cc', ['-std=c11', '-Wall', '-Wextra', '-Werror',
      path.join(__dirname, 'dummy.c'), '-l:libSDL2-2.0.so.0', '-o', exe], {
      cwd, env:{PATH:'/usr/bin:/bin', TMPDIR:cwd}, timeout:15000, killSignal:'SIGKILL', maxBuffer:16384,
    });
    assert.equal(build.status, 0, build.error?.message || build.stderr.toString());
    function run(flags, status) {
      const result = spawnSync(exe, flags, {
        cwd, env:{SDL_AUDIODRIVER:'dummy'}, timeout:5000, killSignal:'SIGKILL', maxBuffer:1024,
      });
      assert.equal(result.status, status, result.error?.message || result.stderr.toString());
      assert.equal(result.stderr.length, 0);
      if (status) assert.equal(result.stdout.length, 0);
      else verify(result.stdout);
    }
    const grant = '--dummy-output-only';
    for (const flags of [[], ['--dummy-video'], [grant, grant]]) run(flags, 2);
    run([grant], 0);
    run([grant], 0);
    console.log('Dummy audio restart passed twice, 6 sessions, 6 full queues, 2 aborts, 3 grant refusals');
  } finally {
    fs.rmSync(cwd, {recursive:true, force:true});
  }
}

if (require.main === module) qualify(process.argv.slice(2));
module.exports = { verify };
