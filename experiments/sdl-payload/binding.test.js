'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const child = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { prepare, authorize } = require('./binding');
const { runResult } = require('../../runelle/pure');
const grants = ['--allow-dummy-video','--allow-dummy-audio','--allow-synthetic-events','--allow-size','24x48'];
const success = {status:0, stdout:Buffer.from('24x48 1024 1 768 256\n'), stderr:Buffer.alloc(0)};

test('detached WindowSize is typed, bounded and immutable', () => {
  for (let i = 16; i <= 32; i++) {
    for (const axis of ['portrait','landscape']) {
      const job = prepare(axis, String(i));
      assert.ok(Object.isFrozen(job) && Object.isFrozen(job.size));
      assert.equal(Object.getPrototypeOf(job.size), null);
      assert.deepEqual(Object.values(job.size), axis === 'portrait' ? [i,2*i] : [2*i,i]);
    }
  }
  for (const edge of ['15','33','00','99','016','256','-1','24.0','2e1','24\n',24,null])
    assert.throws(() => prepare('portrait', edge), /Invalid/);
  const source = fs.readFileSync(require.resolve('./layout.runelle'), 'utf8');
  for (const input of [[],[0],[0,24,0],[2,24],[1,255]])
    assert.deepEqual(Object.values(runResult(source, Buffer.from(input), 'WindowSize')), [0,0]);
  assert.throws(() => runResult(source, Buffer.from([1,24]), 'Other'), /ResultType/);
});

test('wrong permission or same-size foreign job cannot consume the intended permit', t => {
  const spawn = t.mock.method(child, 'spawnSync', () => success);
  const job = prepare('portrait','24');
  const other = prepare('portrait','24');
  for (let i = 0; i < grants.length; i++)
    assert.throws(() => authorize(job, grants.with(i,'wrong')), /Denied/);
  assert.throws(() => authorize(job, [...grants,'extra']), /Denied/);
  assert.throws(() => authorize({...job}, grants), /Denied/);
  const input = grants.slice();
  const dispatch = authorize(job, input);
  input.fill('changed');
  assert.throws(() => authorize(job, grants), /Denied/);
  assert.throws(() => dispatch(other), /Denied/);
  assert.throws(() => dispatch({...job}), /Denied/);
  assert.equal(spawn.mock.callCount(), 0);
  assert.equal(dispatch(job), '24x48 1024 1 768 256');
  assert.deepEqual(spawn.mock.calls[0].arguments[1].slice(1), [...grants.slice(0,3),'24','48']);
  assert.throws(() => dispatch(job), /Denied/);
  assert.equal(spawn.mock.callCount(), 1);
});

test('failed cleanup, wrong dimensions, partial counts and signals never release or renew', t => {
  let result;
  const spawn = t.mock.method(child, 'spawnSync', () => result);
  for (result of [{...success, status:1}, {...success, signal:'SIGKILL'},
    {...success, stderr:Buffer.from('warning')}, {...success, stdout:Buffer.from('48x24 1024 1 768 256\n')},
    {...success, stdout:Buffer.from('24x48 1024 1 768 0\n')}]) {
    const job = prepare('portrait','24');
    const dispatch = authorize(job, grants);
    assert.throws(() => dispatch(job), /receipt|Interrupted|completion/);
    assert.throws(() => dispatch(job), /Denied/);
    assert.throws(() => authorize(job, grants), /Denied/);
  }
  assert.equal(spawn.mock.callCount(), 5);
});

test('preflight fails with no write or child permission', () => {
  for (const [args, fault] of [
    [['portrait','33',...grants], 'Invalid WindowSize'],
    [['portrait','024',...grants], 'Invalid input'],
    [['landscape','24',...grants], 'Denied'],
    [['portrait','24',...grants.with(1,grants[0])], 'Denied'],
    [['portrait','24',...grants,'--other'], 'Invalid input'],
  ]) {
    const out = child.spawnSync(process.execPath, ['--permission','--allow-fs-read=.',
      require.resolve('./run'), ...args], {cwd:path.resolve(__dirname,'../..'), encoding:'utf8', timeout:5000});
    assert.equal(out.status, 1);
    assert.equal(out.stderr, fault + '\n');
    assert.equal(out.stdout, '');
  }
});
