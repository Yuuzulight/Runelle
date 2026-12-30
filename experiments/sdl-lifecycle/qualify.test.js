'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');

test('lifecycle CLI rejects missing, reversed, duplicated and unrelated grants before build', () => {
  const video = '--allow-dummy-video';
  const events = '--allow-synthetic-events';
  for (const args of [[], [video], [events], [events, video], [video, video],
    [video, events, events], [video, events, '--allow-dummy-audio']]) {
    const result = spawnSync(process.execPath, [require.resolve('./qualify'), ...args],
      {encoding:'utf8', timeout:5000, maxBuffer:16384});
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /Error: Requires dummy video and synthetic events/);
  }
});
