'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { prepare } = require('./pcm');

function submit(cwd, packet, mode, signal, controller) {
  const exe = path.join(cwd, 'pcm');
  const build = spawnSync('/usr/bin/cc', ['-std=c11', '-Wall', '-Wextra', '-Werror',
    ...(mode === '--mismatch' ? ['-DTEST_BAD_ECHO'] : []),
    ...(mode === '--failure' ? ['-DTEST_ABORT'] : []),
    path.join(__dirname, 'dummy.c'), '-l:libSDL2-2.0.so.0', '-o', exe],
    {cwd, env:{PATH:'/usr/bin:/bin', TMPDIR:cwd}, timeout:3000, killSignal:'SIGKILL', maxBuffer:16384});
  if (build.status !== 0) throw Error('Build failed');
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const proc = spawn(exe, ['--dummy-output-only'], {
      cwd, env:{SDL_AUDIODRIVER:'dummy'}, stdio:['pipe','pipe','pipe','pipe'],
    });
    const control = proc.stdio[3];
    const echo = Buffer.alloc(32);
    let offset = 0, ready = false, invalid = false, stopped = false;
    function fail() {
      invalid = true;
      proc.kill('SIGKILL');
    }
    const timer = setTimeout(fail, 4000);
    function stop() {
      stopped = true;
      if (!ready) control.write('C');
    }
    signal.addEventListener('abort', stop, {once:true});
    proc.on('error', () => { invalid = true; });
    for (const stream of proc.stdio) stream.on('error', fail);
    proc.stderr.on('data', fail);
    proc.stdout.on('data', bytes => {
      if (offset + bytes.length > echo.length) return fail();
      offset += bytes.copy(echo, offset);
    });
    control.on('data', bytes => {
      if (ready || !bytes.equals(Buffer.from('R'))) return fail();
      if (mode === '--cancel') controller.abort();
      ready = true;
      if (!stopped) control.write('G');
    });
    proc.once('close', code => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      if (!invalid && ready && stopped && code === 9 && offset === 0) return resolve(null);
      if (!invalid && ready && !stopped && mode === '--failure' && code === 8 && offset === 0)
        return reject(Error('Queue abort after verified cleanup'));
      if (!invalid && ready && !stopped && code === 0 && offset === echo.length) return resolve(echo);
      reject(Error('Native failure or unverified cleanup'));
    });
    proc.stdin.end(packet);
  });
}

async function main() {
  if (process.platform !== 'linux' || process.arch !== 'x64') throw Error('Requires Linux x64');
  let cwd, nativeError, cancelled = false;
  const dispatch = prepare(process.argv.slice(2), async (...args) => {
    try {
      const echo = await submit(cwd, ...args);
      cancelled = echo === null;
      return echo;
    } catch (error) {
      nativeError = error;
      throw error;
    }
  });
  const controller = new AbortController();
  const stop = () => controller.abort();
  cwd = fs.mkdtempSync('/tmp/runelle-pcm-');
  process.on('SIGINT', stop);
  let value;
  try {
    value = await dispatch(controller);
  } catch (error) {
    if (nativeError) throw nativeError;
    if (error.message === 'Cancelled' && cancelled) throw Error('Cancelled after verified cleanup');
    throw error;
  } finally {
    process.off('SIGINT', stop);
    fs.rmSync(cwd, {recursive:true, force:true});
  }
  console.log(value);
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
