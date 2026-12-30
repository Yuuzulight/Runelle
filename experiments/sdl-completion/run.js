'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFile, spawnSync } = require('node:child_process');
const { execute } = require('./host');

function invoke(exe, cwd, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const child = execFile(exe, ['--dummy-video', '--dummy-audio', '--synthetic-events'], {
      cwd, env:{SDL_AUDIODRIVER:'dummy', SDL_VIDEODRIVER:'dummy'}, encoding:'buffer',
      timeout:5000, killSignal:'SIGKILL', maxBuffer:1024,
    }, (error, stdout, stderr) => {
      signal.removeEventListener('abort', cancel);
      if (error && !Number.isInteger(error.code)) return reject(error);
      resolve({code:error ? error.code : 0, stdout, stderr});
    });
    // Keep the callback pending through child close even when Runelle cancels.
    function cancel() { child.kill('SIGKILL'); }
    signal.addEventListener('abort', cancel, {once:true});
  });
}

async function main(args) {
  const verify = args.length === 4 && args[3] === '--verify-failures';
  if ((!verify && args.length !== 3) || args[0] !== '--allow-dummy-video' ||
      args[1] !== '--allow-dummy-audio' || args[2] !== '--allow-synthetic-events')
    throw Error('Requires dummy video, dummy audio and synthetic events');
  if (process.platform !== 'linux' || process.arch !== 'x64') throw Error('Requires Linux x64');
  const source = fs.readFileSync(path.join(__dirname, 'notify.runelle'), 'utf8');
  const cwd = fs.mkdtempSync('/tmp/runelle-notify-');
  const authorize = op => op === 'cue' || op === 'read';
  function build(fault) {
    const exe = path.join(cwd, fault || 'shared');
    const result = spawnSync('/usr/bin/cc', ['-std=c11', '-Wall', '-Wextra', '-Werror',
      ...(fault ? ['-D' + fault] : []), path.join(__dirname, '../sdl-shared/dummy.c'),
      '-l:libSDL2-2.0.so.0', '-o', exe], {
      cwd, env:{PATH:'/usr/bin:/bin', TMPDIR:cwd}, timeout:15000, killSignal:'SIGKILL', maxBuffer:16384,
    });
    assert.equal(result.status, 0, result.error?.message || result.stderr.toString());
    return exe;
  }
  try {
    const exe = build();
    if (verify) {
      for (const [fault, code] of [['TEST_LOST_AUDIO', 7], ['TEST_LOST_CLOSE', 8]]) {
        const broken = build(fault);
        const out = await execute(source, authorize, async signal => {
          const result = await invoke(broken, cwd, signal);
          assert.equal(result.code, code);
          assert.equal(result.stdout.length + result.stderr.length, 0);
          return result;
        });
        assert.equal(out.error?.code, 'Unavailable');
        assert.equal(out.stats.calls, 1);
        assert.equal(out.value, undefined);
      }
      const controller = new AbortController();
      const cancelled = await execute(source, authorize, signal => {
        const pending = invoke(exe, cwd, signal);
        controller.abort();
        return pending;
      }, controller.signal);
      assert.equal(cancelled.error?.code, 'Cancelled');
      assert.equal(cancelled.stats.charged, 0);
      console.error('Two native failures and cancellation verified');
    }
    const out = await execute(source, authorize, signal => invoke(exe, cwd, signal));
    if (out.error) throw Error(out.error.code);
    assert.deepEqual(out.stats, {calls:2, peak:32, charged:0});
    console.log(out.value);
  } finally {
    fs.rmSync(cwd, {recursive:true, force:true});
  }
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
