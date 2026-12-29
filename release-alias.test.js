'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { check, Fault } = require('./runelle/check');
const { createRunner } = require('./runelle');
const { emitRust } = require('./compiler/aot');

const classic = `fn shift(x: Owned<PrivateText>) -> Owned<PrivateText> { return move x }
job reclaim(input: Host.Read<Text>) -> Result<Owned<PrivateText>, Fault>
limit { elapsed = 2s, live = 3B, calls = 2, tokens = 0 } {
  let first = await input.read(max = 3B)?
  let moved = shift(move first)
  drop moved
  let second = await input.read(max = 3B)?
  return Ok(move second)
}`;
const art = classic.replace(/^fn /, 'art ');
const bind = classic.replace('let first', 'bind first');
function release(source) {
  return source.replace(/^(\s*)drop(?=\s|$)/gm, '$1release');
}
function lineOf(source, fragment) {
  const offset = source.indexOf(fragment);
  assert.ok(offset >= 0, fragment);
  return source.slice(0, offset).split('\n').length;
}
function fault(fn) {
  let detail;
  assert.throws(fn, e => {
    if (!(e instanceof Fault)) return false;
    detail = e.detail;
    return true;
  });
  return detail;
}

test('release lowers to the same drop step and byte-identical host-job Rust source', () => {
  const expected = check(classic);
  const rust = emitRust(classic);
  assert.deepEqual(expected.steps[1], { op: 'drop', id: 'first', at: lineOf(classic, 'drop moved') });
  assert.match(rust, /frame\.release\(0\);/);
  for (const program of [art, bind, release(art), release(bind)]) {
    assert.deepEqual(check(program), expected);
    // compiler/wasm.js also consumes this exact emitRust output.
    assert.equal(emitRust(program), rust);
  }
  assert.deepEqual(check(release(art).replace('release moved', 'release\n    moved')),
    check(art.replace('drop moved', 'drop\n    moved')));
});

test('release requires an earlier parsed art or bind, not a future bind or an identifier', () => {
  for (const source of [
    release(classic),
    release(classic.replace('let second', 'bind second')),
    release(classic.replace('job reclaim', 'job art')),
    release(classic.replace('fn shift', 'fn bind').replace('shift(move', 'bind(move')),
  ]) {
    const expected = { code: 'Syntax', line: lineOf(source, 'release moved'), droppedAt: undefined };
    assert.deepEqual(fault(() => check(source)), expected);
    assert.deepEqual(fault(() => emitRust(source)), expected);
  }
  assert.deepEqual(check(classic), check(art));
});

test('release remains an ordinary classic and themed name in function, grant, job and binding positions', () => {
  const functionName = classic.replace('fn shift(x:', 'fn release(release:')
    .replace('return move x }', 'return move release }').replace('shift(move', 'release(move');
  const grantName = classic.replace('job reclaim(input:', 'job release(release:')
    .replaceAll('await input.', 'await release.');
  const bindingName = classic.replaceAll('moved', 'release');
  for (const source of [functionName, grantName, bindingName]) {
    const themed = source.replace(/^fn /, 'art ');
    assert.deepEqual(check(themed), check(source));
    assert.deepEqual(check(release(themed)), check(source));
    assert.equal(emitRust(release(themed)), emitRust(source));
  }
  const namedResult = fs.readFileSync(__dirname + '/example.runelle', 'utf8')
    .replaceAll('greeting', 'release');
  assert.equal(check(namedResult).result, 'release');
  assert.deepEqual(check(namedResult.replace('let release', 'bind release')), check(namedResult));
});

test('release preserves invalid ownership and parser diagnostics, including both reported line locations', async () => {
  const cases = [
    [art.replace('drop moved', 'drop first'), 'OWN02'],
    [art.replace('drop moved', 'drop moved\n  drop\n    moved'), 'OWN02'],
    [art.replace('return Ok(move second)', 'return Ok(move moved)'), 'OWN02'],
    [art.replace('drop moved', 'drop\n    moved').replace('return Ok(move second)', 'return Ok(move moved)'), 'OWN02'],
    [art.replace('drop moved', 'drop missing'), 'Type'],
    [art.replace('drop moved', 'drop\n    1'), 'Syntax'],
    [art.replace('drop moved\n  let second = await input.read(max = 3B)?',
      'parallel {\n    drop moved\n    let second = await input.read(max = 3B)?\n  }'), 'Conflict'],
    [art.replaceAll('moved', 'requires'), 'Reserved'],
  ];
  let dispatches = 0;
  const runner = createRunner({
    authorize() { dispatches++; return true; },
    note: { read() { dispatches++; return 'abc'; } },
  });
  for (const [source, code] of cases) {
    const alias = release(source);
    const expected = fault(() => check(source));
    assert.equal(expected.code, code);
    assert.deepEqual(fault(() => check(alias)), expected);
    assert.deepEqual(fault(() => emitRust(alias)), expected);
    const result = await runner.run(alias);
    assert.deepEqual(result.error, expected);
  }
  const repeated = release(art).replace('release moved', 'release moved\n  release\n    moved');
  assert.deepEqual(fault(() => check(repeated)), {
    code: 'OWN02',
    line: lineOf(repeated, '    moved'),
    droppedAt: lineOf(repeated, 'release moved'),
  });
  const moved = release(art).replace('release moved', 'release\n    first');
  assert.deepEqual(fault(() => check(moved)), {
    code: 'OWN02',
    line: lineOf(moved, '    first'),
    droppedAt: lineOf(moved, 'let moved'),
  });
  assert.equal(dispatches, 0);
});

test('release frees exactly the existing UTF-8 slot, preserves grants and allows lease reuse', async () => {
  async function execute(source) {
    let reads = 0;
    const permissions = [];
    const runner = createRunner({
      authorize(op) { permissions.push(op); return true; },
      note: { read() { reads++; return reads % 2 ? '\u20ac' : 'abc'; } },
      now: () => 0,
    });
    const first = await runner.run(source);
    await first.drained;
    const second = await runner.run(source);
    await second.drained;
    return { first: { value: first.value, error: first.error, stats: first.stats },
      second: { value: second.value, error: second.error, stats: second.stats },
      reads, permissions };
  }
  const expected = await execute(classic);
  assert.deepEqual(expected.first, {
    value: 'abc', error: undefined, stats: { calls: 2, peak: 3, charged: 0 },
  });
  assert.deepEqual(expected.second, expected.first);
  assert.equal(expected.reads, 4);
  assert.ok(expected.permissions.length > 0);
  assert.ok(expected.permissions.every(op => op === 'read'));
  assert.deepEqual(await execute(release(art)), expected);
  assert.deepEqual(await execute(release(bind)), expected);
  const full = await execute(art.replace('drop moved', ''));
  assert.equal(full.first.error.code, 'Limit');
  assert.deepEqual(full.first.stats, { calls: 1, peak: 3, charged: 0 });
});
