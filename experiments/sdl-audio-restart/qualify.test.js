'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { verify } = require('./qualify');

test('require retry, abort cleanup and a complete session after restart', () => {
  const success = '768 1 768 0\n';
  const abort = '768 1 512 256\n';
  const trace = success + abort + success;
  verify(Buffer.from(trace));
  for (const bad of [
    success + abort, abort + success + success, success.repeat(3),
    trace.replace('768 1', '512 1'), trace.replace('768 1', '768 0'),
    trace.replace('512 256', '512 0'), trace.replace('512 256', '768 256'),
    trace + '\n',
  ]) assert.throws(() => verify(Buffer.from(bad)), assert.AssertionError);
});

test('audio restart rejects absent, unrelated and extra CLI grants', () => {
  const audio = '--allow-dummy-audio';
  for (const args of [[], ['--allow-dummy-video'], [audio, audio], [audio, 'extra']]) {
    const result = spawnSync(process.execPath, [require.resolve('./qualify'), ...args],
      {encoding:'utf8', timeout:5000, maxBuffer:16384});
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /Error: Requires dummy audio/);
  }
});
