'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  AppFault,
  BoundedEventQueue,
  CommandBuffer,
  createApp,
  replayTrace,
} = require('./index');

function sampleReducer(state, event) {
  switch (event.type) {
    case 'addItem':
      return { ...state, items: [...state.items, String(event.payload)] };
    case 'setFilter':
      return { ...state, filter: String(event.payload) };
    case 'inc':
      return { ...state, count: state.count + Number(event.payload ?? 1) };
    default:
      return state;
  }
}

function sampleView(state, cmd) {
  cmd.beginContainer('root', { x: 0, y: 0, width: 320, height: 240 }, { layout: 'column', gap: 4 });
  cmd.text('header', { x: 8, y: 8, width: 304, height: 24 }, 'Count: ' + state.count);
  const visible = state.items.filter(item => item.includes(state.filter));
  let y = 40;
  for (let i = 0; i < visible.length; i++) {
    cmd.rect('row-bg-' + i, { x: 8, y, width: 304, height: 20 }, { fill: '#eeeeee' });
    cmd.text('row-txt-' + i, { x: 12, y: y + 2, width: 296, height: 16 }, visible[i]);
    y += 24;
  }
  cmd.endContainer('root');
}

test('deterministic reducer, event loop, and replayable interaction trace round-trip', () => {
  const app = createApp({
    initialState: { count: 0, filter: '', items: [] },
    reducer: sampleReducer,
    view: sampleView,
    limits: { maxEvents: 16, maxEventsPerFrame: 2, maxCommands: 64, maxFrameFuel: 500 },
  });

  app.dispatch({ type: 'inc', payload: 1 });
  app.dispatch({ type: 'addItem', payload: 'alpha' });
  const f0 = app.stepFrame();
  assert.equal(f0.frameIndex, 0);
  assert.equal(f0.stats.eventsProcessed, 2);
  assert.deepEqual(f0.state, { count: 1, filter: '', items: ['alpha'] });
  assert.equal(f0.commands.length, 5);

  app.dispatch({ type: 'addItem', payload: 'beta' });
  app.dispatch({ type: 'setFilter', payload: 'be' });
  app.dispatch({ type: 'inc', payload: 5 });
  const batch = app.runUntilIdle();
  assert.equal(batch.length, 2);
  assert.deepEqual(app.getState(), { count: 6, filter: 'be', items: ['alpha', 'beta'] });

  // Serialize to JSON and replay from scratch offline.
  const serialized = JSON.stringify(app.exportTrace());
  const parsed = JSON.parse(serialized);
  const replay = replayTrace(parsed, { reducer: sampleReducer, view: sampleView });
  assert.equal(replay.verified, true);
  assert.equal(replay.frameCount, 3);
  assert.deepEqual(replay.finalState, app.getState());
  assert.deepEqual(replay.frames[0].commands, f0.commands);

  // Tampering with a recorded stateHash fails deterministically with ReplayMismatch.
  parsed.frames[1].stateHash = '0'.repeat(64);
  assert.throws(
    () => replayTrace(parsed, { reducer: sampleReducer, view: sampleView }),
    err => err instanceof AppFault && err.detail.code === 'ReplayMismatch' && err.detail.frameIndex === 1,
  );
});

test('bounded input-event queue enforces reject and drop_oldest overflow policies', () => {
  const rejectQ = new BoundedEventQueue(2, { overflow: 'reject' });
  rejectQ.enqueue({ type: 'a' });
  rejectQ.enqueue({ type: 'b' });
  assert.throws(
    () => rejectQ.enqueue({ type: 'c' }),
    err => err instanceof AppFault && err.detail.code === 'QueueFull',
  );
  assert.equal(rejectQ.stats().peak, 2);

  const dropQ = new BoundedEventQueue(2, { overflow: 'drop_oldest' });
  dropQ.enqueue({ type: 'a', payload: 1 });
  dropQ.enqueue({ type: 'b', payload: 2 });
  dropQ.enqueue({ type: 'c', payload: 3 });
  assert.equal(dropQ.stats().dropped, 1);
  assert.deepEqual(dropQ.drain(2).map(e => e.type), ['b', 'c']);
});

test('command buffer enforces frame fuel, command count, nesting depth, text bytes, and container balance', () => {
  // Command count limit
  const b1 = new CommandBuffer({ maxCommands: 2 });
  b1.rect('r1', { x: 0, y: 0, width: 10, height: 10 });
  b1.rect('r2', { x: 0, y: 0, width: 10, height: 10 });
  assert.throws(
    () => b1.rect('r3', { x: 0, y: 0, width: 10, height: 10 }),
    err => err instanceof AppFault && err.detail.code === 'CommandLimit',
  );

  // Frame fuel budget limit
  const b2 = new CommandBuffer({ maxFrameFuel: 3 });
  b2.rect('r1', { x: 0, y: 0, width: 10, height: 10 }); // costs 2
  assert.throws(
    () => b2.rect('r2', { x: 0, y: 0, width: 10, height: 10 }),
    err => err instanceof AppFault && err.detail.code === 'BudgetExceeded',
  );

  // Nesting depth limit
  const b3 = new CommandBuffer({ maxDepth: 1 });
  b3.beginContainer('outer', { x: 0, y: 0, width: 100, height: 100 });
  assert.throws(
    () => b3.beginContainer('inner', { x: 0, y: 0, width: 50, height: 50 }),
    err => err instanceof AppFault && err.detail.code === 'DepthLimit',
  );

  // Unclosed container rejected on finalize
  assert.throws(
    () => b3.finalize(),
    err => err instanceof AppFault && err.detail.code === 'InvalidCommand',
  );

  // UTF-8 text byte budget limit
  const b4 = new CommandBuffer({ maxTextBytes: 4 });
  assert.throws(
    () => b4.text('t1', { x: 0, y: 0, width: 10, height: 10 }, '\u20ac\u20ac'), // 6 UTF-8 bytes
    err => err instanceof AppFault && err.detail.code === 'TextLimit',
  );
});

test('state size limit rejects unbounded state growth', () => {
  const app = createApp({
    initialState: { buf: '' },
    reducer: (state, ev) => ({ buf: state.buf + ev.payload }),
    view: (state, cmd) => { cmd.text('t', { x: 0, y: 0, width: 10, height: 10 }, state.buf); },
    limits: { maxStateBytes: 32 },
  });
  app.dispatch({ type: 'grow', payload: 'x'.repeat(40) });
  assert.throws(
    () => app.stepFrame(),
    err => err instanceof AppFault && err.detail.code === 'StateLimit',
  );
});

test('regression P2-7: drop_oldest trace replay preserves original event seq numbers and stateHash', () => {
  const seqReducer = (state, ev) => ({
    lastSeq: ev.seq,
    seqs: [...state.seqs, ev.seq],
    values: [...state.values, ev.payload],
  });
  const seqView = (state, cmd) => {
    cmd.text('seq', { x: 0, y: 0, width: 100, height: 20 }, 'last=' + state.lastSeq);
  };

  const app = createApp({
    initialState: { lastSeq: -1, seqs: [], values: [] },
    reducer: seqReducer,
    view: seqView,
    limits: { maxEvents: 2, maxEventsPerFrame: 2 },
    overflow: 'drop_oldest',
  });

  // Event 0 is dropped; events 1 and 2 remain with seq=1 and seq=2.
  app.dispatch({ type: 'push', payload: 'dropped' });
  app.dispatch({ type: 'push', payload: 'first-kept' });
  app.dispatch({ type: 'push', payload: 'second-kept' });
  const frame = app.stepFrame();
  assert.deepEqual(frame.state.seqs, [1, 2]);
  assert.equal(frame.state.lastSeq, 2);

  const trace = JSON.parse(JSON.stringify(app.exportTrace()));
  const replayed = replayTrace(trace, { reducer: seqReducer, view: seqView });
  assert.equal(replayed.verified, true);
  assert.deepEqual(replayed.finalState, app.getState());
  assert.equal(replayed.frames[0].stateHash, frame.stateHash);
});

test('regression RC-P1: mutating getter is snapshotted once before maxStateBytes check and commit', () => {
  let n = 0;
  const options = {
    initialState: {},
    reducer: () => ({
      get data() {
        return ++n < 3 ? '' : 'X'.repeat(100);
      },
    }),
    view: () => {},
    limits: { maxStateBytes: 16 },
  };
  const app = createApp(options);
  app.dispatch({ type: 'test' });
  const frame = app.stepFrame();
  // Getter must be read exactly once during snapshot, never growing past maxStateBytes.
  assert.equal(n, 1);
  assert.equal(frame.stateBytes <= 16, true);
  assert.equal(frame.state.data, '');

  // When the first getter read itself exceeds maxStateBytes, StateLimit is thrown and state is not committed.
  let m = 2;
  const app2 = createApp({
    initialState: {},
    reducer: () => ({
      get data() {
        return ++m < 3 ? '' : 'X'.repeat(100);
      },
    }),
    view: () => {},
    limits: { maxStateBytes: 16 },
  });
  app2.dispatch({ type: 'test' });
  assert.throws(
    () => app2.stepFrame(),
    err => err instanceof AppFault && err.detail.code === 'StateLimit',
  );
  assert.deepEqual(app2.getState(), {});
});

test('regression RC-P1: non-JSON undefined array elements are rejected consistently before JSON round-trip', () => {
  const options = {
    initialState: [],
    reducer: (_state, ev) => ev.payload,
    view: () => {},
  };
  const app = createApp(options);
  assert.throws(
    () => app.dispatch({ type: 'set', payload: [undefined] }),
    err => err instanceof AppFault && err.detail.code === 'InvalidState',
  );
  assert.throws(
    () => createApp({ ...options, initialState: [undefined] }),
    err => err instanceof AppFault && err.detail.code === 'InvalidState',
  );
  const badReducerApp = createApp({
    initialState: [],
    reducer: () => [undefined],
    view: () => {},
  });
  badReducerApp.dispatch({ type: 'go' });
  assert.throws(
    () => badReducerApp.stepFrame(),
    err => err instanceof AppFault && err.detail.code === 'InvalidState',
  );
});

test('regression RC-P1: replayTrace strictly verifies frame.commandCount against replayed commands', () => {
  const options = {
    initialState: 0,
    reducer: state => state,
    view: () => {},
    limits: { maxStateBytes: 16 },
  };
  const app = createApp(options);
  app.stepFrame();
  const trace = JSON.parse(JSON.stringify(app.exportTrace()));
  assert.equal(trace.frames[0].commandCount, 0);
  trace.frames[0].commandCount = 17;
  assert.throws(
    () => replayTrace(trace, options),
    err => err instanceof AppFault && err.detail.code === 'ReplayMismatch' && err.detail.field === 'commandCount',
  );
});

test('regression RC-P2: invalid event payload does not evict drop_oldest entry and invalid beginContainer does not increment depth', () => {
  const q = new BoundedEventQueue(1, { overflow: 'drop_oldest' });
  q.enqueue({ type: 'valid', payload: 123 });
  assert.throws(
    () => q.enqueue({ type: 'bad', payload: Infinity }),
    err => err instanceof AppFault && err.detail.code === 'InvalidState',
  );
  assert.equal(q.stats().dropped, 0);
  assert.equal(q.size, 1);
  assert.deepEqual(q.dequeue(), { seq: 0, type: 'valid', payload: 123 });

  const buf = new CommandBuffer();
  assert.throws(
    () => buf.beginContainer('a', null),
    err => err instanceof AppFault && err.detail.code === 'InvalidCommand',
  );
  assert.throws(
    () => buf.endContainer('b'),
    err => err instanceof AppFault && err.detail.code === 'InvalidCommand' && err.detail.reason === 'UnbalancedEndContainer',
  );
  const finalized = buf.finalize();
  assert.equal(finalized.commands.length, 0);
  assert.equal(finalized.stats.fuelUsed, 0);
  assert.equal(finalized.stats.peakDepth, 0);
});

test('regression RC-R2-P2: throwing event type or seq getter never evicts drop_oldest queue entry', () => {
  const q = new BoundedEventQueue(1, { overflow: 'drop_oldest' });
  q.enqueue({ type: 'keep', payload: 42 });

  // 1. Getter throwing immediately on first access
  assert.throws(
    () => q.enqueue({ get type() { throw new Error('boom1'); }, payload: 1 }),
    err => err instanceof AppFault && err.detail.code === 'InvalidAction',
  );
  assert.equal(q.stats().dropped, 0);
  assert.equal(q.size, 1);

  // 2. Getter returning valid string on initial reads and throwing if read more than once
  let reads = 0;
  const onceEvent = {
    get type() {
      reads++;
      if (reads > 1) throw new Error('type read more than once');
      return 'single-read';
    },
    payload: 99,
  };
  const q2 = new BoundedEventQueue(1, { overflow: 'drop_oldest' });
  q2.enqueue({ type: 'first', payload: 1 });
  const rec = q2.enqueue(onceEvent);
  assert.equal(reads, 1);
  assert.equal(rec.type, 'single-read');
  assert.equal(q2.stats().dropped, 1);

  // 3. Throwing seq getter with preserveSeq must not evict existing drop_oldest entry
  assert.throws(
    () => q.enqueue({ type: 'ok', payload: 1, get seq() { throw new Error('boom-seq'); } }, { preserveSeq: true }),
    err => err instanceof AppFault && err.detail.code === 'InvalidAction',
  );
  assert.equal(q.stats().dropped, 0);
  assert.equal(q.size, 1);
  assert.deepEqual(q.dequeue(), { seq: 0, type: 'keep', payload: 42 });
});
