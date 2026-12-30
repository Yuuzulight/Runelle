'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawn, spawnSync } = require('node:child_process');
const { createInterface } = require('node:readline');
const { once } = require('node:events');
const pure = require('../../runelle/pure');
const { profilePure } = require('../profiler');
const { inspector } = require('./index');

const cli = ['--permission', '--allow-fs-read=.', require.resolve('./stdin'), '--live'];
const tick = 'system\r\nart tick(total:Int,i:Int)->Int {\r\n\treturn add(total,i)\r\n}\r\nreturn repeat(3,0,tick)';

test('live CLI pauses before EOF, resumes successive frames, and stops deterministically', { timeout: 15000 }, async t => {
  const child = spawn(process.execPath, cli);
  t.after(() => { if (child.exitCode === null) child.kill(); });
  const closed = once(child, 'close');
  const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  async function ask(text) {
    child.stdin.write(text + '\n');
    const reply = await replies.next();
    assert.equal(reply.done, false);
    return JSON.parse(reply.value);
  }
  const start = await ask(JSON.stringify(tick));
  assert.equal(start.step, 0);
  assert.equal(start.fuel, 10000);
  assert.deepEqual(await ask('break 3:9'), { status: 'breakpoint', enabled: true, line: 3, column: 9 });
  const first = await ask('continue');
  assert.equal(first.function, 'tick');
  assert.equal(first.step, 3);
  assert.deepEqual(first.locals, [{ name: 'total', type: 'Int', value: 0 }, { name: 'i', type: 'Int', value: 0 }]);
  for (const bad of ['back', 'break 0', 'inspect add(1,2)', 'continue now']) {
    assert.equal((await ask(bad)).error, 'Command');
  }
  assert.deepEqual(await ask('inspect'), first);
  assert.equal((await ask('step')).column, 13);
  assert.deepEqual((await ask('continue')).locals.map(p => p.value), [0, 1]);
  assert.deepEqual((await ask('continue')).locals.map(p => p.value), [1, 2]);
  const end = await ask('continue');
  assert.deepEqual(end, { status: 'done', step: 12, fuel: 9988, value: 3 });
  assert.deepEqual(await ask('step'), end);
  assert.deepEqual(await ask('continue'), end);
  assert.deepEqual(await ask('quit'), { status: 'closed' });
  assert.equal((await closed)[0], 0);
});

test('suspension and cancellation prevent later operations from running', t => {
  const reductions = t.mock.method(pure, 'evaluate');
  const text = 'system return add(mul(3,4),\n div(1,0))';
  const session = inspector(text, true);
  assert.equal(reductions.mock.callCount(), 0);
  session.command('break 2');
  const paused = session.command('continue');
  assert.equal(paused.operation, 'div');
  assert.deepEqual(reductions.mock.calls.map(c => c.arguments[0].kind), ['mul']);
  assert.deepEqual(session.command('inspect'), paused);
  assert.equal(session.command('step').operation, 'const');
  assert.equal(session.command('step').operation, 'const');
  assert.equal(reductions.mock.callCount(), 1);
  assert.deepEqual(session.command('quit'), { status: 'closed' });
  assert.deepEqual(session.command('continue'), { status: 'closed' });
  assert.equal(reductions.mock.callCount(), 1);
});

test('live breakpoints are static, with lazy branches and inactive contracts', () => {
  const text = 'program fn f(flag:Bool)->Int\n requires flag\n { return if flag { 7 } else {\n div(1,0) } }\nreturn f(true)';
  const session = inspector(text, true);
  assert.equal(session.command('break 2').error, 'NoSite');
  assert.equal(session.command('break 4').enabled, true);
  assert.equal(session.command('continue').value, 7);
  const faulting = inspector(text.replace('f(true)', 'f(false)'), true);
  faulting.command('break 4');
  const pause = faulting.command('continue');
  assert.deepEqual(pause.locals, [{ name: 'flag', type: 'Bool', value: false }]);
  pause.locals[0].value = true;
  const fault = faulting.command('continue');
  assert.equal(fault.code, 'Division');
  assert.equal(fault.line, 4);
  assert.equal(fault.locals[0].value, false);
  assert.deepEqual(faulting.command('step'), fault);
});

test('all scalar fixtures agree with independent interpreter and profiler outcomes, frames and fuel', () => {
  const { cases } = require('../../compiler/scalar-cases');
  for (const [raw, expected] of cases) {
    const text = raw.startsWith('program') ? raw : 'program ' + raw;
    const report = profilePure(text);
    const live = inspector(text, true);
    const replay = inspector(text);
    assert.deepEqual(live.initial, replay.initial);
    const result = live.command('continue');
    assert.deepEqual(result, replay.command('continue'), text);
    assert.equal(result.step, report.steps);
    assert.equal(result.fuel, report.fuel.remaining);
    assert.equal(result.code ?? result.value, expected);
    if (report.status === 'fault') {
      assert.equal(result.code, report.fault.code);
      assert.throws(() => pure.run(text), e => e.detail.code === result.code);
    } else {
      assert.equal(result.value, report.value);
      assert.equal(result.value, pure.run(text));
    }
  }
});

test('every stop matches the recorded visit for nested calls, repeat and first faults', () => {
  for (const text of [tick,
    'system art flip(b:Bool,i:Int)->Bool { return not(b) } return repeat(4,false,flip)',
    'program fn f(x:Int)->Int { return div(1,x) } fn g(y:Int)->Int { return f(y) } return add(g(0),mul(65536,65536))',
    'program fn f(x:Int,i:Int)->Int { return x } return repeat(10001,div(1,0),f)',
    'program return if lt(-1,0) { eq(div(-7,2),-3) } else { eq(div(1,0),0) }']) {
    const live = inspector(text, true);
    const replay = inspector(text);
    let stop = live.initial;
    assert.deepEqual(stop, replay.initial);
    while (stop.status === 'paused') {
      stop = live.command('step');
      assert.deepEqual(stop, replay.command('step'), text);
    }
    assert.ok(['done', 'fault'].includes(stop.status));
  }
});

test('live CLI enforces checked scalar, framing, command and fuel limits', () => {
  function invoke(input, status, extra = []) {
    const result = spawnSync(process.execPath, [...cli, ...extra], { input, encoding: 'utf8', timeout: 10000 });
    assert.equal(result.status, status, result.stderr);
    return JSON.parse(result.stdout.trim().split('\n').at(-1));
  }
  assert.equal(invoke('', 1, ['extra']).error, 'Usage');
  assert.equal(invoke('{"source":"program return 1"}', 1).error, 'SourceFrame');
  assert.equal(invoke('"job greet()"', 1).error, 'Syntax');
  assert.equal(invoke('"program input Bytes return 1"', 1).error, 'UnsupportedBytes');
  assert.equal(invoke('"system return if true { 1 } else { false }"', 1).error, 'Type');
  const frame = JSON.stringify(tick) + '\n';
  assert.equal(invoke(frame + 'x'.repeat(65), 1).error, 'FrameLimit');
  assert.equal(invoke(frame + 'inspect\n'.repeat(1025), 1).error, 'CommandLimit');
  const text = 'program fn next(x:Int,i:Int)->Int { return x } return repeat(9998,42,next)';
  const exhausted = invoke(JSON.stringify(text) + '\ncontinue\n', 0);
  assert.equal(exhausted.code, 'Limit');
  assert.equal(exhausted.step, 10000);
  assert.equal(exhausted.fuel, 0);
  assert.equal(exhausted.locals[1].value, 9997);
});
