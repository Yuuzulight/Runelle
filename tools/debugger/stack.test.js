'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { once } = require('node:events');
const { spawn, spawnSync } = require('node:child_process');
const { createInterface } = require('node:readline');
const { inspector, dataInspector } = require('./index');
const pure = require('../../runelle/pure');
const { profilePure } = require('../profiler');
const { encodeMessage, createMessageParser } = require('../lsp/protocol');

const args = ['--permission', '--allow-fs-read=.'];
const nested = [
  'system',
  'art inner(x:Int)->Int {',
  '  return invoke div(8,x)',
  '}',
  'art outer(y:Int)->Int {',
  '  return invoke add(invoke inner(y),1)',
  '}',
  'return invoke outer(2)',
].join('\r\n');

test('live stack CLI reads callers before EOF and resumes at the active expression', { timeout: 15000 }, async t => {
  for (const mode of ['--live', '--live-data']) {
    const child = spawn(process.execPath, [...args, require.resolve('./stdin'), mode]);
    t.after(() => { if (child.exitCode === null) child.kill(); });
    const exit = once(child, 'close');
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    async function ask(text) {
      child.stdin.write(text + '\n');
      const reply = await lines.next();
      assert.equal(reply.done, false);
      return JSON.parse(reply.value);
    }
    await ask(JSON.stringify(nested));
    await ask('break 3');
    const pause = await ask('continue');
    const stack = await ask('stack');
    assert.equal(stack.status, 'stack');
    assert.equal(stack.step, pause.step);
    assert.equal(stack.fuel, pause.fuel);
    assert.deepEqual(stack.frames, [
      { depth: 2, function: 'inner', line: 3, column: 17, operation: 'div' },
      { depth: 1, function: 'outer', line: 6, column: 28, operation: 'call' },
      { depth: 0, function: null, line: 8, column: 15, operation: 'call' },
    ]);
    assert.deepEqual((await ask('frame 1')).locals, [{ name: 'y', type: 'Int', value: 2 }]);
    assert.deepEqual((await ask('frame 0')).locals, []);
    assert.equal((await ask('frame 3')).error, 'NoFrame');
    for (const bad of ['frame -1', 'frame 01', 'frame add(0,1)', 'stack now']) {
      assert.equal((await ask(bad)).error, 'Command');
    }
    assert.deepEqual(await ask('inspect'), pause);
    assert.equal((await ask('step')).column, 21);
    const result = await ask('continue');
    assert.equal(result.value, pure.run(nested));
    assert.equal(result.fuel, profilePure(nested).fuel.remaining);
    assert.equal((await ask('stack')).error, 'NoFrame');
    assert.deepEqual(await ask('inspect'), result);
    assert.equal((await ask('quit')).status, 'closed');
    assert.equal((await exit)[0], 0);
  }
});

const callbacks = [
  'system collection N(Int,3) element Box(Empty,Full:N)',
  'art divide(x:Int,i:Int)->Int {',
  '  return invoke div(8,x)',
  '}',
  'art select(b:Box)->Int {',
  '  return match(b){Full(xs)->xs.map(divide).size(),Empty()->0}',
  '}',
  'return invoke select(Box.Full(N().push(2).push(0).push(1)))',
].join('\n');

test('match payload stays in the caller and the first fault retains its exact callback stack', () => {
  const h = dataInspector(callbacks);
  h.command('break 3');
  const first = h.command('continue');
  assert.equal(first.locals[1].value, 0);
  const parent = h.command('frame 1');
  assert.equal(parent.operation, 'map');
  assert.deepEqual(parent.locals.map(x => x.name), ['b','xs']);
  assert.deepEqual(parent.locals[1].value.items, [2,0,1]);
  assert.throws(() => { parent.locals[1].value.items[1] = 1; }, TypeError);
  const second = h.command('continue');
  assert.equal(second.locals[1].value, 1);
  const before = h.command('stack');
  assert.throws(() => { before.frames[0].line = 99; }, TypeError);
  const failure = h.command('continue');
  assert.equal(failure.code, 'Division');
  assert.equal(failure.step, profilePure(callbacks).steps);
  assert.deepEqual(h.command('stack').frames, before.frames);
  assert.deepEqual(h.command('frame 2').locals, second.locals);
  assert.deepEqual(h.command('frame 1').locals, parent.locals);
  assert.deepEqual(h.command('step'), failure);
  h.close();
  assert.equal(h.command('stack').status, 'closed');
});

test('stack reads never evaluate pending code or bypass quit and command limits', t => {
  const reductions = t.mock.method(pure, 'evaluate');
  for (const command of ['quit','limit']) {
    const h = dataInspector(callbacks);
    h.command('break 3');
    h.command('continue');
    const count = reductions.mock.callCount();
    if (command === 'quit') {
      h.command('stack');
      h.command('frame 1');
      h.command('quit');
    } else {
      for (let i = 2; i < 1024; i++) assert.equal(h.command('stack').status, 'stack');
      assert.deepEqual(h.command('frame 1'), { status: 'closed', error: 'CommandLimit' });
    }
    assert.equal(h.command('continue').status, 'closed');
    assert.equal(reductions.mock.callCount(), count);
  }
  const trace = inspector(nested);
  assert.equal(trace.command('stack').error, 'Command');
  assert.equal(trace.command('frame 0').error, 'Command');
  trace.close();
});

test('frame previews truncate shared data and unwinding removes completed callbacks', () => {
  const source = 'program collection N(Int,64) collection Rows(N,2) ' +
    'fn append(a:N,i:Int)->N{return a.push(i)} fn size(row:N,i:Int)->Bool{\nreturn eq(row.size(),64)} ' +
    'fn check(xs:Rows)->Int{return if xs.all(size){\n7}else{0}} ' +
    'fn build(row:N)->Int{return check(Rows().push(row).push(row))} return build(repeat(64,N(),append))';
  const cli = spawnSync(process.execPath, [...args, require.resolve('./stdin'), '--live-data'], {
    input: [JSON.stringify(source), 'break 2', 'continue', 'frame 2', 'quit', ''].join('\n'),
    encoding: 'utf8', timeout: 10000,
  });
  assert.equal(cli.status, 0, cli.stderr);
  const h = dataInspector(source);
  h.command('break 2');
  assert.equal(h.command('continue').function, 'size');
  const rows = h.command('frame 2').locals[0].value;
  assert.deepEqual(JSON.parse(cli.stdout.split('\n')[3]), h.command('frame 2'));
  assert.equal(rows.items[1].omitted, 3);
  assert.equal(rows.items[1].items.length, 61);
  assert.equal(h.command('stack').frames.length, 4);
  h.command('break 3');
  assert.equal(h.command('continue').function, 'check');
  assert.equal(h.command('frame 3').error, 'NoFrame');
  assert.equal(h.command('continue').value, 7);
  h.close();
});

test('LSP CLI keeps debugging outside the editor protocol', () => {
  const messages = [
    { id: 1, method: 'initialize', params: {} },
    { method: 'initialized', params: {} },
    { id: 2, method: 'workspace/executeCommand', params: { command: 'stack' } },
    { id: 3, method: 'shutdown' },
    { method: 'exit' },
  ];
  const input = Buffer.concat(messages.map(msg => encodeMessage({ jsonrpc: '2.0', ...msg })));
  const child = spawnSync(process.execPath, [...args, 'cli.js', 'lsp'], { input, timeout: 10000 });
  assert.equal(child.status, 0, child.stderr.toString());
  const replies = [];
  createMessageParser(msg => replies.push(msg), err => { throw err; }).feed(child.stdout);
  assert.equal(replies[0].result.capabilities.executeCommandProvider, undefined);
  assert.equal(replies[1].error.code, -32601);
  assert.equal(replies[2].result, null);
});

test('the maximum checked stack fits and faults preserve the correct owner after a callback', () => {
  const chain = n => 'program fn f0()->Int{\nreturn 7\n}' +
    Array.from({length: n}, (_,i) => ' fn f' + (i+1) + '()->Int{return f' + i + '()}').join('') +
    ' return f' + n + '()';
  const h = inspector(chain(62), true);
  h.command('break 2');
  assert.equal(h.command('continue').depth, 63);
  assert.equal(h.command('stack').frames.length, 64);
  assert.equal(h.command('frame 63').function, 'f0');
  assert.equal(h.command('frame 64').error, 'NoFrame');
  h.close();
  assert.throws(() => inspector(chain(63), true), e => e.detail.code === 'Limit');

  const storage = 'program collection N(Int,64) fn push(a:N,i:Int)->N{return a.push(i)} ' +
    'fn copy(v:Int,i:Int)->Int{return v} fn use(a:N,b:N)->Int{return b.map(copy).size()} ' +
    'return use(repeat(63,N(),push),repeat(64,N(),push))';
  const limit = 'program fn keep(x:Int,i:Int)->Int{return x} return repeat(9998,1,keep)';
  for (const [source, code, fn, owner] of [
    [storage, 'Storage', 'use', 'map'], [limit, 'Limit', 'keep', 'param'],
  ]) {
    const handle = dataInspector(source);
    const fault = handle.command('continue');
    assert.equal(fault.code, code);
    assert.equal(fault.fuel, profilePure(source).fuel.remaining);
    const frames = handle.command('stack').frames;
    assert.deepEqual(frames.map(f => f.function), [fn, null]);
    assert.equal(frames[0].operation, owner);
    assert.deepEqual(handle.command('inspect'), fault);
    handle.close();
  }
});
