'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');

test('shared lifecycle refuses partial, duplicate, reordered and extra grants before compilation', () => {
  const grants = ['--allow-dummy-video', '--allow-dummy-audio', '--allow-synthetic-events'];
  const bad = Array.from({length:7}, (_, mask) => grants.filter((_, i) => mask & (1 << i)));
  bad.push([grants[0], grants[0], grants[2]], grants.slice().reverse(), [...grants, 'extra']);
  for (const args of bad) {
    const result = spawnSync(process.execPath, [require.resolve('./qualify'), ...args],
      {encoding:'utf8', timeout:5000, maxBuffer:16384});
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /Error: Requires dummy video, dummy audio and synthetic events/);
  }
});
