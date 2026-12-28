'use strict';

const { types } = require('node:util');
const { BoundedChannel, ConcurrencyFault } = require('./channel');

function isAsyncFunction(fn) {
  return types.isAsyncFunction(fn) ||
    (typeof fn === 'function' && fn.constructor && fn.constructor.name === 'AsyncGeneratorFunction');
}

function isThenable(value) {
  return value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof value.then === 'function';
}

function formatError(err) {
  try {
    if (err && typeof err === 'object' && typeof err.message === 'string') {
      return err.message;
    }
    return String(err);
  } catch {
    return 'Error';
  }
}

const HARD_CAPS = {
  maxTasks: 256,
  maxChannels: 64,
  maxFuel: 100000,
  maxSteps: 100000,
  starvationLimit: 1000,
  cleanupFuel: 256,
  maxTrace: 4096,
};

const DEFAULTS = {
  maxTasks: 64,
  maxChannels: 32,
  maxFuel: 10000,
  maxSteps: 10000,
  starvationLimit: 64,
  cleanupFuel: 64,
  maxTrace: 1024,
};

function resolveLimits(limits = {}) {
  const out = {};
  for (const [key, hard] of Object.entries(HARD_CAPS)) {
    const val = Object.hasOwn(limits, key) ? limits[key] : DEFAULTS[key];
    if (!Number.isSafeInteger(val) || val < 1 || val > hard) {
      throw new ConcurrencyFault('Limit', { field: key, value: val, max: hard });
    }
    out[key] = val;
  }
  return out;
}

class TaskGraphScheduler {
  constructor(limits = {}) {
    this.limits = resolveLimits(limits);
    this._tasks = new Map();
    this._channels = new Map();
    this._ready = [];
    this._orderSeq = 0;
    this._steps = 0;
    this._fuelUsed = 0;
    this._peakLiveTasks = 0;
    this._liveTasks = 0;
    this._trace = [];
    this._traceTruncated = false;
    this._running = false;
  }

  createChannel(name, capacity, opts) {
    if (this._channels.size >= this.limits.maxChannels) {
      throw new ConcurrencyFault('ChannelLimit', { max: this.limits.maxChannels });
    }
    if (this._channels.has(name)) {
      throw new ConcurrencyFault('Duplicate', { channel: name });
    }
    const ch = new BoundedChannel(name, capacity, opts);
    this._channels.set(name, ch);
    return ch;
  }

  getChannel(name) {
    return this._channels.get(name);
  }

  addTask(id, fn, { dependsOn = [], priority = 0, parentId = null } = {}) {
    if (typeof id !== 'string' || !id.length) {
      throw new ConcurrencyFault('InvalidState', { field: 'id' });
    }
    if (typeof fn !== 'function') {
      throw new ConcurrencyFault('InvalidState', { field: 'fn', taskId: id });
    }
    if (isAsyncFunction(fn)) {
      throw new ConcurrencyFault('InvalidState', { field: 'fn', reason: 'AsyncUnsupported', taskId: id });
    }
    if (this._tasks.has(id)) {
      throw new ConcurrencyFault('Duplicate', { taskId: id });
    }
    if (this._tasks.size >= this.limits.maxTasks) {
      throw new ConcurrencyFault('TaskLimit', { max: this.limits.maxTasks, taskId: id });
    }
    if (!Number.isSafeInteger(priority) || priority < 0 || priority > 3) {
      throw new ConcurrencyFault('Limit', { field: 'priority', value: priority });
    }
    if (!Array.isArray(dependsOn)) {
      throw new ConcurrencyFault('InvalidState', { field: 'dependsOn', taskId: id });
    }
    const depsCopy = [];
    for (let i = 0; i < dependsOn.length; i++) {
      const dep = dependsOn[i];
      if (typeof dep !== 'string' || !dep.length) {
        throw new ConcurrencyFault('InvalidState', { field: 'dependsOn', taskId: id });
      }
      depsCopy.push(dep);
    }
    let parent = null;
    if (parentId !== null) {
      if (typeof parentId !== 'string' || !parentId.length) {
        throw new ConcurrencyFault('InvalidState', { parentId, taskId: id });
      }
      parent = this._tasks.get(parentId);
      if (!parent) throw new ConcurrencyFault('InvalidState', { parentId, taskId: id });
    }
    if (this._running) {
      for (const dep of depsCopy) {
        if (dep === id) {
          throw new ConcurrencyFault('Cycle', { cycle: [id, id] });
        }
        if (!this._tasks.has(dep)) {
          throw new ConcurrencyFault('MissingDependency', { taskId: id, dependency: dep });
        }
      }
    }
    const task = {
      id,
      seq: this._orderSeq++,
      fn,
      dependsOn: depsCopy,
      priority,
      parentId,
      children: [],
      state: 'pending', // pending | ready | blocked | completed | cancelled | failed
      gen: null,
      resumeValue: undefined,
      resumeError: null,
      result: undefined,
      error: null,
      steps: 0,
      fuel: 0,
      readySinceStep: null,
      blockedOn: null,
      blockedChannel: null,
      blockedWaiter: null,
      awaitingTaskId: null,
      awaiters: [],
      cleanups: [],
      cleanupRan: false,
      _cleanupsInvoked: false,
      cleanupLog: [],
      inFinally: false,
      _enteredFinallyThisTick: false,
      _drainingFinally: false,
      lastCommand: null,
    };
    this._tasks.set(id, task);
    if (parent !== null) {
      parent.children.push(id);
    }
    if (this._running) {
      this._tryActivate(task);
    }
    return id;
  }

  _record(event) {
    if (this._trace.length >= this.limits.maxTrace) {
      this._traceTruncated = true;
      return;
    }
    this._trace.push({ step: this._steps, ...event });
  }

  _validateGraph() {
    // Check all dependencies exist and graph is acyclic (3-color DFS).
    const color = new Map(); // 0=white, 1=gray, 2=black
    for (const task of this._tasks.values()) {
      for (const dep of task.dependsOn) {
        if (!this._tasks.has(dep)) {
          throw new ConcurrencyFault('MissingDependency', { taskId: task.id, dependency: dep });
        }
      }
      color.set(task.id, 0);
    }
    const visit = (id, stack) => {
      color.set(id, 1);
      stack.push(id);
      const task = this._tasks.get(id);
      for (const dep of task.dependsOn) {
        const c = color.get(dep);
        if (c === 1) {
          throw new ConcurrencyFault('Cycle', { cycle: [...stack.slice(stack.indexOf(dep)), dep] });
        }
        if (c === 0) visit(dep, stack);
      }
      stack.pop();
      color.set(id, 2);
    };
    for (const id of this._tasks.keys()) {
      if (color.get(id) === 0) visit(id, []);
    }
  }

  _validateSingleTaskDeps(task) {
    for (const dep of task.dependsOn) {
      if (!this._tasks.has(dep)) {
        throw new ConcurrencyFault('MissingDependency', { taskId: task.id, dependency: dep });
      }
      if (dep === task.id) {
        throw new ConcurrencyFault('Cycle', { cycle: [task.id, task.id] });
      }
    }
  }

  _enqueueReady(task) {
    if (task.state === 'ready') return;
    const wasTerminal = ['completed', 'cancelled', 'failed'].includes(task.state);
    if (wasTerminal) return;
    if (task.state === 'pending') {
      this._liveTasks++;
      if (this._liveTasks > this._peakLiveTasks) this._peakLiveTasks = this._liveTasks;
    }
    task.state = 'ready';
    task.blockedOn = null;
    task.blockedChannel = null;
    task.blockedWaiter = null;
    task.awaitingTaskId = null;
    if (task.readySinceStep === null) task.readySinceStep = this._steps;
    this._ready.push(task);
  }

  _tryActivate(task) {
    if (task.state !== 'pending') return;
    for (const depId of task.dependsOn) {
      const dep = this._tasks.get(depId);
      if (dep.state === 'cancelled' || dep.state === 'failed') {
        this._cancelSubtree(task.id, 'DependencyFailed');
        return;
      }
      if (dep.state !== 'completed') return;
    }
    this._enqueueReady(task);
  }

  _consumeFuel(task, cost) {
    if (!Number.isSafeInteger(cost) || cost < 0) {
      throw new ConcurrencyFault('Limit', { taskId: task.id, cost });
    }
    if (this._fuelUsed + cost > this.limits.maxFuel) {
      throw new ConcurrencyFault('FuelExhausted', {
        taskId: task.id,
        used: this._fuelUsed,
        requested: cost,
        maxFuel: this.limits.maxFuel,
      });
    }
    this._fuelUsed += cost;
    task.fuel += cost;
  }

  _detachWaiters(task) {
    if (task.blockedChannel && task.blockedWaiter) {
      task.blockedChannel.cancelWaiter(task.blockedWaiter);
    }
    task.blockedChannel = null;
    task.blockedWaiter = null;
    if (task.awaitingTaskId) {
      const target = this._tasks.get(task.awaitingTaskId);
      if (target) target.awaiters = target.awaiters.filter(id => id !== task.id);
      task.awaitingTaskId = null;
    }
    this._ready = this._ready.filter(t => t.id !== task.id);
  }

  _runCleanups(task, reason, finallyCompleted = true) {
    if (task._cleanupsInvoked) return;
    task._cleanupsInvoked = true;
    this._detachWaiters(task);
    // Execute registered cleanup callbacks in LIFO order with bounded cleanup fuel.
    let budget = this.limits.cleanupFuel;
    let allHooksOk = true;
    for (let i = task.cleanups.length - 1; i >= 0; i--) {
      if (budget <= 0) {
        allHooksOk = false;
        break;
      }
      budget--;
      const { label, fn } = task.cleanups[i];
      try {
        fn({ taskId: task.id, reason });
        task.cleanupLog.push({ label, ok: true });
      } catch (err) {
        allHooksOk = false;
        task.cleanupLog.push({ label, ok: false, error: formatError(err) });
      }
    }
    task.cleanups.length = 0;
    task.cleanupRan = Boolean(finallyCompleted && allHooksOk);
  }

  // Deterministic cleanup contract:
  // - If a task is suspended outside `finally`, `_drainGeneratorFinally` calls
  //   `gen.return()` once to enter `finally`, then advances any yields inside
  //   `finally` via `gen.next()` within `cleanupFuel`.
  // - If a task is currently suspended inside `finally` (via `ctx.cleanupStep()`
  //   or `ctx.enterFinally()` on that exact yield), `_drainGeneratorFinally`
  //   advances once with `gen.next()` and continues with `gen.next()` only while
  //   yielded commands remain `cleanup_step`; the instant a non-`cleanup_step`
  //   yield is reached (ordinary code after `finally`), `gen.return()` is called
  //   immediately to close the generator instead of advancing ordinary work.
  // - `task.inFinally` is cleared immediately on resumption and never persists
  //   across subsequent non-`cleanup_step` yields.
  // - Returns `true` iff the generator cleanly reached `done: true` (no fuel
  //   exhaustion abort, no async yield, and no uncaught error in `finally`).
  // - Re-entrant calls on the same task are ignored via `_drainingFinally`.
  _drainGeneratorFinally(task, reason) {
    if (!task.gen || typeof task.gen.return !== 'function') return true;
    if (task._drainingFinally) return false;
    task._drainingFinally = true;
    let budget = this.limits.cleanupFuel;
    let completed = false;
    let returned = false;
    const isStepOp = cmd => cmd && typeof cmd === 'object' &&
      (cmd.op === 'step' || cmd.op === 'cleanup_step');
    const isCleanupStepOp = cmd => cmd && typeof cmd === 'object' &&
      cmd.op === 'cleanup_step';
    try {
      let res;
      if (task.inFinally) {
        if (typeof task.gen.next !== 'function' || budget <= 0) return false;
        budget--;
        const resumeVal = isStepOp(task.lastCommand) ? undefined : { ok: false, reason };
        res = task.gen.next(resumeVal);
      } else {
        task.inFinally = true;
        returned = true;
        res = task.gen.return();
      }
      while (res && !res.done && !isThenable(res) && budget > 0) {
        if (!returned && !isCleanupStepOp(res.value)) {
          // Left `finally` into ordinary code: close immediately with `gen.return()`.
          returned = true;
          res = task.gen.return();
          continue;
        }
        budget--;
        if (typeof task.gen.next !== 'function') break;
        const resumeVal = isStepOp(res.value) ? undefined : { ok: false, reason };
        res = task.gen.next(resumeVal);
      }
      if (res && res.done && !isThenable(res)) {
        completed = true;
      } else if (res && !res.done && !isThenable(res)) {
        // Fuel cap hit during finally yields; attempt one final close and report incomplete cleanup.
        task.gen.return();
        completed = false;
      }
    } catch {
      /* ignore cleanup close errors; cleanup did not complete cleanly */
      completed = false;
    } finally {
      task._drainingFinally = false;
      task.inFinally = false;
      task._enteredFinallyThisTick = false;
    }
    return completed;
  }

  _settleTask(task, finalState, { result, error, reason, generatorThrew = false } = {}) {
    if (['completed', 'cancelled', 'failed'].includes(task.state)) return;
    const wasActive = task.state !== 'pending';
    task.state = finalState;
    task.blockedOn = null;
    task.readySinceStep = null;
    task.result = result;
    task.error = error ?? null;
    // Detach all channel/awaiter/ready registrations BEFORE running generator
    // finally blocks or cleanup hooks so a task cannot swallow its own sends.
    this._detachWaiters(task);
    // Close generator cleanly if still suspended, draining yields inside finally within cleanupFuel.
    const finallyCompleted = generatorThrew
      ? false
      : this._drainGeneratorFinally(task, reason ?? finalState);
    this._runCleanups(task, reason ?? finalState, finallyCompleted);
    if (wasActive && this._liveTasks > 0) this._liveTasks--;
    this._record({ type: finalState, taskId: task.id, reason: reason ?? finalState });

    // Structured concurrency: when a parent cancels or fails, cancel all live descendants.
    if (finalState === 'cancelled' || finalState === 'failed') {
      for (const childId of task.children) {
        this._cancelSubtree(childId, 'ParentCancelled');
      }
    }

    // Wake any tasks explicitly awaiting this task.
    const awaiters = task.awaiters.splice(0);
    for (const aw of awaiters) {
      const waiter = this._tasks.get(aw);
      if (!waiter || waiter.state !== 'blocked') continue;
      waiter.resumeValue = finalState === 'completed'
        ? { ok: true, value: result }
        : { ok: false, state: finalState, error: task.error };
      this._enqueueReady(waiter);
    }

    // Activate dependent DAG tasks.
    for (const candidate of this._tasks.values()) {
      if (candidate.state === 'pending' && candidate.dependsOn.includes(task.id)) {
        this._tryActivate(candidate);
      }
    }
  }

  _collectSubtree(taskId, out = [], visited = new Set()) {
    if (visited.has(taskId)) return out;
    visited.add(taskId);
    const task = this._tasks.get(taskId);
    if (!task) return out;
    // Always traverse children first (structured teardown order) even when an
    // intermediate parent already completed, so live grandchildren are cancelled.
    for (const childId of task.children) {
      this._collectSubtree(childId, out, visited);
    }
    if (!['completed', 'cancelled', 'failed'].includes(task.state)) {
      out.push(task);
    }
    return out;
  }

  _cancelSubtree(taskId, reason = 'Cancelled') {
    while (true) {
      const doomed = this._collectSubtree(taskId);
      if (doomed.length === 0) break;
      // Pass 1: detach all doomed waiters before any generator finally/cleanup hook runs.
      for (const task of doomed) this._detachWaiters(task);
      // Pass 2: run generator finally blocks and LIFO cleanups.
      for (const task of doomed) {
        this._settleTask(task, 'cancelled', {
          error: new ConcurrencyFault('Cancelled', { taskId: task.id, reason }),
          reason,
        });
      }
    }
  }

  _makeContext(task) {
    const scheduler = this;
    return {
      id: task.id,
      step(cost = 1) { return { op: 'step', cost }; },
      cleanupStep(cost = 1) { return { op: 'cleanup_step', cost }; },
      enterFinally() {
        task._enteredFinallyThisTick = true;
        task.inFinally = true;
      },
      send(channel, value) { return { op: 'send', channel, value }; },
      recv(channel) { return { op: 'recv', channel }; },
      awaitTask(targetId) { return { op: 'awaitTask', targetId }; },
      cancel(targetId, reason = 'Cancelled') { return { op: 'cancel', targetId, reason }; },
      spawn(childId, fn, opts = {}) {
        return scheduler.addTask(childId, fn, { ...opts, parentId: task.id });
      },
      onCleanup(label, fn) {
        if (typeof label === 'function') {
          fn = label;
          label = 'cleanup_' + task.cleanups.length;
        }
        if (typeof fn !== 'function') {
          throw new ConcurrencyFault('InvalidState', { taskId: task.id, field: 'cleanup' });
        }
        task.cleanups.push({ label, fn });
      },
      depResult(depId) {
        const dep = scheduler._tasks.get(depId);
        if (!dep || dep.state !== 'completed') {
          throw new ConcurrencyFault('InvalidState', { taskId: task.id, dependency: depId });
        }
        return dep.result;
      },
    };
  }

  _pickNextReady() {
    if (this._ready.length === 0) return null;
    // Highest priority first; FIFO within same priority level.
    let bestIdx = 0;
    for (let i = 1; i < this._ready.length; i++) {
      if (this._ready[i].priority > this._ready[bestIdx].priority) {
        bestIdx = i;
      }
    }
    const [picked] = this._ready.splice(bestIdx, 1);
    return picked;
  }

  _checkStarvation() {
    for (const task of this._ready) {
      if (task.readySinceStep !== null && (this._steps - task.readySinceStep) >= this.limits.starvationLimit) {
        throw new ConcurrencyFault('Starvation', {
          taskId: task.id,
          waitedSteps: this._steps - task.readySinceStep,
          starvationLimit: this.limits.starvationLimit,
        });
      }
    }
  }

  _detectDeadlock() {
    const blocked = [];
    for (const task of this._tasks.values()) {
      if (task.state === 'blocked' || task.state === 'pending') {
        blocked.push({ id: task.id, state: task.state, blockedOn: task.blockedOn });
      }
    }
    if (blocked.length > 0) {
      throw new ConcurrencyFault('Deadlock', { blocked });
    }
  }

  _handleCommand(task, cmd) {
    if (!cmd || typeof cmd !== 'object') {
      throw new ConcurrencyFault('InvalidState', { taskId: task.id, command: cmd });
    }
    task.lastCommand = cmd;
    if (cmd.op === 'cleanup_step') {
      task.inFinally = true;
    } else if (!task._enteredFinallyThisTick) {
      task.inFinally = false;
    }
    task._enteredFinallyThisTick = false;
    switch (cmd.op) {
      case 'step': {
        this._consumeFuel(task, cmd.cost ?? 1);
        task.readySinceStep = this._steps;
        this._enqueueReady(task);
        return;
      }
      case 'cleanup_step': {
        this._consumeFuel(task, cmd.cost ?? 1);
        task.readySinceStep = this._steps;
        this._enqueueReady(task);
        return;
      }
      case 'send': {
        this._consumeFuel(task, 1);
        const ch = typeof cmd.channel === 'string' ? this._channels.get(cmd.channel) : cmd.channel;
        if (!(ch instanceof BoundedChannel)) {
          throw new ConcurrencyFault('InvalidState', { taskId: task.id, channel: cmd.channel });
        }
        const immediate = ch.trySend(cmd.value);
        if (immediate.ok || immediate.reason === 'Closed') {
          task.resumeValue = immediate;
          task.readySinceStep = this._steps;
          this._enqueueReady(task);
          return;
        }
        const entry = ch.enqueueSender(task.id, cmd.value, res => {
          if (task.state !== 'blocked') return;
          task.resumeValue = res;
          this._enqueueReady(task);
        });
        if (entry) {
          task.state = 'blocked';
          task.readySinceStep = null;
          task.blockedOn = { kind: 'send', channel: ch.name };
          task.blockedChannel = ch;
          task.blockedWaiter = entry;
        }
        return;
      }
      case 'recv': {
        this._consumeFuel(task, 1);
        const ch = typeof cmd.channel === 'string' ? this._channels.get(cmd.channel) : cmd.channel;
        if (!(ch instanceof BoundedChannel)) {
          throw new ConcurrencyFault('InvalidState', { taskId: task.id, channel: cmd.channel });
        }
        const immediate = ch.tryRecv();
        if (immediate.ok || immediate.reason === 'Closed') {
          task.resumeValue = immediate;
          task.readySinceStep = this._steps;
          this._enqueueReady(task);
          return;
        }
        const entry = ch.enqueueReceiver(task.id, res => {
          if (task.state !== 'blocked') return;
          task.resumeValue = res;
          this._enqueueReady(task);
        });
        if (entry) {
          task.state = 'blocked';
          task.readySinceStep = null;
          task.blockedOn = { kind: 'recv', channel: ch.name };
          task.blockedChannel = ch;
          task.blockedWaiter = entry;
        }
        return;
      }
      case 'awaitTask': {
        this._consumeFuel(task, 1);
        const target = this._tasks.get(cmd.targetId);
        if (!target) {
          throw new ConcurrencyFault('InvalidState', { taskId: task.id, targetId: cmd.targetId });
        }
        if (target.id === task.id) {
          throw new ConcurrencyFault('Deadlock', {
            blocked: [{ id: task.id, state: 'blocked', blockedOn: { kind: 'awaitTask', targetId: task.id } }],
          });
        }
        if (['completed', 'cancelled', 'failed'].includes(target.state)) {
          task.resumeValue = target.state === 'completed'
            ? { ok: true, value: target.result }
            : { ok: false, state: target.state, error: target.error };
          task.readySinceStep = this._steps;
          this._enqueueReady(task);
          return;
        }
        task.state = 'blocked';
        task.readySinceStep = null;
        task.blockedOn = { kind: 'awaitTask', targetId: target.id };
        task.awaitingTaskId = target.id;
        target.awaiters.push(task.id);
        return;
      }
      case 'cancel': {
        this._consumeFuel(task, 1);
        this._cancelSubtree(cmd.targetId, cmd.reason ?? 'Cancelled');
        if (task.state !== 'cancelled') {
          task.resumeValue = { ok: true };
          task.readySinceStep = this._steps;
          this._enqueueReady(task);
        }
        return;
      }
      default:
        throw new ConcurrencyFault('InvalidState', { taskId: task.id, op: cmd.op });
    }
  }

  _cleanupAllRemaining(reason) {
    // Loop until no non-terminal tasks remain, cancelling any tasks added during
    // a doomed task's finally or cleanup hook.
    while (true) {
      const doomed = [];
      for (const task of this._tasks.values()) {
        if (!['completed', 'cancelled', 'failed'].includes(task.state)) {
          doomed.push(task);
        }
      }
      if (doomed.length === 0) break;
      // Pass 1: detach ALL doomed waiters across all tasks before ANY finally/cleanup hook runs.
      for (const task of doomed) {
        this._detachWaiters(task);
      }
      // Pass 2: settle every doomed task and execute its finally/cleanup hooks.
      for (const task of doomed) {
        this._settleTask(task, 'cancelled', {
          error: new ConcurrencyFault('Cancelled', { taskId: task.id, reason }),
          reason,
        });
      }
    }
  }

  run() {
    this._validateGraph();
    this._running = true;
    for (const task of this._tasks.values()) {
      this._tryActivate(task);
    }

    let fault = null;
    try {
      while (true) {
        this._checkStarvation();
        const task = this._pickNextReady();
        if (!task) {
          this._detectDeadlock();
          break;
        }
        if (this._steps >= this.limits.maxSteps) {
          throw new ConcurrencyFault('Limit', {
            steps: this._steps,
            maxSteps: this.limits.maxSteps,
          });
        }
        this._steps++;
        task.state = 'running';
        task.steps++;
        task.readySinceStep = null;
        this._consumeFuel(task, 1);
        this._record({ type: 'tick', taskId: task.id, fuelUsed: this._fuelUsed });

        let stepped;
        let asyncFault = null;
        try {
          if (!task.gen) {
            const ret = task.fn(this._makeContext(task));
            if (isThenable(ret)) {
              if (types.isPromise(ret)) ret.catch(() => {});
              asyncFault = new ConcurrencyFault('InvalidState', { taskId: task.id, reason: 'AsyncUnsupported' });
            } else if (!ret || typeof ret.next !== 'function') {
              // Plain synchronous task function supported too.
              this._settleTask(task, 'completed', { result: ret });
              continue;
            } else {
              task.gen = ret;
              stepped = task.gen.next();
            }
          } else {
            const arg = task.resumeValue;
            task.resumeValue = undefined;
            task.inFinally = false;
            task._enteredFinallyThisTick = false;
            stepped = task.gen.next(arg);
          }
          if (!asyncFault && isThenable(stepped)) {
            if (types.isPromise(stepped)) stepped.catch(() => {});
            task.gen = null;
            asyncFault = new ConcurrencyFault('InvalidState', { taskId: task.id, reason: 'AsyncUnsupported' });
          } else if (!asyncFault && stepped && stepped.done && isThenable(stepped.value)) {
            if (types.isPromise(stepped.value)) stepped.value.catch(() => {});
            asyncFault = new ConcurrencyFault('InvalidState', { taskId: task.id, reason: 'AsyncUnsupported' });
          }
        } catch (err) {
          const wrapped = err instanceof ConcurrencyFault
            ? err
            : new ConcurrencyFault('TaskFailed', { taskId: task.id, message: formatError(err) });
          this._settleTask(task, 'failed', {
            error: wrapped,
            reason: wrapped.detail.code,
            generatorThrew: true,
          });
          continue;
        }
        if (asyncFault) {
          this._settleTask(task, 'failed', { error: asyncFault, reason: asyncFault.detail.code });
          throw asyncFault;
        }

        if (stepped.done) {
          // Structured concurrency: cancel any still-unfinished children if parent exits without awaiting?
          // Wait: if children are still running, settle parent completed; parent failure/cancel cascades.
          this._settleTask(task, 'completed', { result: stepped.value });
        } else {
          this._handleCommand(task, stepped.value);
        }
      }
    } catch (err) {
      fault = err instanceof ConcurrencyFault
        ? err
        : new ConcurrencyFault('InvalidState', { message: formatError(err) });
      this._cleanupAllRemaining(fault.detail.code);
    } finally {
      this._running = false;
    }

    const tasks = {};
    for (const [id, t] of this._tasks.entries()) {
      tasks[id] = {
        state: t.state,
        result: t.result,
        error: t.error ? t.error.detail : null,
        steps: t.steps,
        fuel: t.fuel,
        cleanupRan: t.cleanupRan,
        cleanupLog: t.cleanupLog,
      };
    }

    const channels = {};
    for (const [name, ch] of this._channels.entries()) {
      channels[name] = ch.stats();
    }

    return {
      ok: fault === null,
      fault: fault ? fault.detail : null,
      steps: this._steps,
      fuelUsed: this._fuelUsed,
      fuelRemaining: this.limits.maxFuel - this._fuelUsed,
      peakLiveTasks: this._peakLiveTasks,
      tasks,
      channels,
      trace: this._trace,
      traceTruncated: this._traceTruncated,
    };
  }
}

module.exports = {
  TaskGraphScheduler,
  HARD_CAPS,
  DEFAULTS,
};
