'use strict';
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');

const grants = process.argv.slice(2);
assert.deepEqual(grants, ['--allow-dummy-video', '--allow-dummy-audio', '--allow-synthetic-events']);
for (const [mode, expected] of [
  ['--cancel', 'Cancelled CooperativeCancel'],
  ['--timeout', 'Unavailable CooperativeTimeout'],
  ['--failure', 'Unavailable LostClose'],
  ['--cleanup-failure', 'Cancelled CleanupFailed'],
  ['--unresponsive', 'Cancelled Forced'],
  [null, null],
]) {
  const args = [require.resolve('./run'), ...grants];
  if (mode) args.push(mode);
  const result = spawnSync(process.execPath, args, {
    encoding:'utf8', timeout:25000, maxBuffer:4096, env:{PATH:'/usr/bin:/bin'},
  });
  assert.equal(result.status, mode ? 1 : 0, result.error?.message || result.stderr);
  assert.equal(result.stderr, mode ? expected + ' calls=1\n' : '');
  assert.equal(result.stdout, mode ? '' : '1024 1 768 256\n');
  console.log(expected || 'Completed with checked receipt');
}
