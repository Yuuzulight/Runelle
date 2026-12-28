'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  TaskGraphScheduler,
  BoundedChannel,
  ConcurrencyFault,
} = require('./index');

test('deterministic DAG scheduling respects dependencies and reproduces identical traces', () => {
  function runOnce() {
    const sched = new TaskGraphScheduler({ maxFuel: 200 });
    const order = [];
    sched.addTask('a', function* (ctx) {
      order.push('a1');
      yield ctx.step(2);
      order.push('a2');
      return 10;
    });
    sched.addTask('b', function* (ctx) {
      order.push('b1');
      yield ctx.step(1);
      order.push('b2');
      return 20;
    });
    sched.addTask('sum', function* (ctx) {
      order.push('sum');
      return ctx.depResult('a') + ctx.depResult('b');
    }, { dependsOn: ['a', 'b'] });
    return { report: sched.run(), order };
  }

  const first = runOnce();
  const second = runOnce();
  assert.equal(first.report.ok, true);
  assert.equal(first.report.tasks.sum.result, 30);
  assert.deepEqual(first.order, ['a1', 'b1', 'a2', 'b2', 'sum']);
  assert.deepEqual(first.report, second.report);
  assert.equal(first.report.fuelUsed > 0, true);
  assert.equal(first.report.fuelRemaining, 200 - first.report.fuelUsed);
});

test('static DAG cycle detection rejects circular dependencies before execution', () => {
  const sched = new TaskGraphScheduler();
  sched.addTask('x', function* () { return 1; }, { dependsOn: ['y'] });
  sched.addTask('y', function* () { return 2; }, { dependsOn: ['x'] });
  assert.throws(() => sched.run(), err => err instanceof ConcurrencyFault && err.detail.code === 'Cycle');
});

test('bounded FIFO channel enforces capacity, backpressure, FIFO order, and clean close', () => {
  const sched = new TaskGraphScheduler({ maxFuel: 500 });
  const ch = sched.createChannel('jobs', 2);
  const log = [];

  sched.addTask('producer', function* (ctx) {
    for (let i = 1; i <= 5; i++) {
      const r = yield ctx.send(ch, i);
      assert.equal(r.ok, true);
      log.push('sent:' + i);
    }
    ch.close();
    return 'done';
  });

  sched.addTask('consumer', function* (ctx) {
    // Delay consumer start so producer fills capacity=2 and hits backpressure.
    yield ctx.step(1);
    yield ctx.step(1);
    yield ctx.step(1);
    const out = [];
    while (true) {
      const r = yield ctx.recv(ch);
      if (!r.ok) {
        assert.equal(r.reason, 'Closed');
        break;
      }
      out.push(r.value);
      log.push('recv:' + r.value);
    }
    return out;
  });

  const report = sched.run();
  assert.equal(report.ok, true);
  assert.deepEqual(report.tasks.consumer.result, [1, 2, 3, 4, 5]);
  assert.equal(report.channels.jobs.peakBuffered, 2);
  assert.equal(report.channels.jobs.blockedSends >= 1, true);
  assert.equal(report.channels.jobs.pendingSenders, 0);
  assert.equal(report.channels.jobs.pendingReceivers, 0);
});

test('structured cancellation cascades to children and runs LIFO cleanups without waiter leaks', () => {
  const sched = new TaskGraphScheduler({ maxFuel: 500 });
  const ch = sched.createChannel('never', 1);
  const cleanupEvents = [];

  sched.addTask('parent', function* (ctx) {
    ctx.onCleanup('parent-a', () => cleanupEvents.push('parent-a'));
    ctx.onCleanup('parent-b', () => cleanupEvents.push('parent-b'));
    ctx.spawn('child', function* (cctx) {
      cctx.onCleanup('child-1', () => cleanupEvents.push('child-1'));
      cctx.onCleanup('child-2', () => cleanupEvents.push('child-2'));
      // Blocks forever waiting to receive from empty channel.
      yield cctx.recv(ch);
      return 'unreachable';
    });
    yield ctx.step(1);
    yield ctx.recv(ch);
    return 'unreachable';
  });

  sched.addTask('controller', function* (ctx) {
    yield ctx.step(1);
    yield ctx.step(1);
    yield ctx.cancel('parent', 'UserStop');
    return 'cancelled';
  });

  const report = sched.run();
  assert.equal(report.ok, true);
  assert.equal(report.tasks.controller.result, 'cancelled');
  assert.equal(report.tasks.parent.state, 'cancelled');
  assert.equal(report.tasks.child.state, 'cancelled');
  assert.equal(report.tasks.parent.cleanupRan, true);
  assert.equal(report.tasks.child.cleanupRan, true);
  // Child cleans up before parent, and each runs LIFO.
  assert.deepEqual(cleanupEvents, ['child-2', 'child-1', 'parent-b', 'parent-a']);
  assert.equal(report.channels.never.pendingReceivers, 0);
  assert.equal(report.channels.never.cancelledWaiters, 2);
});

test('fuel exhaustion halts deterministically and runs structured cleanup', () => {
  const sched = new TaskGraphScheduler({ maxFuel: 10 });
  let cleaned = false;
  sched.addTask('burner', function* (ctx) {
    ctx.onCleanup('release', () => { cleaned = true; });
    for (let i = 0; i < 100; i++) {
      yield ctx.step(2);
    }
    return 0;
  });

  const report = sched.run();
  assert.equal(report.ok, false);
  assert.equal(report.fault.code, 'FuelExhausted');
  assert.equal(cleaned, true);
  assert.equal(report.fuelUsed <= 10, true);
});

test('deadlock detection catches mutual channel waits and mutual await cycles', () => {
  // 1. Two tasks each waiting to receive from channels neither sends to.
  const s1 = new TaskGraphScheduler({ maxFuel: 200 });
  const c1 = s1.createChannel('c1', 1);
  const c2 = s1.createChannel('c2', 1);
  s1.addTask('t1', function* (ctx) {
    yield ctx.recv(c1);
    yield ctx.send(c2, 1);
  });
  s1.addTask('t2', function* (ctx) {
    yield ctx.recv(c2);
    yield ctx.send(c1, 2);
  });
  const r1 = s1.run();
  assert.equal(r1.ok, false);
  assert.equal(r1.fault.code, 'Deadlock');
  assert.equal(r1.fault.blocked.length, 2);
  assert.equal(r1.channels.c1.pendingReceivers, 0);
  assert.equal(r1.channels.c2.pendingReceivers, 0);

  // 2. Two tasks mutually awaiting each other.
  const s2 = new TaskGraphScheduler({ maxFuel: 200 });
  s2.addTask('a', function* (ctx) { yield ctx.awaitTask('b'); });
  s2.addTask('b', function* (ctx) { yield ctx.awaitTask('a'); });
  const r2 = s2.run();
  assert.equal(r2.ok, false);
  assert.equal(r2.fault.code, 'Deadlock');
});

test('starvation detection triggers when a high-priority task starves a ready low-priority task', () => {
  const sched = new TaskGraphScheduler({ maxFuel: 500, starvationLimit: 5 });
  sched.addTask('hog', function* (ctx) {
    for (let i = 0; i < 20; i++) yield ctx.step(1);
    return 'hogged';
  }, { priority: 2 });
  sched.addTask('starved', function* (ctx) {
    yield ctx.step(1);
    return 'ran';
  }, { priority: 0 });

  const report = sched.run();
  assert.equal(report.ok, false);
  assert.equal(report.fault.code, 'Starvation');
  assert.equal(report.fault.taskId, 'starved');
  assert.equal(report.fault.waitedSteps >= 5, true);
});

test('channel capacity validation rejects invalid bounds', () => {
  assert.throws(() => new BoundedChannel('bad', 0), err => err.detail.code === 'Limit');
  assert.throws(() => new BoundedChannel('bad', 99999), err => err.detail.code === 'Limit');
  assert.throws(() => new TaskGraphScheduler({ maxFuel: 0 }), err => err.detail.code === 'Limit');
});

test('regression P1-3: deadlocked receiver on external channel detaches cleanly without swallowing next send', () => {
  const ext = new BoundedChannel('external', 1);
  const sched = new TaskGraphScheduler({ maxFuel: 100 });
  sched.addTask('orphan', function* (ctx) {
    yield ctx.recv(ext);
    return 'unreachable';
  });

  const report = sched.run();
  assert.equal(report.ok, false);
  assert.equal(report.fault.code, 'Deadlock');
  assert.equal(ext.pendingReceivers, 0);

  // Subsequent external send must buffer normally instead of being swallowed by the dead task.
  const sent = ext.trySend('preserved');
  assert.equal(sent.ok, true);
  assert.equal(ext.size, 1);
  assert.deepEqual(ext.tryRecv(), { ok: true, value: 'preserved' });
});

test('regression R2-P1-2: deadlocked receiver detaches before generator finally runs', () => {
  const ext = new BoundedChannel('ext-finally', 1);
  const sched = new TaskGraphScheduler({ maxFuel: 100 });
  sched.addTask('with-finally', function* (ctx) {
    try {
      yield ctx.recv(ext);
    } finally {
      ext.trySend('from-finally');
    }
  });

  const report = sched.run();
  assert.equal(report.ok, false);
  assert.equal(report.fault.code, 'Deadlock');
  assert.equal(ext.pendingReceivers, 0);
  // The send performed inside finally must NOT be swallowed by the dead task's own waiter.
  assert.equal(ext.size, 1);
  assert.deepEqual(ext.tryRecv(), { ok: true, value: 'from-finally' });
});

test('regression R2-P2-6: waiter removal matches object reference so same-ID external waiters survive', () => {
  // Case A: failed registration (ChannelLimit) must not evict an existing same-ID waiter.
  const chFull = new BoundedChannel('shared-limit', 1, { maxWaiters: 1 });
  const receivedA = [];
  chFull.enqueueReceiver('dup', res => receivedA.push(res));

  const s1 = new TaskGraphScheduler({ maxFuel: 100 });
  s1.addTask('dup', function* (ctx) {
    yield ctx.recv(chFull);
  });
  const r1 = s1.run();
  assert.equal(r1.ok, false);
  assert.equal(r1.fault.code, 'ChannelLimit');
  assert.equal(chFull.pendingReceivers, 1);
  chFull.trySend('for-external-A');
  assert.deepEqual(receivedA, [{ ok: true, value: 'for-external-A' }]);

  // Case B: deadlocked task cleanup removes only its own waiter entry, keeping unrelated same-ID waiter.
  const chTwo = new BoundedChannel('shared-two', 1, { maxWaiters: 2 });
  const receivedB = [];
  chTwo.enqueueReceiver('dup', res => receivedB.push(res));

  const s2 = new TaskGraphScheduler({ maxFuel: 100 });
  s2.addTask('dup', function* (ctx) {
    yield ctx.recv(chTwo);
  });
  const r2 = s2.run();
  assert.equal(r2.ok, false);
  assert.equal(r2.fault.code, 'Deadlock');
  assert.equal(chTwo.pendingReceivers, 1);
  chTwo.trySend('for-external-B');
  assert.deepEqual(receivedB, [{ ok: true, value: 'for-external-B' }]);
});

test('regression R3-P1-2: two deadlocked receivers detach all waiters before any finally send runs', () => {
  const ext = new BoundedChannel('ext-cap2', 2);
  const sched = new TaskGraphScheduler({ maxFuel: 200 });

  sched.addTask('r1', function* (ctx) {
    try {
      yield ctx.recv(ext);
    } finally {
      ext.trySend('from-r1');
    }
  });
  sched.addTask('r2', function* (ctx) {
    try {
      yield ctx.recv(ext);
    } finally {
      ext.trySend('from-r2');
    }
  });

  const report = sched.run();
  assert.equal(report.ok, false);
  assert.equal(report.fault.code, 'Deadlock');
  assert.equal(ext.pendingReceivers, 0);
  assert.equal(ext.size, 2);
  assert.deepEqual(ext.tryRecv(), { ok: true, value: 'from-r1' });
  assert.deepEqual(ext.tryRecv(), { ok: true, value: 'from-r2' });
});

test('regression R4-1: tasks added from a deadlocked receiver finally hook are also cancelled during teardown', () => {
  const ext = new BoundedChannel('ext-readd', 1);
  const sched = new TaskGraphScheduler({ maxFuel: 200 });
  let sneakyRan = false;

  sched.addTask('blocker', function* (ctx) {
    try {
      yield ctx.recv(ext);
    } finally {
      sched.addTask('sneaky', function* () {
        sneakyRan = true;
        return 'should-never-run';
      });
    }
  });

  const first = sched.run();
  assert.equal(first.ok, false);
  assert.equal(first.fault.code, 'Deadlock');
  assert.equal(first.tasks.blocker.state, 'cancelled');
  assert.equal(first.tasks.sneaky.state, 'cancelled');
  assert.equal(sneakyRan, false);

  // Subsequent run must NOT execute the cleanup-time added task.
  const second = sched.run();
  assert.equal(second.ok, true);
  assert.equal(sneakyRan, false);
});
