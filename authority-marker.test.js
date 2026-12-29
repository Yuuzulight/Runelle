'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { check, Fault, tokenize, rejectPermissions } = require('./runelle/check');
const { createRunner } = require('./runelle');
const { emitRust } = require('./compiler/aot');
const { parse, run } = require('./runelle/pure');

const example = fs.readFileSync(__dirname + '/example.runelle', 'utf8');
const job = `job compare(
  p: Host.Read<Snapshot>,
  n: Host.Read<Text>,
  c: Host.Transform<Compare>,
  q: Host.Notify<Completion>) -> Result<Owned<PrivateText>, Fault>
limit { elapsed = 2s, live = 8B, calls = 4, tokens = 2 } {
  bind snapshot = await p.snapshot(max = 2B)?
  let note = await n.read(max = 3B)?
  let answer = await c.compare(&snapshot, &note, max = 2tok)?
  drop snapshot
  drop note
  await q.cue(Completion)?
  return Ok(move answer)
}`;
function mark(source, names = ['p','n','c','q']) {
  for (const name of names) {
    assert.ok(source.includes(name + ': '));
    source = source.replace(name + ': ', 'authority ' + name + ': ');
  }
  return source;
}
const marked = mark(job);
function fault(fn) {
  let detail;
  assert.throws(fn, e => {
    if (!(e instanceof Fault)) return false;
    detail = e.detail;
    return true;
  });
  return detail;
}
function lineOf(source, fragment) {
  const offset = source.indexOf(fragment);
  assert.ok(offset >= 0, fragment);
  return source.slice(0, offset).split('\n').length;
}
function sameFault(a,b,code) {
  const expected = fault(() => check(a));
  assert.equal(expected.code, code);
  assert.deepEqual(fault(() => check(b)), expected);
  assert.deepEqual(fault(() => emitRust(b)), expected);
}

test('typed modern authority parameters erase into the exact checked job and Rust/Wasm source', () => {
  const expected = check(job);
  assert.deepEqual(expected.required, ['snapshot','read','compare','cue']);
  assert.equal(expected.legacyPage, false);
  const rust = emitRust(job);
  for (const source of [marked, mark(job,['p','c']), marked.replaceAll('drop ', 'release '),
    marked.replace('authority p:', 'authority\n  p:')]) {
    if (source.includes('authority\n')) {
      // In a multiline marker, only actual source line shifts differ.
      const unmarked = source.replace(/authority\s+(?=[a-z]+:)/g, s => s.replace(/authority/, ''));
      assert.deepEqual(check(source), check(unmarked));
    } else {
      assert.deepEqual(check(source), expected);
    }
    assert.equal(emitRust(source), rust);
  }
  const classic = job.replace('bind snapshot', 'let snapshot');
  const art = 'art identity(x: Owned<PrivateText>) -> Owned<PrivateText> { return move x }\n' + classic;
  assert.deepEqual(check(mark(art)), check(art));
  assert.equal(emitRust(mark(art)), emitRust(art));
});

test('only actual art/bind opts in; classic authority/requires identifiers and pure policy remain intact', () => {
  const classic = example.replaceAll('input','authority');
  const themed = classic.replace('let greeting','bind greeting');
  assert.deepEqual(check(classic), check(example));
  assert.deepEqual(fault(() => check(themed)), { code:'Reserved', line:1, droppedAt:undefined });

  const markerOnly = mark(example,['input']);
  assert.deepEqual(fault(() => check(markerOnly)), { code:'Syntax', line:1, droppedAt:undefined });
  assert.deepEqual(fault(() => emitRust(markerOnly)), fault(() => check(markerOnly)));
  const markedName = mark(example.replace('let greeting','bind greeting'),['input'])
    .replace('authority input:', 'authority authority:').replace('await input.', 'await authority.');
  assert.equal(fault(() => check(markedName)).code,'Reserved');

  // The marker itself is the only exempt token; later occurrences are still rejected.
  for (const name of ['authority','requires']) {
    const raw = mark(example.replace('let greeting','bind greeting').replaceAll('greeting',name), ['input']);
    assert.deepEqual(fault(() => check(raw)), { code:'Reserved', line:3, droppedAt:undefined });
    assert.deepEqual(fault(() => rejectPermissions(tokenize(name).tokens)), { code:'Reserved', line:1, droppedAt:undefined });
    assert.equal(run('program fn '+name+'(x:Int)->Int { return x } return '+name+'(1)'),1);
    assert.deepEqual(fault(() => parse('system\nrune '+name+':Int = 1; return 0')),
      { code:'Reserved', line:2, droppedAt:undefined });
  }
  const beforeBind = example.replace('calls = 1', 'calls = 2').replace('return Ok(move greeting)',
    'release greeting\n  bind second = await input.read(max = 64B)?\n  return Ok(move second)');
  assert.equal(fault(() => check(mark(beforeBind,['input']))).code,'Syntax'); // marker does not enable release
});

test('marked parameter syntax rejects duplicate, wildcard, unknown, mismatched and legacy capability declarations', () => {
  for (const [from,to,code] of [
    ['n: Host.Read<Text>', 'p: Host.Read<Text>', 'Grant'],
    ['n: Host.Read<Text>', 'n: Host.Read<Snapshot>', 'Grant'],
    ['p: Host.Read<Snapshot>', 'p: Host.Read<Unknown>', 'Grant'],
    ['p: Host.Read<Snapshot>', 'p: Host.Read<*>', 'Syntax'],
    ['p: Host.Read<Snapshot>', 'p: Host.Read<Snapshot,Text>', 'Grant'],
    ['p.snapshot(', 'p.read(', 'Syntax'],
    ['&snapshot, &note', '&note, &snapshot', 'Type'],
  ]) {
    sameFault(job.replace(from,to), marked.replace(from,to), code);
  }
  const invalid = marked.replace('Host.Read<Snapshot>', 'Arcana.Read<Folio,Fixture>');
  assert.equal(fault(() => check(invalid)).code,'Grant');
  assert.equal(fault(() => emitRust(invalid)).code,'Grant');
  assert.equal(fault(() => check(marked.replace('authority p:', 'authority 7:'))).code,'Syntax');
  assert.equal(fault(() => check(marked.replace('authority p:', 'authority p'))).code,'Syntax');
});

function adapters(log, scenario = 'ok') {
  let allowed = true;
  const host = {
    now: () => 0,
    authorize(op) {
      log.push('authorize:' + op);
      return allowed && scenario !== 'deny:' + op;
    },
    page: { snapshot() { log.push('snapshot'); if (scenario === 'revoke') allowed = false; return 'ab'; } },
    note: { read() { log.push('read'); return scenario === 'missing' ? null : 'abc'; } },
    compareDouble() { log.push('compare'); return { text:'yes', tokens:scenario === 'tokens' ? 3 : 2 }; },
    completion() { log.push('cue'); return true; },
  };
  if (scenario === 'no-consent') delete host.authorize;
  if (scenario === 'no-host') delete host.note;
  if (scenario === 'budget') host.limits = { live: 2 };
  if (scenario === 'deadline') host.limits = { elapsed: 0 };
  return host;
}

async function observe(source, scenario = 'ok', legacy = false) {
  const log = [];
  const host = adapters(log, scenario);
  if (legacy) host.page.backend = 'Folio';
  const r = await createRunner(host).run(source);
  await r.drained;
  return { value: r.value, error: r.error, stats: r.stats, log };
}

test('authority never authorizes itself: consent, dispatch, revocation, budget and deadline parity', async () => {
  const scenarios = [
    ['ok',undefined], ['no-consent','Denied'], ['no-host','Denied'],
    ['deny:snapshot','Denied'], ['deny:read','Denied'], ['deny:compare','Denied'], ['deny:cue','Denied'],
    ['revoke','Denied'], ['missing','Missing'], ['tokens','Limit'], ['budget','Limit'], ['deadline','Deadline'],
  ];
  for (const [scenario,code] of scenarios) {
    const baseline = await observe(job, scenario);
    assert.equal(baseline.error?.code, code, scenario);
    assert.deepEqual(await observe(marked, scenario), baseline, scenario);
    if (!code) {
      assert.equal(baseline.value,'yes');
      assert.deepEqual(baseline.stats,{ calls:4, peak:8, charged:0 });
      assert.deepEqual(baseline.log.filter(x=>!x.startsWith('authorize:')), ['snapshot','read','compare','cue']);
    }
    if (scenario.startsWith('deny:') || scenario === 'no-consent' || scenario === 'no-host')
      assert.deepEqual(baseline.log.filter(x=>!x.startsWith('authorize:')),[]);
    if (scenario === 'revoke') assert.deepEqual(baseline.log.filter(x=>!x.startsWith('authorize:')),['snapshot']);
  }
});

test('unmarked legacy snapshot attestation is preserved in a mixed marked job', async () => {
  const legacy = job.replace('Host.Read<Snapshot>', 'Arcana.Read<Folio,Fixture>');
  const mixed = mark(legacy,['n','c','q']);
  assert.equal(check(mixed).legacyPage,true);
  assert.deepEqual(check(mixed),check(legacy));
  assert.equal(emitRust(mixed),emitRust(legacy));
  const denied = await observe(mixed, 'ok');
  assert.equal(denied.error.code,'Denied');
  assert.deepEqual(denied, await observe(legacy,'ok'));
  const allowed = await observe(mixed,'ok',true);
  assert.equal(allowed.value,'yes');
  assert.deepEqual(allowed,await observe(legacy,'ok',true));
});

test('authority does not bypass cancellation, retained charge, lease or eventual reuse', async () => {
  async function exercise(source) {
    const log = [];
    let pending, childSignal, calls = 0;
    const host = adapters(log);
    host.page.snapshot = ({ signal }) => {
      log.push('snapshot'); calls++;
      if (calls > 1) return 'ab';
      childSignal = signal;
      pending = Promise.withResolvers();
      return pending.promise;
    };
    const runner = createRunner(host);
    const parent = new AbortController();
    const result = runner.run(source, { signal: parent.signal });
    assert.ok(pending);
    parent.abort();
    const out = await result;
    assert.equal(out.error.code,'Cancelled');
    assert.equal(childSignal.aborted,true);
    const held = out.stats;
    assert.deepEqual(held, { calls:1, peak:2, charged:2 });
    const blocked = await runner.run(source);
    assert.equal(blocked.error.code,'Unavailable');
    pending.resolve('late');
    await out.drained;
    assert.equal(out.stats.charged,0);
    const retry = await runner.run(source);
    await retry.drained;
    assert.equal(retry.value,'yes');
    assert.deepEqual(retry.stats,{calls:4,peak:8,charged:0});
    return { held, error:out.error, blocked:blocked.error, retry:retry.stats, log };
  }
  assert.deepEqual(await exercise(marked),await exercise(job));
});
