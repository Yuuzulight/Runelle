'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { run } = require('../../runelle/pure');
const { check } = require('../../runelle/check');
const { dimensions, receipt } = require('./size');
const source = fs.readFileSync(require.resolve('./size.runelle'), 'utf8');

test('Runelle validates exactly two bytes and preserves axis order', () => {
  for (const bytes of [[], [16], [16,16,16]]) assert.equal(run(source, Buffer.from(bytes)), 0);
  for (let n = 0; n < 256; n++) {
    const valid = n >= 16 && n <= 64;
    assert.equal(run(source, Buffer.from([n,36])), valid ? 256*n + 36 : 0);
    assert.equal(run(source, Buffer.from([48,n])), valid ? 256*48 + n : 0);
  }
});

test('host rejects conversion tricks and freezes a fresh validated record', () => {
  const size = dimensions('16', '64');
  assert.deepEqual(size, {width:16, height:64});
  assert.ok(Object.isFrozen(size));
  assert.notEqual(size, dimensions('16', '64'));
  for (const bad of ['15','65','00','272','016','-1','+16',' 16','16\n','1e1','16.0','0x10','１６',16,null])
    for (const args of [[bad,'32'],['32',bad]])
      assert.throws(() => dimensions(...args), /Invalid dimensions/);
});

test('wrong size, stale counts and extra output cannot reach the receipt read', () => {
  const size = dimensions('64','16');
  const result = '1024 1 768 256\n';
  assert.equal(receipt(size, Buffer.from('64x16 ' + result)).toString(), result);
  for (const bad of [result, '16x64 ' + result, '64x16 1024 1 768 0\n', '64x16 ' + result + '\n'])
    assert.throws(() => receipt(size, Buffer.from(bad)), /Wrong receipt/);
});

test('a cue cannot carry integer arguments', () => {
  const job = fs.readFileSync(require.resolve('../sdl-completion/notify.runelle'), 'utf8');
  assert.throws(() => check(job.replace('cue(Completion)', 'cue(Completion, 48, 36)')), /Syntax/);
});

test('invalid CLI requests fail without write or child process permission',
  {skip:process.platform !== 'linux' || process.arch !== 'x64'}, () => {
    const grants = ['--allow-dummy-video','--allow-dummy-audio','--allow-synthetic-events'];
    for (const [args, expected] of [
      [[...grants,'15','32'], 'Invalid dimensions'],
      [[...grants,'32','65'], 'Invalid dimensions'],
      [[...grants,'1e1','32'], 'Invalid dimensions'],
      [[...grants.slice(1),'48','36'], 'Requires all three dummy grants'],
      [[...grants,'48','36','extra'], 'Requires all three dummy grants'],
    ]) {
      const result = spawnSync(process.execPath, ['--permission','--allow-fs-read=.',
        require.resolve('./run'), ...args], {cwd:path.resolve(__dirname,'../..'), encoding:'utf8', timeout:5000});
      assert.equal(result.status, 1);
      assert.equal(result.stdout, '');
      assert.equal(result.stderr, expected + '\n');
    }
  });
