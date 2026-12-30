'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawn, spawnSync } = require('node:child_process');
const { createInterface } = require('node:readline');
const { once } = require('node:events');
const { readFileSync } = require('node:fs');
const { run } = require('../../runelle/pure');
const { profilePure } = require('../profiler');
const { inspector } = require('./index');

const cli = ['--permission', '--allow-fs-read=.', require.resolve('./stdin')];
const source = 'system\r\nart tick(total:Int,i:Int)->Int {\r\n\treturn add(total,i)\r\n}\r\nreturn repeat(3,0,tick)';
function invoke(input, status = 0, args = []) {
  const result = spawnSync(process.execPath, [...cli, ...args], { input, encoding: 'utf8', timeout: 10000 });
  assert.equal(result.status, status, result.stderr);
  assert.equal(result.stderr, '');
  return result.stdout.trim().split('\n').map(line => JSON.parse(line));
}

test('CLI answers before EOF, keeps each repeat frame, rewinds and quits', { timeout: 15000 }, async t => {
  const child = spawn(process.execPath, cli);
  t.after(() => { if (child.exitCode === null) child.kill(); });
  const closed = once(child, 'close');
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  async function ask(text) {
    child.stdin.write(text + '\r\n');
    const result = await lines.next();
    assert.equal(result.done, false);
    return JSON.parse(result.value);
  }
  const frame = JSON.stringify(source);
  child.stdin.write(frame.slice(0, 9));
  const start = await ask(frame.slice(9));
  assert.deepEqual(start, { status: 'paused', step: 0, fuel: 10000, line: 5, column: 8,
    operation: 'repeat', function: null, depth: 0, locals: [] });
  assert.deepEqual(await ask('break 3:9'), { status: 'breakpoint', enabled: true, line: 3, column: 9 });
  const first = await ask('continue');
  assert.equal(first.step, 3);
  assert.equal(first.function, 'tick');
  assert.deepEqual(first.locals.map(p => p.value), [0, 0]);
  const second = await ask('continue');
  assert.equal(second.fuel, 9994);
  assert.deepEqual(second.locals, [{ name: 'total', type: 'Int', value: 0 }, { name: 'i', type: 'Int', value: 1 }]);
  assert.deepEqual(await ask('inspect'), second);
  assert.equal((await ask('step')).column, 13);
  assert.deepEqual(await ask('back'), second);
  assert.deepEqual((await ask('continue')).locals.map(p => p.value), [1, 2]);
  assert.deepEqual(await ask('clear'), { status: 'breakpoint', enabled: false });
  assert.deepEqual(await ask('continue'), { status: 'done', step: 12, fuel: 9988, value: 3 });
  assert.deepEqual(await ask('quit'), { status: 'closed' });
  assert.equal((await closed)[0], 0);
});

test('first fault retains the innermost operation and typed lexical environment', () => {
  const text = 'program\nfn f(flag:Bool,x:Int)->Int { return if flag { div(1,x) } else { 9 } }\n' +
    'return add(f(true,0),mul(2147483647,2))';
  const input = [JSON.stringify(text), 'continue', 'inspect', 'back', 'step', 'quit', 'step'].join('\n');
  const output = invoke(input);
  assert.deepEqual(output, invoke(input));
  const [, fault, inspected, previous, again, end] = output;
  assert.equal(output.length, 6);
  assert.equal(fault.code, 'Division');
  assert.equal(fault.operation, 'div');
  assert.equal(fault.line, 2);
  assert.equal(fault.column, text.split('\n')[1].indexOf('div') + 1);
  assert.deepEqual(fault.locals.map(p => p.value), [true, 0]);
  assert.deepEqual(inspected, fault);
  assert.equal(previous.operation, 'param');
  assert.deepEqual(again, fault);
  assert.equal(end.status, 'closed');
});

test('rejected commands cannot execute expressions, alter the cursor or stop on dead branches', () => {
  const text = 'system return if true { -007 } else {\n div(1,0) }';
  const [start, bad, missing, invalid, same, end] = invoke([
    JSON.stringify(text), 'inspect div(2,0)', 'break 2', 'break 0', 'inspect', 'continue',
  ].join('\n'));
  assert.deepEqual([bad.error, missing.error, invalid.error], ['Command', 'NoVisit', 'Command']);
  assert.deepEqual(start, same);
  assert.equal(end.value, -7);
});

test('scalar gate, transport bounds and command cap stop without partial traces', () => {
  for (const [text, error] of [
    ['job greet()', 'Syntax'], ['system access math.twice return twice(1)', 'UnsupportedModules'],
    ['program strings return "x"', 'UnsupportedStrings'], ['program input Bytes return 1', 'UnsupportedBytes'],
    ['program return if true { 1 } else { false }', 'Type'], ['system return add(2,', 'Syntax'],
    [' '.repeat(8193), 'Source'],
  ]) assert.deepEqual(invoke(JSON.stringify(text), 1), [{ status: 'closed', error }]);
  const frame = JSON.stringify('system return 42') + '\n';
  assert.equal(invoke('', 1, ['example.runelle'])[0].error, 'Usage');
  assert.equal(invoke('{"source":"file"}', 1)[0].error, 'SourceFrame');
  assert.equal(invoke(Buffer.from([0xff]), 1)[0].error, 'Encoding');
  assert.equal(invoke('x'.repeat(50000), 1)[0].error, 'FrameLimit');
  assert.equal(invoke(frame + 'x'.repeat(65), 1).at(-1).error, 'FrameLimit');
  const replies = invoke(frame + 'step\n'.repeat(1026), 1);
  assert.equal(replies.length, 1026);
  assert.equal(replies.at(-1).error, 'CommandLimit');
});

test('scalar fixture outcomes and fuel agree with the runtime and existing profiler', () => {
  const { cases } = require('../../compiler/scalar-cases');
  for (const [raw, expected] of cases) {
    const text = raw.startsWith('program') ? raw : 'program ' + raw;
    const before = profilePure(text);
    const result = inspector(text).command('continue');
    assert.equal(result.code ?? result.value, expected, text);
    assert.equal(result.fuel, before.fuel.remaining);
    assert.equal(result.step, before.steps);
    assert.equal(profilePure(text).toJSON(), before.toJSON());
    if (result.status === 'fault') assert.throws(() => run(text), e => e.detail.code === result.code);
    else assert.equal(result.value, run(text));
  }
  const contract = readFileSync('contract.runelle', 'utf8');
  assert.equal(inspector(contract).command('continue').value, run(contract));
});

test('CLI reports the first uncharged visit at fuel exhaustion', () => {
  const text = 'program fn next(x:Int,i:Int)->Int { return x } return repeat(9998,42,next)';
  const [, failure] = invoke(JSON.stringify(text) + '\ncontinue\n');
  assert.equal(failure.code, 'Limit');
  assert.equal(failure.fuel, 0);
  assert.equal(failure.step, 10000);
  assert.equal(failure.locals[1].value, 9997);
  assert.equal(failure.column, text.indexOf('x }') + 1);
});

test('geis and contextual invoke preserve checked sites and fuel in both modes', () => {
  const spell = readFileSync('examples/system/geis-invoke.runelle','utf8');
  const named = 'system art invoke(x:Int)->Int { return x } return invoke invoke(9)';
  for (const source of [spell, named]) {
    const profile = profilePure(source);
    for (const live of [false,true]) {
      const handle = inspector(source,live);
      const start = handle.command('inspect');
      assert.equal(start.column, source === spell ? 15 : named.lastIndexOf('invoke')+1);
      assert.equal(start.operation,'call');
      const result = handle.command('continue');
      assert.equal(result.value,run(source));
      assert.equal(result.step,profile.fuel.used);
      handle.close();
    }
  }
});
