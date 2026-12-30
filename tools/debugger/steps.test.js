'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { once } = require('node:events');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { inspector, dataInspector } = require('./index');
const pure = require('../../runelle/pure');
const { profilePure } = require('../profiler');

const source = [
  'system',
  'art inner(x:Int)->Int {',
  '  return invoke div(8,x)',
  '}',
  'art outer(y:Int)->Int {',
  '  return invoke add(invoke inner(y),1)',
  '}',
  'return invoke mul(invoke outer(2),3)',
].join('\r\n');

function site(reply) {
  return [reply.step, reply.depth, reply.line, reply.column, reply.operation];
}

test('live CLI steps over calls, honors nested breakpoints and steps out before EOF', { timeout: 15000 }, async t => {
  for (const mode of ['--live', '--live-data']) {
    const child = spawn(process.execPath, ['--permission', '--allow-fs-read=.', require.resolve('./stdin'), mode]);
    t.after(() => { if (child.exitCode === null) child.kill(); });
    const exit = once(child, 'close');
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    async function ask(text) {
      child.stdin.write(text + '\n');
      const reply = await lines.next();
      assert.equal(reply.done, false);
      return JSON.parse(reply.value);
    }
    const root = await ask(JSON.stringify(source));
    assert.equal((await ask('step out')).error, 'NoFrame');
    assert.equal((await ask('step over inner(3)')).error, 'Command');
    assert.deepEqual(await ask('inspect'), root);
    assert.deepEqual(site(await ask('step')), [1,0,8,26,'call']);
    await ask('break 3:17');
    assert.deepEqual(site(await ask('step over')), [6,2,3,17,'div']);
    assert.deepEqual((await ask('stack')).frames.map(f => f.function), ['inner','outer',null]);
    assert.deepEqual((await ask('frame 1')).locals, [{name:'y', type:'Int', value:2}]);
    assert.deepEqual(site(await ask('step out')), [9,1,6,37,'const']);
    assert.equal((await ask('frame 2')).error, 'NoFrame');
    assert.deepEqual(site(await ask('step out')), [10,0,8,35,'const']);
    const end = await ask('step over');
    assert.deepEqual(end, { status:'done', step:11, fuel:9989, value:15 });
    assert.deepEqual(await ask('step out'), end);
    assert.equal((await ask('quit')).status, 'closed');
    assert.equal((await exit)[0], 0);
  }
});

test('over skips same-frame operands and nested calls without running the next expression', t => {
  const reductions = t.mock.method(pure, 'evaluate');
  const h = inspector(source, true);
  h.command('step');
  assert.deepEqual(site(h.command('step over')), [10,0,8,35,'const']);
  assert.deepEqual(reductions.mock.calls.map(c => c.arguments[0].kind), ['div','add']);
  h.command('quit');
  assert.equal(h.command('step over').status, 'closed');
  assert.equal(reductions.mock.callCount(), 2);
  const trace = inspector(source);
  for (const cmd of ['step over','step out']) assert.equal(trace.command(cmd).error, 'Command');
  trace.close();
});

test('over and out preserve first faults, frame ownership and exact fuel', () => {
  const divide = source.replace('outer(2),3', 'outer(0),invoke mul(65536,65536)');
  const exhausted = 'program fn keep(x:Int,i:Int)->Int {\nreturn x\n} return repeat(9998,42,keep)';
  for (const [text, line, code, fn, op] of [
    [divide, 3, 'Division', 'inner', 'div'],
    [exhausted, 2, 'Limit', 'keep', 'param'],
  ]) {
    const profile = profilePure(text);
    for (const command of ['step over','step out']) {
      const h = inspector(text, true);
      if (command === 'step out') {
        h.command('break ' + line);
        assert.equal(h.command('continue').function, fn);
        h.command('clear');
      }
      const failure = h.command(command);
      assert.deepEqual([failure.code,failure.function,failure.operation,failure.line], [code,fn,op,line]);
      assert.equal(failure.fuel, profile.fuel.remaining);
      assert.equal(failure.step, profile.steps);
      assert.equal(failure.code, profile.fault.code);
      assert.throws(() => pure.run(text), e => e.detail.code === code);
      assert.equal(h.command('stack').frames[0].function, fn);
      assert.deepEqual(h.command('step over'), failure);
      assert.deepEqual(h.command('step out'), failure);
      h.close();
    }
  }
});

test('out honors repeated callback breaks and returns to the next caller operand', t => {
  const program = 'system collection N(Int,3) art inc(x:Int,i:Int)->Int {\n' +
    ' return invoke add(x,i)\n} return N().push(2).push(4).push(6).map(inc).at(1)';
  const h = dataInspector(program);
  h.command('break 2');
  assert.equal(h.command('step over').locals[1].value, 0);
  assert.equal(h.command('step out').locals[1].value, 1);
  assert.throws(() => { h.command('frame 1').locals[0].value = 99; }, TypeError);
  h.command('clear');
  const index = h.command('step out');
  assert.deepEqual([index.depth,index.operation,index.column], [0,'const',program.split('\n')[2].lastIndexOf('1')+1]);
  assert.equal(h.command('frame 1').error, 'NoFrame');
  const end = h.command('continue');
  assert.equal(end.value, pure.run(program));
  assert.equal(end.fuel, profilePure(program).fuel.remaining);
  h.close();

  const reductions = t.mock.method(pure,'evaluate');
  const cancel = dataInspector(program);
  cancel.command('break 2');
  cancel.command('step over');
  cancel.command('step out');
  cancel.command('quit');
  assert.equal(reductions.mock.calls.filter(c => c.arguments[0].kind === 'add').length, 1);
  assert.equal(cancel.command('step out').status, 'closed');
});
