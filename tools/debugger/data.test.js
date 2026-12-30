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

function checkOutcome(source, expected) {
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
  return result;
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

async function interactive(t, source, commands, mode = '--live-data') {
  const childProcess = spawn(process.execPath, [...cli, mode]);
  t.after(() => { if (childProcess.exitCode === null) childProcess.kill(); });
  const exit = once(childProcess, 'close');
  const lines = createInterface({ input: childProcess.stdout })[Symbol.asyncIterator]();
  const replies = [];
  for (const command of [JSON.stringify(source), ...commands, 'quit']) {
    childProcess.stdin.write(command + '\n');
    const reply = await lines.next();
    assert.equal(reply.done, false);
    replies.push(JSON.parse(reply.value));
  }
  assert.equal((await exit)[0], 0);
  return replies;
}

test('live data CLI steps through typed fold callbacks and resumes at exact field and method sites', { timeout: 15000 }, async t => {
  const [start, set, first, again, child, second, clear, done, closed] = await interactive(t, rows,
    ['break 5:17', 'continue', 'inspect', 'step', 'continue', 'clear', 'continue']);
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
    checkOutcome(source, expected);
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
    ['program collection N(Int,2) collection Tiny(Int,1) fn id(x:Int,i:Int)->Int{return x} ' +
      'return if true {0} else {N().map(Tiny,id).size()}', 'Capacity'],
    ['program collection N(Int,2) fn id<T>(x:T)->T{return x} return N().map(id).size()', 'GenericCallback'],
    ['program collection N(Int,2) return N().filter(missing).size()', 'Unknown'],
    ['program enum E(A,B) return match(E.A()){A()->0}', 'NonExhaustive'],
    ['program enum E(A:Int) fn dead(x:E)->Int{return match(x){A(x)->1}} return 0', 'Duplicate'],
    ['program collection N(Int,2) enum E(A,B) fn p(v:Int,i:Int)->Int{return v} ' +
      'return match(E.A()){A()->0,B()->N().filter(p).size()}', 'Type'],
    ['program collection N(Int,2) return N().any(missing)', 'Unknown'],
    ['program collection N(Int,2) fn bad(x:Int,i:Int)->Int{return x} return N().all(bad)', 'Type'],
  ]) assert.deepEqual(invoke(source, ['continue'], 1), [{ status: 'closed', error }]);
  const [start, back, edit, current] = invoke(rows, ['back', 'inspect row.n', 'inspect']);
  assert.equal(back.error, 'Command');
  assert.equal(edit.error, 'Command');
  assert.deepEqual(start, current);
  assert.equal(invoke(rows, ['inspect'.repeat(10)], 1).at(-1).error, 'FrameLimit');
});

const nested = [
  'system',
  'element Flag(Off,On:Bool)',
  'element Box(Empty,Full:Flag)',
  'art select(box:Box)->Int {',
  '  return add(match(box){',
  '    Full(f)->match(f){',
  '      On(b)->if b { 40 } else { div(1,0) },',
  '      Off()->1 },',
  '    Empty()->div(2,0) },',
  '    2)',
  '}',
  'return select(generate Box.Full(Flag.On(true)))',
].join('\r\n');

test('live CLI scopes nested payloads in reordered match arms before EOF', { timeout: 15000 }, async t => {
  const [, , outer, , inner, same, flag, , after, , done] = await interactive(t, nested,
    ['break 6', 'continue', 'break 7:14', 'continue', 'inspect', 'step', 'break 10', 'continue', 'clear', 'continue']);
  assert.equal(outer.operation, 'match');
  assert.equal(outer.column, 14);
  assert.deepEqual(outer.locals.map(x => x.name), ['box', 'f']);
  assert.equal(outer.locals[1].value.variant, 'On');
  assert.equal(inner.operation, 'if');
  assert.equal(inner.depth, 1);
  assert.equal(inner.function, 'select');
  assert.deepEqual(inner.locals[2], { name: 'b', type: 'Bool', value: true });
  assert.deepEqual(same, inner);
  assert.equal(flag.operation, 'param');
  assert.equal(flag.step, inner.step + 1);
  assert.deepEqual(after.locals.map(x => x.name), ['box']);
  assert.equal(done.value, 42);
  assert.equal(done.step, profilePure(nested).steps);
});

test('a paused payload remains immutable and quitting skips the selected fault', t => {
  const reductions = t.mock.method(pure, 'evaluate');
  const session = dataInspector(nested.replace('On(true)', 'On(false)'));
  session.command('break 7');
  const stop = session.command('continue');
  assert.throws(() => { stop.locals[1].value.items[0] = true; }, TypeError);
  assert.equal(stop.locals[2].value, false);
  assert.equal(session.command('step').operation, 'param');
  assert.equal(session.command('step').operation, 'div');
  assert.equal(session.command('quit').status, 'closed');
  assert.equal(session.command('continue').status, 'closed');
  assert.ok(reductions.mock.calls.every(c => c.arguments[0].kind !== 'div'));
});

test('match subject, selected faults and payload fuel boundaries match interpreter and profile', () => {
  const fuel = n => 'program enum E(A:Int) fn keep(x:Int,i:Int)->Int{return x} ' +
    'return match(E.A(repeat(' + n + ',7,keep))){A(x)->x}';
  for (const [source, expected] of [
    [nested, 42],
    [nested.replace('On(true)', 'On(false)'), 'Division'],
    [nested.replace('Flag.On(true)', 'Flag.Off()'), 3],
    ['program enum E(A:Int,B) return match(E.A(div(1,0))){B()->3,A(n)->mul(65536,65536)}', 'Division'],
    ['program enum E(A:Int,B) return match(E.A(0)){B()->3,A(n)->mul(65536,65536)}', 'Overflow'],
    ['program collection N(Int,3) enum E(A:N) return match(E.A(N().push(9))){A(ns)->ns.at(0)}', 9],
    ['program enum E(A:Int) fn f(x:E)->Int ensures match(x){A(n)->eq(result,n)} ' +
      '{return match(x){A(n)->n}} return f(E.A(4))', 4],
    [fuel(9994), 7], [fuel(9995), 'Limit'],
  ]) {
    const end = checkOutcome(source, expected);
    if (expected === 'Limit') {
      assert.equal(end.operation, 'param');
      assert.deepEqual(end.locals, [{ name: 'x', type: 'Int', value: 7 }]);
    }
  }
});

function predicate(method) {
  return [
    'system',
    'form Row(n:Int)',
    'collection Rows(Row,3)',
    'art test(row:Row,i:Int)->Bool {',
    '  return if eq(i,2) { eq(div(1,0),0) } else { ' +
      (method === 'any' ? 'eq(row.n,7)' : 'not(eq(row.n,7))') + ' }',
    '}',
    'art run(xs:Rows)->Int {',
    '  return if xs.' + method + '(test) {',
    '    1 } else { 0 }',
    '}',
    'return run(Rows().push(Row(3)).push(Row(7)).push(Row(9)))',
  ].join('\r\n');
}

test('live predicates suspend before EOF, short-circuit and return to the caller scope', { timeout: 15000 }, async t => {
  for (const method of ['any', 'all']) {
    const source = predicate(method);
    const [, , op, , first, same, step, second, , caller, done] = await interactive(t, source,
      ['break 8:16', 'continue', 'break 5', 'continue', 'inspect', 'step', 'continue', method === 'any' ? 'break 9:5' : 'break 9:16', 'continue', 'continue']);
    assert.equal(op.operation, method);
    assert.equal(first.function, 'test');
    assert.equal(first.depth, 2);
    assert.deepEqual(first.locals, [
      { name: 'row', type: 'Row', value: { type: 'Row', items: [{ name: 'n', value: 3 }] } },
      { name: 'i', type: 'Int', value: 0 },
    ]);
    assert.deepEqual(first, same);
    assert.equal(step.operation, 'eq');
    assert.equal(second.locals[0].value.items[0].value, 7);
    assert.equal(second.locals[1].value, 1);
    assert.equal(caller.function, 'run');
    assert.deepEqual(caller.locals.map(local => local.name), ['xs']);
    assert.equal(done.value, pure.run(source));
    assert.equal(done.step, profilePure(source).steps);
  }
});

test('quitting a suspended predicate discards pending operations and preserves immutable views', t => {
  const reductions = t.mock.method(pure, 'evaluate');
  for (const method of ['any', 'all']) {
    const session = dataInspector(predicate(method));
    session.command('break 5');
    const first = session.command('continue');
    assert.throws(() => { first.locals[0].value.items[0].value = 7; }, TypeError);
    assert.deepEqual(session.command('inspect'), first);
    assert.equal(session.command('quit').status, 'closed');
    assert.equal(session.command('continue').status, 'closed');
  }
  assert.ok(reductions.mock.calls.every(c => c.arguments[0].kind !== 'eq'));
});

test('predicate results and fuel match at each decisive index, empty and no-hit paths, and first faults', () => {
  for (const method of ['any', 'all']) {
    const decisive = method === 'any';
    const prefix = 'program collection Flags(Bool,4) fn test(v:Bool,i:Int)->Bool{return v} return Flags()';
    for (const position of [-1, 0, 1, 2, 3, 4]) {
      const receiver = Array.from({ length: position === -1 ? 0 : 4 },
        (_, i) => '.push(' + (i === position ? decisive : !decisive) + ')').join('');
      const result = checkOutcome(prefix + receiver + '.' + method + '(test)',
        position >= 0 && position < 4 ? decisive : !decisive);
      assert.equal(result.step, position === -1 ? 2 : 10 + Math.min(position + 1, 4));
    }
    const source = predicate(method).replace('Row(7)', 'Row(6)');
    const fault = checkOutcome(source, 'Division');
    assert.equal(fault.function, 'test');
    assert.equal(fault.locals[1].value, 2);
    checkOutcome(source.replace('div(1,0)', 'add(2147483647,1)'), 'Overflow');
    // The receiver is strict even if its first item would decide the result.
    const strict = prefix + '.push(' + decisive + ').push(eq(div(1,0),0)).' + method + '(test)';
    assert.equal(checkOutcome(strict, 'Division').function, null);
  }
});

test('a decisive last charge avoids a second callback while a nondecisive result exhausts fuel', () => {
  for (const method of ['any', 'all']) {
    const decisive = method === 'any';
    const build = first => 'program collection F(Bool,2) fn keep(v:Bool,i:Int)->Bool{return v} ' +
      'fn test(v:Bool,i:Int)->Bool{return repeat(9991,v,keep)} return F().push(' +
      first + ').push(true).' + method + '(test)';
    assert.equal(checkOutcome(build(decisive), decisive).fuel, 0);
    const fault = checkOutcome(build(!decisive), 'Limit');
    assert.equal(fault.fuel, 0);
    assert.equal(fault.function, 'test');
    assert.equal(fault.locals[1].value, 1);
  }
});

const pipeline = [
  'system',
  'form Item(n:Int)',
  'collection Items(Item,3)',
  'collection Numbers(Int,4)',
  'art keep(x:Item,i:Int)->Bool {',
  '  return not(eq(i,1))',
  '}',
  'art number(x:Item,i:Int)->Int {',
  '  return add(x.n,i)',
  '}',
  'art inspect(xs:Numbers)->Int {',
  '  return xs.push(5).at(1)',
  '}',
  'return inspect(Items().push(Item(3)).push(Item(4)).push(Item(7)).filter(keep).map(Numbers,number))',
].join('\r\n');

test('live filter and typed map suspend before EOF with distinct indices and complete output', { timeout: 15000 }, async t => {
  const [, , a, b, c, , d, same, step, e, , output, result] = await interactive(t, pipeline,
    ['break 6', 'continue', 'continue', 'continue', 'break 9', 'continue', 'inspect', 'step',
      'continue', 'break 12', 'continue', 'continue']);
  assert.deepEqual([a,b,c,d,e].map(stop => [
    stop.function, stop.locals[0].value.items[0].value, stop.locals[1].value,
  ]), [['keep',3,0], ['keep',4,1], ['keep',7,2], ['number',3,0], ['number',7,1]]);
  assert.deepEqual(same, d);
  assert.equal(step.operation, 'field');
  assert.equal(output.function, 'inspect');
  assert.deepEqual(output.locals, [{ name: 'xs', type: 'Numbers', value: { type: 'Numbers', items: [3,8] } }]);
  assert.equal(result.value, 8);
  assert.equal(result.value, pure.run(pipeline));
  assert.equal(result.step, profilePure(pipeline).steps);
});

test('partial builders stay private, cancellation skips later callbacks and output cannot mutate execution', t => {
  const reductions = t.mock.method(pure, 'evaluate');
  for (const line of [6,9]) {
    const session = dataInspector(pipeline);
    session.command('break ' + line);
    session.command('continue');
    const pause = session.command('continue');
    assert.deepEqual(pause.locals.map(x => x.name), ['x','i']);
    assert.throws(() => { pause.locals[0].value.items[0].value = -1; }, TypeError);
    const before = reductions.mock.callCount();
    session.command('quit');
    assert.equal(session.command('continue').status, 'closed');
    assert.equal(reductions.mock.callCount(), before);
  }
  assert.equal(reductions.mock.calls.filter(c => c.arguments[0].kind === 'add').length, 1);
  const session = dataInspector(pipeline);
  session.command('break 12');
  const output = session.command('continue');
  assert.throws(() => { output.locals[0].value.items[1] = 0; }, TypeError);
  assert.equal(session.command('continue').value, 8);
});

test('typed map and filter preserve nested values, source versions, capacity and exact fuel', () => {
  const prefix = 'program collection N(Int,2) fn copy(x:Int,i:Int)->Int{return x} ';
  const nested = prefix.replace('fn copy', 'collection Rows(N,2) fn copy') +
    'fn keep(x:Int,i:Int)->Bool{return lt(0,x)} fn clean(row:N,i:Int)->N{return row.filter(keep).map(copy)} ' +
    'fn see(xs:Rows)->Int{return add(mul(xs.at(0).size(),10),xs.map(clean).at(0).at(0))} ' +
    'return see(Rows().push(N().push(-1).push(7)))';
  checkOutcome(nested, 27);
  checkOutcome(prefix + 'return N().map(copy).size()', 0);
  checkOutcome(prefix + 'return N().push(1).push(2).map(N,copy).push(3).size()', 'Capacity');
  checkOutcome(prefix + 'return N().push(1).map(N,copy).at(0)', 1);
  checkOutcome(pipeline.replace('filter(keep)', 'filter(keep).filter(keep)').replace('at(1)', 'at(0)'), 3);
  for (const method of ['map','filter']) {
    const build = n => 'program collection F(Bool,2) fn flag(v:Bool,i:Int)->Bool{return v} ' +
      'fn keep(a:F,i:Int)->F{return a} return repeat(' + n + ',F().push(true).push(false),keep).' +
      method + '(flag).size()';
    assert.equal(checkOutcome(build(9989), method === 'map' ? 2 : 1).fuel, 0);
    assert.equal(checkOutcome(build(9990), 'Limit').locals[1].value, 1);
  }
  for (const [file, expected] of [['visible-width',5], ['end-offsets',true]]) {
    checkOutcome(readFileSync(require.resolve('../../examples/iterators/' + file + '.runelle'), 'utf8'), expected);
  }
});

test('retention spends shared storage after callback success and attributes first faults to the right frame', () => {
  const budget = (method, n, body) => 'program collection N(Int,64) fn append(a:N,i:Int)->N{return a.push(i)} ' +
    'fn choose(v:Int,i:Int)->' + (method === 'map' ? 'Int' : 'Bool') + '{return ' + body + '} ' +
    'fn count(pad:N,xs:N)->Int{return xs.' + method + '(choose).size()} ' +
    'return count(repeat(' + n + ',N(),append),repeat(64,N(),append))';
  // The two receivers spend 1953 + 2080 slots at n=62 and all 4096 at n=63.
  checkOutcome(budget('filter',62,'lt(i,63)'), 63);
  checkOutcome(budget('filter',63,'false'), 0);
  for (const method of ['map','filter']) {
    const value = method === 'map' ? 'v' : 'true';
    const fault = method === 'map' ? 'div(1,0)' : 'eq(div(1,0),0)';
    const last = checkOutcome(budget(method,62,value), 'Storage');
    assert.equal(last.function, 'count');
    assert.equal(last.operation, method);
    const first = checkOutcome(budget(method,63,'if eq(i,0) {' + value + '} else {' + fault + '}'), 'Storage');
    assert.equal(first.operation, method);
    const callback = checkOutcome(budget(method,63,fault), 'Division');
    assert.equal(callback.function, 'choose');
    assert.equal(callback.locals[1].value, 0);
  }
});

const spellPipeline = [
  'system',
  'collection N(Int,3)',
  'art build()->N { return N().push(1).push(2) }',
  'art change(invoke:Int,i:Int)->Int',
  '  geis invoke eq(invoke div(1,0),0)',
  '  ensures invoke eq(result,invoke)',
  '{ return invoke add(invoke,i) }',
  'art keep(x:Int,i:Int)->Bool { return invoke lt(0,x) }',
  'art valid(x:Int,i:Int)->Bool { return invoke lt(x,4) }',
  'art sum(a:Int,x:Int,i:Int)->Int { return invoke add(a,x) }',
  'return invoke build().map(change).filter(keep).all(valid)',
].join('\r\n');

test('live CLI steps from postfix sites to the marked receiver and skips contracts before EOF', { timeout: 15000 }, async t => {
  const replies = await interactive(t, spellPipeline, [
    'step', 'step', 'step', 'break 7:17', 'break 5', 'break 6', 'break 7:10', 'break 11:8',
    'inspect', 'continue', 'step', 'continue', 'break 8:45', 'continue', 'break 9:46', 'continue',
    'clear', 'continue',
  ]);
  const sites = replies.slice(0,4).map(r => [r.operation, r.line, r.column, r.step]);
  assert.deepEqual(sites, [['all',11,48,0], ['filter',11,35,1], ['map',11,23,2], ['call',11,15,3]]);
  assert.equal(replies[4].enabled, true);
  for (const invalid of replies.slice(5,9)) assert.deepEqual(invalid, { status: 'error', error: 'NoSite' });
  assert.deepEqual(replies[9], replies[3]);
  const [, first, param, second, , filtered, , checked, , end, closed] = replies.slice(9);
  assert.deepEqual([first, param, second, filtered, checked].map(r =>
    [r.line, r.column, r.function, r.locals[1].value]), [
    [7,17,'change',0], [7,21,'change',0], [7,17,'change',1], [8,45,'keep',0], [9,46,'valid',0],
  ]);
  assert.deepEqual(param.locals[0], { name: 'invoke', type: 'Int', value: 1 });
  assert.equal(end.value, pure.run(spellPipeline));
  assert.equal(end.fuel, profilePure(spellPipeline).fuel.remaining);
  assert.equal(closed.status, 'closed');
});

test('live scalar and data CLI agree on a split marker, first fault and inactive geis', { timeout: 15000 }, async t => {
  const source = [
    'system', 'art invoke(geis:Int)->Int', '  geis false', '{ return invoke div(1,geis) }',
    'return invoke', '\tadd(invoke invoke(0),invoke mul(65536,65536))',
  ].join('\r\n');
  const profile = profilePure(source);
  assert.throws(() => pure.run(source), e => e.detail.code === 'Division');
  for (const mode of ['--live', '--live-data']) {
    const [start, marker, clause, call, , stop, end, same] = await interactive(t, source,
      ['break 5', 'break 3', 'step', 'break 4:17', 'continue', 'continue', 'inspect'], mode);
    assert.deepEqual([start.operation,start.line,start.column], ['add',6,2]);
    assert.equal(marker.error, 'NoSite');
    assert.equal(clause.error, 'NoSite');
    assert.deepEqual([call.operation,call.line,call.column], ['call',6,13]);
    assert.deepEqual([stop.operation,stop.line,stop.column,stop.function], ['div',4,17,'invoke']);
    assert.deepEqual([end.code,end.line,end.column], ['Division',4,17]);
    assert.equal(end.code, profile.fault.code);
    assert.equal(end.step, profile.steps);
    assert.equal(end.fuel, profile.fuel.remaining);
    assert.deepEqual(same, end);
  }
  const [trace, fault, rewind] = invoke(source, ['continue', 'back'], 0, []);
  assert.equal(trace.column, 2);
  assert.equal(fault.code, 'Division');
  assert.equal(rewind.status, 'paused');
});

test('spell callback cancellation leaves pending reductions untouched and preserves checked identifier roles', t => {
  const reductions = t.mock.method(pure, 'evaluate');
  const session = dataInspector(spellPipeline);
  session.command('break 7:17');
  const stop = session.command('continue');
  assert.equal(stop.operation, 'add');
  assert.throws(() => { stop.locals[0].value = 0; }, TypeError);
  assert.equal(session.command('quit').status, 'closed');
  assert.equal(session.command('continue').status, 'closed');
  assert.ok(reductions.mock.calls.every(c => !['div','add','lt'].includes(c.arguments[0].kind)));
  const fold = spellPipeline.replace('all(valid)', 'fold(0,sum)');
  const [root, , callback] = invoke(fold, ['break 10', 'continue']);
  assert.deepEqual([root.operation,root.column], ['fold',48]);
  assert.deepEqual([callback.operation,callback.column,callback.function], ['add',49,'sum']);
  checkOutcome(fold, 4);
  checkOutcome(fold.replace('add(a,x)', 'div(a,i)'), 'Division');
  checkOutcome('system form invoke(geis:Int) return generate invoke(3).geis', 3);
  checkOutcome('program fn invoke(geis:Int)->Int requires false {return geis} return invoke(2)', 2);
  checkOutcome('system element E(A:Int) art f(e:E)->Int geis true ' +
    'ensures match(e){A(invoke)->invoke eq(result,invoke)} ' +
    '{return match(e){A(invoke)->invoke}} return invoke f(E.A(4))', 4);
  for (const [source, error] of [
    ['system return invoke read()', 'Unknown'],
    ['system form P(x:Int) return invoke P(1).x', 'Unknown'],
    ['system art f(x:Int)->Int geis 1 {return x} return invoke f(1)', 'Type'],
    ['system art f<T>(x:T)->T{return x} return invoke f<Int>(1)', 'UnsupportedGenerics'],
  ]) assert.deepEqual(invoke(source, ['continue'], 1), [{ status: 'closed', error }]);
});

test('each marked collection callback reports its own first fault and exact fuel', () => {
  for (const [source, target, replacement, fn, line, column] of [
    [spellPipeline, 'add(invoke,i)', 'div(invoke,i)', 'change', 7, 17],
    [spellPipeline, 'lt(0,x)', 'lt(invoke div(x,i),0)', 'keep', 8, 55],
    [spellPipeline, 'lt(x,4)', 'lt(invoke div(x,i),4)', 'valid', 9, 56],
    [spellPipeline.replace('all(valid)', 'fold(0,sum)'), 'add(a,x)', 'div(a,i)', 'sum', 10, 49],
  ]) {
    const result = checkOutcome(source.replace(target,replacement), 'Division');
    assert.deepEqual([result.function,result.line,result.column,result.operation], [fn,line,column,'div']);
  }
});
