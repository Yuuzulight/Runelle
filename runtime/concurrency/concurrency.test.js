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

test('regression RC-P1-1: rejected addTask with missing parentId is never registered or executed', () => {
  const sched = new TaskGraphScheduler();
  let executed = false;
  assert.throws(
    () => sched.addTask('x', () => { executed = true; return 42; }, { parentId: 'missing' }),
    err => err instanceof ConcurrencyFault && err.detail.code === 'InvalidState',
  );
  const report = sched.run();
  assert.equal(report.ok, true);
  assert.equal(report.tasks.x, undefined);
  assert.equal(executed, false);
});

test('regression RC-P1-2: cancellation traverses completed intermediate parents to cancel live grandchildren', () => {
  const sched = new TaskGraphScheduler({ maxFuel: 200 });
  let grandchildFinished = false;
  let grandchildCleaned = false;

  sched.addTask('parent', function* (ctx) {
    ctx.spawn('mid', function* (mctx) {
      mctx.spawn('grandchild', function* (gctx) {
        gctx.onCleanup('gc-clean', () => { grandchildCleaned = true; });
        yield gctx.step(1);
        yield gctx.step(1);
        yield gctx.step(1);
        grandchildFinished = true;
        return 'should-be-cancelled';
      });
      return 'mid-done';
    });
    yield ctx.step(1);
    yield ctx.step(1);
    throw new Error('parent boom');
  });

  const report = sched.run();
  assert.equal(report.ok, true);
  assert.equal(report.tasks.mid.state, 'completed');
  assert.equal(report.tasks.parent.state, 'failed');
  assert.equal(report.tasks.grandchild.state, 'cancelled');
  assert.equal(grandchildFinished, false);
  assert.equal(grandchildCleaned, true);
});

test('regression RC-P1-3: generator finally yields are drained within cleanupFuel on cancellation', () => {
  const sched = new TaskGraphScheduler({ maxFuel: 200, cleanupFuel: 8 });
  const ch = sched.createChannel('wait', 1);
  const log = [];

  sched.addTask('worker', function* (ctx) {
    try {
      yield ctx.recv(ch);
    } finally {
      log.push('before-yield');
      yield ctx.step(1);
      log.push('after-yield-1');
      yield ctx.step(1);
      log.push('after-yield-2');
    }
  });

  sched.addTask('stopper', function* (ctx) {
    yield ctx.step(1);
    yield ctx.cancel('worker', 'Stop');
    return 'stopped';
  });

  const report = sched.run();
  assert.equal(report.ok, true);
  assert.equal(report.tasks.worker.state, 'cancelled');
  assert.deepEqual(log, ['before-yield', 'after-yield-1', 'after-yield-2']);

  // Infinite yield loop inside finally must stay bounded by cleanupFuel.
  const boundedSched = new TaskGraphScheduler({ maxFuel: 200, cleanupFuel: 4 });
  const ch2 = boundedSched.createChannel('wait2', 1);
  let spins = 0;
  boundedSched.addTask('infinite-finally', function* (ctx) {
    try {
      yield ctx.recv(ch2);
    } finally {
      while (true) {
        spins++;
        yield ctx.step(1);
      }
    }
  });
  const boundedReport = boundedSched.run();
  assert.equal(boundedReport.ok, false);
  assert.equal(boundedReport.fault.code, 'Deadlock');
  assert.equal(spins <= 5, true);
});

test('regression RC-P1-4: async and Promise-returning task functions are rejected deterministically', () => {
  const s1 = new TaskGraphScheduler();
  assert.throws(
    () => s1.addTask('asyncFn', async () => 42),
    err => err instanceof ConcurrencyFault && err.detail.code === 'InvalidState' && err.detail.reason === 'AsyncUnsupported',
  );
  assert.throws(
    () => s1.addTask('asyncGen', async function* () { yield 1; }),
    err => err instanceof ConcurrencyFault && err.detail.code === 'InvalidState' && err.detail.reason === 'AsyncUnsupported',
  );
  assert.equal(s1.run().tasks.asyncFn, undefined);

  const s2 = new TaskGraphScheduler();
  s2.addTask('promiseRet', () => Promise.resolve(42));
  const r2 = s2.run();
  assert.equal(r2.ok, false);
  assert.equal(r2.fault.code, 'InvalidState');
  assert.equal(r2.fault.reason, 'AsyncUnsupported');
  assert.equal(r2.tasks.promiseRet.state, 'failed');
  assert.equal(r2.tasks.promiseRet.result, undefined);

  const s3 = new TaskGraphScheduler();
  s3.addTask('genPromiseRet', function* () { return Promise.resolve(99); });
  const r3 = s3.run();
  assert.equal(r3.ok, false);
  assert.equal(r3.fault.code, 'InvalidState');
  assert.equal(r3.tasks.genPromiseRet.state, 'failed');
});

test('regression RC-R2-P1: cancelling a task suspended inside finally resumes via next() without aborting cleanup', () => {
  // 1. Task enters finally during normal execution and yields ctx.cleanupStep(1), then is cancelled.
  const sched1 = new TaskGraphScheduler({ maxFuel: 200, cleanupFuel: 8 });
  const log1 = [];
  sched1.addTask('worker', function* (ctx) {
    ctx.onCleanup('hook', () => { log1.push('onCleanup'); });
    try {
      yield ctx.step(1);
    } finally {
      log1.push('finally-start');
      yield ctx.cleanupStep(1);
      log1.push('finally-after-cleanup-step');
      yield ctx.cleanupStep(1);
      log1.push('finally-end');
    }
  });
  sched1.addTask('stopper', function* (ctx) {
    yield ctx.step(1);
    yield ctx.step(1);
    yield ctx.cancel('worker', 'StopDuringFinally');
    return 'done';
  });
  const rep1 = sched1.run();
  assert.equal(rep1.ok, true);
  assert.equal(rep1.tasks.worker.state, 'cancelled');
  assert.deepEqual(log1, ['finally-start', 'finally-after-cleanup-step', 'finally-end', 'onCleanup']);

  // 2. Task calls ctx.enterFinally() and blocks on channel recv inside finally, then is cancelled.
  const sched2 = new TaskGraphScheduler({ maxFuel: 200, cleanupFuel: 8 });
  const ch = sched2.createChannel('cleanup-wait', 1);
  const log2 = [];
  sched2.addTask('worker', function* (ctx) {
    try {
      yield ctx.step(1);
    } finally {
      ctx.enterFinally();
      log2.push('finally-enter');
      const r = yield ctx.recv(ch);
      log2.push('finally-resumed:' + r.ok + ':' + r.reason);
    }
  });
  sched2.addTask('stopper', function* (ctx) {
    yield ctx.step(1);
    yield ctx.step(1);
    yield ctx.cancel('worker', 'StopBlockedFinally');
    return 'done';
  });
  const rep2 = sched2.run();
  assert.equal(rep2.ok, true);
  assert.equal(rep2.tasks.worker.state, 'cancelled');
  assert.deepEqual(log2, ['finally-enter', 'finally-resumed:false:StopBlockedFinally']);

  // 3. Re-entrant drain attempt while draining finally is safely ignored without double return().
  const sched3 = new TaskGraphScheduler({ maxFuel: 200, cleanupFuel: 8 });
  const ch3 = sched3.createChannel('reent-wait', 1);
  const log3 = [];
  sched3.addTask('worker', function* (ctx) {
    try {
      yield ctx.recv(ch3);
    } finally {
      log3.push('reent-1');
      // Attempt direct re-entrant drain call while already draining.
      sched3._drainGeneratorFinally(sched3._tasks.get('worker'), 'Nested');
      yield ctx.cleanupStep(1);
      log3.push('reent-2');
    }
  });
  sched3.addTask('stopper', function* (ctx) {
    yield ctx.step(1);
    yield ctx.cancel('worker', 'Outer');
    return 'ok';
  });
  const rep3 = sched3.run();
  assert.equal(rep3.ok, true);
  assert.deepEqual(log3, ['reent-1', 'reent-2']);

  // 4. Infinite cleanupStep loop inside finally remains bounded by cleanupFuel.
  const sched4 = new TaskGraphScheduler({ maxFuel: 200, cleanupFuel: 3 });
  let spins = 0;
  sched4.addTask('runaway', function* (ctx) {
    try {
      yield ctx.step(1);
    } finally {
      while (true) {
        spins++;
        yield ctx.cleanupStep(1);
      }
    }
  });
  sched4.addTask('stopper', function* (ctx) {
    yield ctx.step(1);
    yield ctx.step(1);
    yield ctx.cancel('runaway', 'Cap');
    return 'ok';
  });
  const rep4 = sched4.run();
  assert.equal(rep4.ok, true);
  assert.equal(rep4.tasks.runaway.state, 'cancelled');
  assert.equal(spins <= 5, true);
  // Aborted early by cleanupFuel cap -> cleanupRan MUST be false!
  assert.equal(rep4.tasks.runaway.cleanupRan, false);
});

test('regression RC-R3-P1: cleanupStep never persists past finally and cleanupRan reflects actual completion', () => {
  // 1. After an inner finally yields cleanupStep(1) and exits back into normal work,
  //    a subsequent cancellation at a normal yield MUST abort via gen.return(), NOT resume normal work!
  const sched1 = new TaskGraphScheduler({ maxFuel: 200, cleanupFuel: 8 });
  const log1 = [];
  sched1.addTask('worker', function* (ctx) {
    try {
      yield ctx.step(1);
    } finally {
      log1.push('inner-finally-1');
      yield ctx.cleanupStep(1);
      log1.push('inner-finally-2');
    }
    log1.push('normal-before-cancel');
    yield ctx.step(1);
    log1.push('normal-after-cancel-MUST-NOT-RUN');
  });
  sched1.addTask('stopper', function* (ctx) {
    yield ctx.step(1);
    yield ctx.step(1);
    yield ctx.cancel('worker', 'CancelNormalWork');
    return 'stopped';
  });
  const rep1 = sched1.run();
  assert.equal(rep1.ok, true);
  assert.equal(rep1.tasks.worker.state, 'cancelled');
  assert.equal(rep1.tasks.worker.cleanupRan, true);
  assert.deepEqual(log1, ['inner-finally-1', 'inner-finally-2', 'normal-before-cancel']);

  // 2. Same non-persistence check for ctx.enterFinally() followed by resumption into normal work.
  const sched2 = new TaskGraphScheduler({ maxFuel: 200, cleanupFuel: 8 });
  const log2 = [];
  sched2.addTask('worker', function* (ctx) {
    try {
      yield ctx.step(1);
    } finally {
      ctx.enterFinally();
      log2.push('enter-finally');
      yield ctx.step(1);
      log2.push('exit-finally');
    }
    log2.push('back-in-normal');
    yield ctx.step(1);
    log2.push('MUST-NOT-RUN');
  });
  sched2.addTask('stopper', function* (ctx) {
    yield ctx.step(1);
    yield ctx.step(1);
    yield ctx.cancel('worker', 'CancelAfterEnterFinally');
    return 'stopped';
  });
  const rep2 = sched2.run();
  assert.equal(rep2.ok, true);
  assert.equal(rep2.tasks.worker.state, 'cancelled');
  assert.deepEqual(log2, ['enter-finally', 'exit-finally', 'back-in-normal']);

  // 3. cleanupRan is false when generator finally throws before reaching done: true,
  //    or when cleanupFuel aborts a finally yield loop early.
  const sched3 = new TaskGraphScheduler({ maxFuel: 200, cleanupFuel: 4 });
  const ch = sched3.createChannel('wait-throw', 1);
  sched3.addTask('throwing-finally', function* (ctx) {
    try {
      yield ctx.recv(ch);
    } finally {
      throw new Error('cleanup exploded');
    }
  });
  sched3.addTask('stopper', function* (ctx) {
    yield ctx.step(1);
    yield ctx.cancel('throwing-finally', 'Stop');
    return 'ok';
  });
  const rep3 = sched3.run();
  assert.equal(rep3.ok, true);
  assert.equal(rep3.tasks['throwing-finally'].state, 'cancelled');
  assert.equal(rep3.tasks['throwing-finally'].cleanupRan, false);

  // 4. cleanupRan is true when finally completes cleanly to done: true.
  const sched4 = new TaskGraphScheduler({ maxFuel: 200, cleanupFuel: 4 });
  const ch4 = sched4.createChannel('wait-ok', 1);
  sched4.addTask('clean-finally', function* (ctx) {
    try {
      yield ctx.recv(ch4);
    } finally {
      yield ctx.cleanupStep(1);
    }
  });
  sched4.addTask('stopper', function* (ctx) {
    yield ctx.step(1);
    yield ctx.cancel('clean-finally', 'Stop');
    return 'ok';
  });
  const rep4 = sched4.run();
  assert.equal(rep4.ok, true);
  assert.equal(rep4.tasks['clean-finally'].state, 'cancelled');
  assert.equal(rep4.tasks['clean-finally'].cleanupRan, true);
});

test('regression RC-R4-P1: cancel at cleanupStep closes immediately at next non-cleanup yield and cleanupRan fails on any hook or generator throw', () => {
  // (a) Cancel while suspended at cleanupStep inside inner finally MUST finish that finally
  //     and immediately close via gen.return() on the next ordinary step (never advancing past it).
  const schedA = new TaskGraphScheduler({ maxFuel: 200, cleanupFuel: 8 });
  const logA = [];
  schedA.addTask('worker', function* (ctx) {
    try {
      try {
        yield ctx.step(1);
      } finally {
        logA.push('inner-1');
        yield ctx.cleanupStep(1);
        logA.push('inner-2');
      }
      logA.push('post-inner-before-step');
      yield ctx.step(1);
      logA.push('ordinary-after-step-MUST-NOT-RUN');
    } finally {
      logA.push('outer-finally');
    }
  });
  schedA.addTask('stopper', function* (ctx) {
    yield ctx.step(1);
    yield ctx.cancel('worker', 'StopAtCleanupStep');
    return 'done';
  });
  const repA = schedA.run();
  assert.equal(repA.ok, true);
  assert.equal(repA.tasks.worker.state, 'cancelled');
  assert.equal(repA.tasks.worker.cleanupRan, true);
  assert.deepEqual(logA, ['inner-1', 'inner-2', 'post-inner-before-step', 'outer-finally']);

  // (b) Any throwing onCleanup hook sets cleanupRan === false even if other hooks and generator succeed.
  const schedB = new TaskGraphScheduler({ maxFuel: 200, cleanupFuel: 8 });
  let ranSecondHook = false;
  schedB.addTask('hook-fail', function* (ctx) {
    ctx.onCleanup('first-ok', () => { ranSecondHook = true; });
    ctx.onCleanup('throws', () => { throw new Error('hook boom'); });
    yield ctx.step(1);
    return 'ok';
  });
  const repB = schedB.run();
  assert.equal(repB.ok, true);
  assert.equal(repB.tasks['hook-fail'].state, 'completed');
  assert.equal(ranSecondHook, true);
  assert.equal(repB.tasks['hook-fail'].cleanupRan, false);
  assert.equal(repB.tasks['hook-fail'].cleanupLog.some(e => e.label === 'throws' && e.ok === false), true);

  // (c) Generator throwing inside finally during normal execution sets cleanupRan === false.
  const schedC = new TaskGraphScheduler({ maxFuel: 200, cleanupFuel: 8 });
  let hookRanOnThrow = false;
  schedC.addTask('normal-finally-throw', function* (ctx) {
    ctx.onCleanup('after-throw', () => { hookRanOnThrow = true; });
    try {
      yield ctx.step(1);
    } finally {
      throw new Error('finally boom during normal run');
    }
  });
  const repC = schedC.run();
  assert.equal(repC.ok, true);
  assert.equal(repC.tasks['normal-finally-throw'].state, 'failed');
  assert.equal(hookRanOnThrow, true);
  assert.equal(repC.tasks['normal-finally-throw'].cleanupRan, false);
});

test('regression RC-R5-P1: throwing null or undefined in generator or cleanup hook stays safe and runs remaining hooks', () => {
  // 1. Cleanup hooks throwing null and undefined still run earlier LIFO hooks and set cleanupRan === false.
  const sched1 = new TaskGraphScheduler({ maxFuel: 200, cleanupFuel: 8 });
  const hooksRan = [];
  sched1.addTask('hook-primitives', function* (ctx) {
    ctx.onCleanup('survives', () => { hooksRan.push('survives'); });
    ctx.onCleanup('throw-undef', () => { throw undefined; });
    ctx.onCleanup('throw-null', () => { throw null; });
    yield ctx.step(1);
    return 'ok';
  });
  const rep1 = sched1.run();
  assert.equal(rep1.ok, true);
  assert.equal(rep1.tasks['hook-primitives'].state, 'completed');
  assert.equal(rep1.tasks['hook-primitives'].cleanupRan, false);
  assert.deepEqual(hooksRan, ['survives']);
  assert.deepEqual(rep1.tasks['hook-primitives'].cleanupLog, [
    { label: 'throw-null', ok: false, error: 'null' },
    { label: 'throw-undef', ok: false, error: 'undefined' },
    { label: 'survives', ok: true },
  ]);

  // 2. Generators throwing null and undefined settle cleanly as TaskFailed, run cleanup hooks, and set cleanupRan === false.
  const sched2 = new TaskGraphScheduler({ maxFuel: 200, cleanupFuel: 8 });
  const genHooks = [];
  sched2.addTask('gen-throw-null', function* (ctx) {
    ctx.onCleanup('h-null', () => { genHooks.push('h-null'); });
    yield ctx.step(1);
    throw null;
  });
  sched2.addTask('gen-throw-undef', function* (ctx) {
    ctx.onCleanup('h-undef', () => { genHooks.push('h-undef'); });
    yield ctx.step(1);
    throw undefined;
  });
  const rep2 = sched2.run();
  assert.equal(rep2.ok, true);
  assert.equal(rep2.tasks['gen-throw-null'].state, 'failed');
  assert.equal(rep2.tasks['gen-throw-null'].error.code, 'TaskFailed');
  assert.equal(rep2.tasks['gen-throw-null'].error.message, 'null');
  assert.equal(rep2.tasks['gen-throw-null'].cleanupRan, false);
  assert.equal(rep2.tasks['gen-throw-undef'].state, 'failed');
  assert.equal(rep2.tasks['gen-throw-undef'].error.code, 'TaskFailed');
  assert.equal(rep2.tasks['gen-throw-undef'].error.message, 'undefined');
  assert.equal(rep2.tasks['gen-throw-undef'].cleanupRan, false);
  assert.deepEqual(genHooks, ['h-null', 'h-undef']);
});
