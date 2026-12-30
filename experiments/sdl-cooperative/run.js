'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { execute } = require('../sdl-completion/host');

function invoke(exe, cwd, signal, controller, mode, size) {
  return new Promise(resolve => {
    const flags = ['--dummy-video', '--dummy-audio', '--synthetic-events'];
    if (size) flags.push(String(size.width), String(size.height));
    const child = spawn(exe, flags, {
      cwd, env:{SDL_AUDIODRIVER:'dummy', SDL_VIDEODRIVER:'dummy'},
      stdio:['ignore', 'pipe', 'pipe', 'pipe'],
    });
    const control = child.stdio[3];
    let stdout = Buffer.alloc(0), stderr = Buffer.alloc(0);
    let ready = false, sent = false, invalid = false, forced = false, reason;
    let grace, deadline = setTimeout(() => stop('Timeout'), 4000);
    function force() {
      if (child.kill('SIGKILL')) forced = true;
    }
    function fail() {
      invalid = true;
      force();
    }
    function send(byte) {
      sent = true;
      control.write(byte);
    }
    function stop(why) {
      if (reason) return;
      reason = why;
      clearTimeout(deadline);
      if (!sent) send(why === 'Timeout' ? 'T' : 'C');
      grace = setTimeout(force, 1000);
    }
    function cancel() { stop('Cancelled'); }
    signal.addEventListener('abort', cancel, {once:true});
    if (signal.aborted) cancel();
    child.on('error', () => { invalid = true; });
    for (const stream of [child.stdout, child.stderr, control]) stream.on('error', fail);
    child.stdout.on('data', data => {
      if (stdout.length + data.length > 1024) return fail();
      stdout = Buffer.concat([stdout, data]);
    });
    child.stderr.on('data', data => {
      if (stderr.length + data.length > 1024) return fail();
      stderr = Buffer.concat([stderr, data]);
    });
    control.on('data', data => {
      if (ready || !data.equals(Buffer.from('R'))) return fail();
      ready = true;
      if (sent) return;
      if (['--cancel', '--unresponsive', '--cleanup-failure'].includes(mode)) controller.abort();
      else if (mode === '--timeout') {
        clearTimeout(deadline);
        deadline = setTimeout(() => stop('Timeout'), 50);
      } else send('G');
    });
    child.once('close', (code, killedBy) => {
      clearTimeout(deadline);
      clearTimeout(grace);
      signal.removeEventListener('abort', cancel);
      // Never release even a valid receipt if cancellation raced normal exit.
      let status = 'Failed';
      if (forced && killedBy === 'SIGKILL') status = 'Forced';
      else if (code === 5) status = 'CleanupFailed';
      else if (!invalid && ready && !stderr.length) {
        if (!reason && code === 0) status = 'Completed';
        if (!stdout.length && reason === 'Cancelled' && code === 9) status = 'CooperativeCancel';
        if (!stdout.length && reason === 'Timeout' && code === 10) status = 'CooperativeTimeout';
        if (!stdout.length && !reason && code === 8) status = 'LostClose';
        if (reason && code === 0) status = 'LateStop';
      }
      resolve({status, code:status === 'Completed' ? 0 : 1, stdout, stderr});
    });
  });
}

async function main(args, configured = false) {
  const modes = ['--cancel', '--timeout', '--failure', '--unresponsive', '--cleanup-failure'];
  const count = configured ? 5 : 3;
  const mode = args[count];
  if ((args.length !== count && !(args.length === count + 1 && modes.includes(mode))) ||
      args[0] !== '--allow-dummy-video' || args[1] !== '--allow-dummy-audio' ||
      args[2] !== '--allow-synthetic-events') throw Error('Requires all three dummy grants');
  if (process.platform !== 'linux' || process.arch !== 'x64') throw Error('Requires Linux x64');
  const config = configured && require('../sdl-dimensions/size');
  const size = configured && config.dimensions(args[3], args[4]);
  const source = fs.readFileSync(path.join(__dirname, '../sdl-completion/notify.runelle'), 'utf8');
  const cwd = fs.mkdtempSync('/tmp/runelle-cooperative-');
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.on('SIGINT', cancel);
  try {
    const exe = path.join(cwd, 'shared');
    const flags = mode === '--failure' ? ['-DTEST_LOST_CLOSE'] :
      mode === '--unresponsive' ? ['-DTEST_UNRESPONSIVE'] :
      mode === '--cleanup-failure' ? ['-DTEST_SKIP_CLEAR'] : [];
    const build = spawnSync('/usr/bin/cc', ['-std=c11', '-Wall', '-Wextra', '-Werror',
      '-DRUNELLE_COOPERATIVE', ...(size ? ['-DRUNELLE_DIMENSIONS'] : []), ...flags, path.join(__dirname, '../sdl-shared/dummy.c'),
      '-l:libSDL2-2.0.so.0', '-o', exe], {
      cwd, env:{PATH:'/usr/bin:/bin', TMPDIR:cwd}, timeout:15000, killSignal:'SIGKILL', maxBuffer:16384,
    });
    if (build.status !== 0) throw Error(build.error?.message || build.stderr.toString());
    let native;
    const out = await execute(source, op => op === 'cue' || op === 'read', async signal => {
      native = await invoke(exe, cwd, signal, controller, mode, size);
      if (size && native.code === 0) native.stdout = config.receipt(size, native.stdout);
      return native;
    }, controller.signal);
    if (out.stats?.charged !== 0) throw Error('Undrained');
    if (out.error) {
      console.error(out.error.code, native?.status || 'NotStarted', 'calls=' + out.stats.calls);
      process.exitCode = 1;
      return;
    }
    if (native?.status !== 'Completed' || out.stats.calls !== 2) throw Error('Protocol');
    if (size) console.log(size.width + 'x' + size.height, out.value);
    else console.log(out.value);
  } finally {
    process.off('SIGINT', cancel);
    fs.rmSync(cwd, {recursive:true, force:true});
  }
}

module.exports = {runConfigured: args => main(args, true)};
if (require.main === module) main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
