'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { prepare } = require('./frame');

function render(cwd, packet, mode, signal, controller) {
  const exe = path.join(cwd, 'tile');
  const build = spawnSync('/usr/bin/cc', ['-std=c11', '-Wall', '-Wextra', '-Werror',
    '-DRUNELLE_FRAME', ...(mode === '--mismatch' ? ['-DTEST_FRAME_MISMATCH'] : []),
    path.join(__dirname, '../sdl-dummy/dummy.c'), '-l:libSDL2-2.0.so.0', '-o', exe],
    {cwd, env:{PATH:'/usr/bin:/bin', TMPDIR:cwd}, timeout:3000, killSignal:'SIGKILL', maxBuffer:16384});
  if (build.status !== 0) throw Error('Build failed');
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const proc = spawn(exe, ['--dummy-tiles'], {
      cwd, env:{SDL_VIDEODRIVER:'dummy'}, stdio:['pipe','pipe','pipe','pipe'],
    });
    const control = proc.stdio[3];
    const rgb = Buffer.alloc(9216);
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
      if (offset + bytes.length > rgb.length) return fail();
      offset += bytes.copy(rgb, offset);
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
      if (!invalid && ready && !stopped && code === 0 && offset === rgb.length) return resolve(rgb);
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
      const rgb = await render(cwd, ...args);
      cancelled = rgb === null;
      return rgb;
    } catch (error) {
      nativeError = error;
      throw error;
    }
  });
  const controller = new AbortController();
  const stop = () => controller.abort();
  cwd = fs.mkdtempSync('/tmp/runelle-frame-');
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
