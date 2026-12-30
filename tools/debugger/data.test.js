'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { createInterface } = require('node:readline');
const { readFileSync } = require('node:fs');
const pure = require('../../runelle/pure');
const { profilePure } = require('../profiler');
const { dataInspector } = require('./index');

const cli = ['--permission', '--allow-fs-read=.', require.resolve('./stdin')];
function invoke(source, commands, status = 0, flags = ['--live-data']) {
  const input = [JSON.stringify(source), ...commands, ''].join('\n');
  const result = spawnSync(process.execPath, [...cli, ...flags], { input, encoding: 'utf8', timeout: 10000 });
  assert.equal(result.status, status, result.stdout + result.stderr);
  assert.equal(result.stderr, '');
  return result.stdout.trim().split('\n').map(line => JSON.parse(line));
}

const rows = [
  'system',
  'form Row(ok:Bool,n:Int)',
  'collection Rows(Row,2)',
  'art total(a:Int,row:Row,i:Int)->Int {',
  '  return if row.ok { add(a,row.n) } else { a }',
  '}',
  'return Rows().push(generate Row(true,7)).push(Row(false,8)).fold(0,total)',
].join('\r\n');

test('live data CLI steps through typed fold callbacks and resumes at exact field and method sites', { timeout: 15000 }, async t => {
  const childProcess = spawn(process.execPath, [...cli, '--live-data']);
  t.after(() => { if (childProcess.exitCode === null) childProcess.kill(); });
  const exit = once(childProcess, 'close');
  const lines = createInterface({ input: childProcess.stdout })[Symbol.asyncIterator]();
  const replies = [];
  for (const command of [JSON.stringify(rows), 'break 5:17', 'continue', 'inspect', 'step',
    'continue', 'clear', 'continue', 'quit']) {
    childProcess.stdin.write(command + '\n');
    const reply = await lines.next();
    assert.equal(reply.done, false);
    replies.push(JSON.parse(reply.value));
  }
  assert.equal((await exit)[0], 0);
  const [start, set, first, again, child, second, clear, done, closed] = replies;
  assert.equal(start.operation, 'fold');
  assert.equal(start.column, rows.split('\n')[6].indexOf('fold') + 1);
  assert.equal(set.enabled, true);
  assert.equal(first.operation, 'field');
  assert.equal(first.function, 'total');
  assert.deepEqual(first.locals[1].value, { type: 'Row', items: [{ name: 'ok', value: true }, { name: 'n', value: 7 }] });
  assert.deepEqual(again, first);
  assert.equal(child.operation, 'param');
  assert.equal(child.step, first.step + 1);
  assert.equal(second.locals[0].value, 7);
  assert.equal(second.locals[1].value.items[0].value, false);
  assert.equal(second.locals[2].value, 1);
  assert.equal(clear.enabled, false);
  assert.equal(done.value, 7);
  assert.equal(done.step, profilePure(rows).steps);
  assert.equal(closed.status, 'closed');
});

test('record fixture exposes frozen nested enum snapshots and quit skips pending reductions', t => {
  const source = readFileSync(require.resolve('../../records.runelle'), 'utf8');
  const reductions = t.mock.method(pure, 'evaluate');
  const session = dataInspector(source);
  session.command('break 9');
  const pause = session.command('continue');
  const token = pause.locals[0].value.items[0];
  assert.equal(token.items[0].value.variant, 'Name');
  assert.throws(() => { token.items[0].value.variant = 'Plus'; }, TypeError);
  assert.deepEqual(session.command('inspect'), pause);
  assert.ok(reductions.mock.calls.every(c => c.arguments[0].kind !== 'at'));
  session.command('quit');
  assert.equal(session.command('step').status, 'closed');
  assert.ok(reductions.mock.calls.every(c => c.arguments[0].kind !== 'at'));
});

test('shared forms cannot multiply inspector output without bound', () => {
  let types = 'program struct R0(__proto__:Bool) ';
  let funcs = '';
  let value = 'R0(true)';
  for (let i = 1; i <= 24; i++) {
    const prev = 'R' + (i - 1);
    types += 'struct R' + i + '(a:' + prev + ',b:' + prev + ') ';
    funcs += 'fn f' + i + '(x:' + prev + ')->R' + i + '{return R' + i + '(x,x)} ';
    value = 'f' + i + '(' + value + ')';
  }
  const source = types + funcs + 'fn see(x:R24)->Int{\nreturn 1\n} return see(' + value + ')';
  const [, , stop, end] = invoke(source, ['break 2', 'continue', 'continue']);
  assert.match(JSON.stringify(stop), /"omitted":/);
  assert.ok(JSON.stringify(stop).length < 12000);
  assert.equal(end.value, 1);
});

test('live data matches ordinary outcomes and profiler fuel through exact storage, capacity and visit boundaries', () => {
  const prefix = 'program collection N(Int,64) ';
  const build = prefix + 'fn append(a:N,i:Int)->N{return a.push(i)} return ';
  const full = 'add(repeat(64,N(),append).size(),repeat(63,N(),append).size())';
  const fuel = n => prefix + 'fn keep(a:Int,i:Int)->Int{return a} fn step(a:Int,v:Int,i:Int)->Int{return a}' +
    ' return N().push(1).fold(repeat(' + n + ',42,keep),step)';
  for (const [source, expected] of [
    [readFileSync(require.resolve('../../records.runelle'), 'utf8'), 4],
    [rows, 7],
    [build + full, 127],
    [build + 'add(' + full + ',N().push(0).size())', 'Storage'],
    [build + 'repeat(65,N(),append).size()', 'Capacity'],
    [prefix + 'return add(N().at(0),div(1,0))', 'Bounds'],
    [prefix + 'return N().at(div(1,0))', 'Division'],
    [prefix + 'return if false { N().at(0) } else { 42 }', 42],
    [fuel(9992), 42], [fuel(9993), 'Limit'],
  ]) {
    const report = profilePure(source);
    const [, result, repeat] = invoke(source, ['continue', 'inspect']);
    assert.deepEqual(repeat, result);
    assert.equal(result.step, report.steps);
    assert.equal(result.fuel, report.fuel.remaining);
    assert.equal(result.code ?? result.value, expected);
    if (result.status === 'fault') {
      assert.equal(result.code, report.fault.code);
      assert.throws(() => pure.run(source), e => e.detail.code === result.code);
    } else {
      assert.equal(result.value, pure.run(source));
      assert.equal(result.value, report.value);
    }
  }
});

test('opt-in boundary rejects unsupported dead code, inputs and commands without widening scalar modes', () => {
  for (const flags of [[], ['--live']]) {
    assert.equal(invoke(rows, [], 1, flags)[0].error, 'UnsupportedCollection');
  }
  for (const [source, error] of [
    ['program input Bytes return 0', 'UnsupportedBytes'],
    ['program strings return 0', 'UnsupportedStrings'],
    ['program import X.y return 1', 'MissingModule'],
    ['system authority return 0', 'Reserved'],
    ['program collection N(Int,1) fn id(x:Int,i:Int)->Int{return x} return if true {0} else {N().map(id).size()}', 'UnsupportedOperation'],
    ['program enum E(A) fn dead(x:E)->Int{return match(x){A()->1}} return 0', 'UnsupportedOperation'],
  ]) assert.deepEqual(invoke(source, ['continue'], 1), [{ status: 'closed', error }]);
  const [start, back, edit, current] = invoke(rows, ['back', 'inspect row.n', 'inspect']);
  assert.equal(back.error, 'Command');
  assert.equal(edit.error, 'Command');
  assert.deepEqual(start, current);
  assert.equal(invoke(rows, ['inspect'.repeat(10)], 1).at(-1).error, 'FrameLimit');
});
