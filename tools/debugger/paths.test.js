'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createInterface } = require('node:readline');
const { inspector, dataInspector } = require('./index');
const pure = require('../../runelle/pure');
const { profilePure } = require('../profiler');

const source = [
  'system',
  'form Row(n:Int,ok:Bool)',
  'collection Rows(Row,2)',
  'element Box(Empty,Full:Rows)',
  'art divide(x:Int)->Int {',
  '  return invoke div(8,x)',
  '}',
  'art use(box:Box)->Int {',
  '  return match(box){Full(xs)->invoke divide(xs.at(0).n),Empty()->0}',
  '}',
  'return invoke use(Box.Full(Rows().push(Row(2,true)).push(Row(0,false))))',
].join('\r\n');

test('live data CLI reads the active variant and scoped caller values before EOF', { timeout: 15000 }, async t => {
  const child = spawn(process.execPath, ['--permission','--allow-fs-read=.',require.resolve('./stdin'),'--live-data']);
  t.after(() => { if (child.exitCode === null) child.kill(); });
  const exit = once(child,'close');
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  async function ask(text) {
    child.stdin.write(text + '\n');
    const reply = await lines.next();
    assert.equal(reply.done, false);
    return JSON.parse(reply.value);
  }
  await ask(JSON.stringify(source));
  await ask('break 6:17');
  const pause = await ask('continue');
  assert.equal(pause.step, 18);
  assert.deepEqual(await ask('frame 1 box.Full[1].ok'), {
    status:'value', step:18, fuel:9982, line:9, column:38, operation:'call', function:'use',
    depth:1, path:'box.Full[1].ok', type:'Bool', value:false,
  });
  assert.equal((await ask('frame 1 xs[1].n')).value, 0);
  assert.equal((await ask('frame 1 box')).value.variant, 'Full');
  assert.equal((await ask('frame 2 x')).value, 2);
  assert.equal((await ask('frame 2 xs')).error, 'NoValue');
  assert.equal((await ask('frame 3 x')).error, 'NoFrame');
  assert.equal((await ask('frame 1 xs[2]')).error, 'NoValue');
  assert.equal((await ask('frame 1 xs.at(0)')).error, 'Command');
  assert.deepEqual(await ask('inspect'), pause);
  const end = await ask('step out');
  assert.deepEqual(end, {status:'done', value:pure.run(source), step:21, fuel:profilePure(source).fuel.remaining});
  assert.equal((await ask('frame 1 box')).error, 'NoFrame');
  assert.equal((await ask('quit')).status, 'closed');
  assert.equal((await exit)[0], 0);
});

test('each selected subtree has its own 128-value budget and never aliases paused state', () => {
  const text = 'program collection N(Int,64) collection Rows(N,2) struct Table(rows:Rows) ' +
    'fn append(a:N,i:Int)->N{return a.push(i)} fn read(t:Table,last:Int)->Int{\n' +
    'return add(t.rows.at(1).at(63),last)} fn share(row:N)->Int{return read(Table(Rows().push(row).push(row)),2)} ' +
    'return share(repeat(64,N(),append))';
  const h = dataInspector(text);
  h.command('break 2');
  const paused = h.command('continue');
  assert.equal(paused.locals[1].omitted, true);
  assert.equal(h.command('frame 2 last').value, 2);
  const table = h.command('frame 2 t');
  assert.equal(table.value.items[0].value.items[1].omitted, 4);
  const row = h.command('frame 2 t.rows[1]');
  assert.equal(row.type, 'N');
  assert.equal(row.value.items.length, 64);
  assert.throws(() => { row.value.items[63] = 99; }, TypeError);
  assert.throws(() => { row.value = false; }, TypeError);
  assert.equal(h.command('frame 2 t.rows[1][63]').value, 63);
  assert.deepEqual(h.command('inspect'), paused);
  const result = h.command('continue');
  assert.equal(result.value, 65);
  assert.equal(result.step, profilePure(text).steps);
  h.close();
});

test('only declared names and literal selectors resolve, with no fallback to object properties', () => {
  const h = dataInspector('program struct S(__proto__:Int,constructor:Bool) enum E(None,Some:Int) ' +
    'fn check(v:S,e:E)->Int{\nreturn v.__proto__} return check(S(9,true),E.None())');
  h.command('break 2');
  const pause = h.command('continue');
  assert.equal(h.command('frame 1 v.__proto__').value, 9);
  assert.equal(h.command('frame 1 v.constructor').value, true);
  for (const path of ['v.fields','v.toString','v.constructor.name','v[0]','e.None','e.Some','e.tag','missing']) {
    assert.deepEqual(h.command('frame 1 ' + path), {status:'error', error:'NoValue'});
  }
  for (const path of ['v..a','v.','v.0','v[00]','v[-1]','v[i]','v[100]','v[0]x','v[0:1]',
    'v.__proto__=3','read()','a + b','x '.repeat(30),'x'.repeat(57),'v\n']) {
    assert.deepEqual(h.command('frame 1 ' + path), {status:'error', error:'Command'});
  }
  assert.deepEqual(h.command('inspect'), pause);
  assert.equal(h.command('continue').value, 9);
  h.close();
  for (const live of [true,false]) {
    const scalar = inspector('program return 1', live);
    assert.equal(scalar.command('frame 0 x').error, 'Command');
    scalar.close();
  }
});

test('inspection preserves the first fault, its owner, and the last uncharged visit', () => {
  const bad = source.replace('divide(xs.at(0).n)', 'divide(xs.at(1).n)');
  const limit = 'program struct Box(n:Int) fn keep(b:Box,i:Int)->Box{return b} return repeat(9998,Box(7),keep).n';
  for (const [text, code, path, value] of [
    [bad,'Division','frame 1 box.Full[1].n',0], [limit,'Limit','frame 1 b.n',7],
  ]) {
    const h = dataInspector(text);
    const fault = h.command('continue');
    assert.equal(fault.code, code);
    assert.equal(fault.fuel, profilePure(text).fuel.remaining);
    assert.throws(() => pure.run(text), e => e.detail.code === code);
    const stack = h.command('stack');
    assert.equal(h.command(path).value, value);
    assert.equal(h.command(path + '.bad').error, 'NoValue');
    assert.deepEqual(h.command('stack'), stack);
    assert.deepEqual(h.command('step over'), fault);
    h.close();
  }
});

test('read requests spend command budget and never reduce pending expressions during cancellation', t => {
  const reductions = t.mock.method(pure, 'evaluate');
  for (const quit of [true,false]) {
    const h = dataInspector(source);
    h.command('break 6');
    h.command('continue');
    const before = reductions.mock.callCount();
    const path = 'frame 1 xs[0].n';
    for (let i = 0; i < (quit ? 1 : 1022); i++) assert.equal(h.command(path).value, 2);
    if (quit) assert.equal(h.command('quit').status, 'closed');
    else assert.deepEqual(h.command(path), {status:'closed', error:'CommandLimit'});
    assert.equal(h.command(path).status, 'closed');
    assert.equal(h.command('continue').status, 'closed');
    assert.equal(reductions.mock.callCount(), before);
  }
  assert.ok(reductions.mock.calls.every(c => c.arguments[0].kind !== 'div'));
});
