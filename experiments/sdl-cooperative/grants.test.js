'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { spawnSync } = require('node:child_process');

test('cooperative CLI rejects incomplete grants and unknown modes before building', () => {
  const grants = ['--allow-dummy-video', '--allow-dummy-audio', '--allow-synthetic-events'];
  const bad = Array.from({length:7}, (_, mask) => grants.filter((_, i) => mask & (1 << i)));
  bad.push(['--cancel'], [...grants, '--unknown'], [...grants, '--failure', '--cancel'],
    [grants[0], grants[0], grants[2], '--timeout']);
  for (const args of bad) {
    const result = spawnSync(process.execPath, [require.resolve('./run'), ...args],
      {encoding:'utf8', timeout:5000});
    assert.equal(result.status, 1);
    assert.equal(result.stderr, 'Requires all three dummy grants\n');
    assert.equal(result.stdout, '');
  }
});
