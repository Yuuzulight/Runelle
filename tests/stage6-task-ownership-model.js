'use strict';
// Proposed acceptance traces only. No timers, threads, native calls or parser extensions.
const test = require('node:test');
const assert = require('node:assert/strict');

const MAX = (1n << 64n) - 1n;
function deadline(parent, now, delta) {
  assert(now > 0n && now <= MAX && delta >= 0n && delta <= MAX - now, 'clock');
  return now + delta < parent ? now + delta : parent;
}

// A cut is the compiler's live-out summary including hidden cleanup operands.
// Each lane identifier denotes a distinct allocation, never a numeric pointer.
function cut({live = [], active = [], drops = []}) {
  assert.equal(active.length, 0, 'worker-local state');
  const expected = [];
  for (const v of live) {
    if (['i64', 'u64', 'bool'].includes(v.type)) {
      assert.equal(v.origin, 'value', 'provenance');
      continue;
    }
    assert.equal(v.type, 'buffer', 'unsupported');
    assert.equal(v.origin, 'fresh', 'provenance');
    assert.equal(v.mode, 'exclusive', 'loan');
    assert(Number.isSafeInteger(v.id) && v.id > 0 && !expected.includes(v.id), 'alias');
    expected.push(v.id);
  }
  assert.deepEqual(drops, expected, 'cleanup order');
}

const owner = id => ({type:'buffer', origin:'fresh', mode:'exclusive', id});
test('a copied byte and an exclusive owner survive a cut after the last loan ends', () => {
  const v = owner(1);
  cut({live:[{type:'u64', origin:'value'}, v], drops:[1]});
  for (const mode of ['shared','consumed','pinned'])
    assert.throws(() => cut({live:[{...v, mode}], drops:[1]}), /loan/);
  for (const type of ['Handle','view','Fn','region','foreign','unknown'])
    assert.throws(() => cut({live:[{type}]}), /unsupported/);
  for (const origin of ['cast','import','tether'])
    for (const type of ['u64','buffer'])
      assert.throws(() => cut({live:[{...v, origin, type}]}), /provenance/);
});

test('the cut includes all releases, once, in acquisition order', () => {
  const live = [owner(1), owner(2)];
  cut({live, drops:[1,2]});
  assert.throws(() => cut({live:[owner(1), owner(1)], drops:[1,1]}), /alias/);
  for (const drops of [[1], [2,1], [1,2,2]])
    assert.throws(() => cut({live, drops}), /cleanup order/);
  for (const state of ['region','serviceUndo','networkBudget','foreignPin','lock','deferUnknown'])
    assert.throws(() => cut({active:[state]}), /worker-local/);
});

// Single serialized reference history. A stack lists the still-armed cleanup IDs.
function admit(stack, id, mode, refusal) {
  assert.equal(mode, 'exclusive', 'loan');
  assert(stack.length && stack.at(-1) === id, 'not current owner');
  if (refusal) return null;
  return [stack.pop()];
}
function drain(stack, log) {
  while (stack.length) log.push(stack.pop());
}
test('failed admission leaves cleanup with parent, successful admission consumes it', () => {
  for (const refusal of ['allocation','queue','cancel','expired',null]) {
    const parent = ['outer','payload'], log = [];
    assert.throws(() => admit(parent, 'outer', 'exclusive'), /not current/);
    assert.throws(() => admit(parent, 'payload', 'shared'), /loan/);
    const child = admit(parent, 'payload', 'exclusive', refusal);
    if (refusal) {
      assert.equal(child, null);
      assert.deepEqual(parent, ['outer','payload']);
    } else {
      assert.throws(() => admit(parent, 'payload', 'exclusive'), /not current/);
      drain(child, log); // even cancellation before the first poll
      assert.deepEqual(log, ['payload']);
    }
    drain(parent, log);
    assert.deepEqual(log, ['payload','outer']);
  }
});

test('nested deadlines use checked monotonic time and cannot be extended', () => {
  const parent = deadline(MAX, 10n, 30n);
  assert.equal(deadline(parent, 20n, 90n), 40n);
  assert.equal(deadline(parent, 20n, 5n), 25n);
  assert.equal(deadline(parent, 40n, 0n), 40n);
  for (const [now,delta] of [[0n,1n],[1n,-1n],[MAX,1n]])
    assert.throws(() => deadline(parent, now, delta), /clock/);
});

// One parked generation, with its own arm epoch. Cancel is sticky even if
// readiness has already claimed the ticket. The first poll consumes the ticket.
function parked(events, now) {
  const log = [];
  let phase = 'parked', cancelled = false;
  for (const e of events) {
    if (phase === 'done') continue;
    if (e === 'cancel') cancelled = true;
    if (phase === 'parked' && (e === 'cancel' || e === '7/4' || now >= 40n)) {
      phase = 'ready';
      log.push('enqueue');
    }
    if (phase === 'ready' && e === 'poll') {
      phase = 'done';
      log.push(cancelled ? 'cancelled' : now >= 40n ? 'timeout' : 'value', 'release');
    }
  }
  return log;
}
test('old generation/epoch, duplicate readiness, wake/cancel and timeout races', () => {
  assert.deepEqual(parked(['6/4','7/3','poll'], 39n), []);
  for (const events of [['cancel','7/4'],['7/4','cancel'],['cancel','cancel']])
    assert.deepEqual(parked([...events,'poll','poll'],39n), ['enqueue','cancelled','release']);
  assert.deepEqual(parked(['7/4','7/4','poll','cancel','poll'],39n), ['enqueue','value','release']);
  assert.deepEqual(parked(['7/4','poll'],40n), ['enqueue','timeout','release']);
  assert.deepEqual(parked(['cancel','poll'],40n), ['enqueue','cancelled','release']);
});

test('a pending cancel cannot interrupt a synchronous foreign pin', () => {
  const log = ['pin'];
  let pending = false;
  for (const e of ['cancel','poll','unpin','poll']) {
    if (e === 'cancel') pending = true;
    if (e === 'unpin') log.push(e);
    if (e === 'poll' && pending && log.at(-1) === 'unpin') log.push('cancelled','release');
  }
  assert.deepEqual(log, ['pin','unpin','cancelled','release']);
});

// Ordered child reports. A cancellation broadcast is not a child result.
function nursery(exit, reports) {
  const waiting = new Set([0,1]);
  const log = [];
  let cause = null, closing = false;
  function stop(reason) {
    if (!closing) { closing = true; log.push('cancel tree'); }
    cause ||= reason;
  }
  if (exit !== 'normal') stop(['return','break','continue'].includes(exit) ? null : exit);
  for (const [id,error] of reports) {
    assert(waiting.delete(id), 'unknown or repeated join');
    if (error) stop(error);
    drain([id+' owner',id+' inner'], log);
  }
  assert.equal(waiting.size,0,'live child');
  log.push('parent drop',cause || (exit === 'normal' ? 'success' : exit));
  return log;
}
test('first error survives sibling completion, every structured exit drains before returning', () => {
  const releases = ['1 inner','1 owner','0 inner','0 owner','parent drop'];
  assert.deepEqual(nursery('normal',[[1],[0]]), [...releases,'success']);
  assert.deepEqual(nursery('normal',[[1,'E1'],[0,'E0']]), ['cancel tree',...releases,'E1']);
  assert.deepEqual(nursery('return',[[1,'E1'],[0]]), ['cancel tree',...releases,'E1']);
  for (const exit of ['?','return','break','continue','cancelled','timeout'])
    assert.deepEqual(nursery(exit,[[1],[0]]), ['cancel tree',...releases,exit]);
  for (const reports of [[[1]],[[0],[0]],[[0],[2]]])
    assert.throws(() => nursery('normal',reports), /live child|repeated join/);
});

test('ancestor cancellation reaches grandchildren, child-local cancellation stays local', () => {
  const root = {end:80n};
  const child = {parent:root, end:deadline(root.end, 10n, 20n)};
  const leaf = {parent:child, end:deadline(child.end, 15n, 50n)};
  const sibling = {parent:root, end:root.end};
  function poll(task, now) {
    for (let t = task; t; t = t.parent) if (t.cancel) return 'cancelled';
    return now >= task.end ? 'timeout' : 'run';
  }
  assert.equal(poll(leaf, 30n), 'timeout');
  assert.equal(poll(sibling, 30n), 'run');
  child.cancel = true;
  assert.equal(poll(leaf, 30n), 'cancelled');
  assert.equal(poll(sibling, 31n), 'run');
  root.cancel = true;
  assert.equal(poll(sibling, 32n), 'cancelled');
});
