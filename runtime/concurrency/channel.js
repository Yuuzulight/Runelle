'use strict';

const MAX_CHANNEL_CAPACITY = 1024;
const MAX_CHANNEL_WAITERS = 256;

class ConcurrencyFault extends Error {
  constructor(code, detail = {}) {
    super(code);
    this.name = 'ConcurrencyFault';
    this.detail = { code, ...detail };
  }
}

function assertPositiveInt(value, max, label) {
  if (!Number.isSafeInteger(value) || value < 1 || value > max) {
    throw new ConcurrencyFault('Limit', { field: label, value, max });
  }
}

class BoundedChannel {
  constructor(name, capacity, { maxWaiters = MAX_CHANNEL_WAITERS } = {}) {
    if (typeof name !== 'string' || !name.length) {
      throw new ConcurrencyFault('InvalidState', { field: 'name' });
    }
    assertPositiveInt(capacity, MAX_CHANNEL_CAPACITY, 'capacity');
    assertPositiveInt(maxWaiters, MAX_CHANNEL_WAITERS, 'maxWaiters');
    this.name = name;
    this.capacity = capacity;
    this.maxWaiters = maxWaiters;
    this._buffer = new Array(capacity);
    this._head = 0;
    this._tail = 0;
    this._size = 0;
    this._closed = false;
    this._sendWaiters = [];
    this._recvWaiters = [];
    this._stats = {
      sent: 0,
      received: 0,
      peakBuffered: 0,
      blockedSends: 0,
      blockedRecvs: 0,
      cancelledWaiters: 0,
    };
  }

  get size() { return this._size; }
  get closed() { return this._closed; }
  get pendingSenders() { return this._sendWaiters.length; }
  get pendingReceivers() { return this._recvWaiters.length; }

  _push(value) {
    this._buffer[this._tail] = value;
    this._tail = (this._tail + 1) % this.capacity;
    this._size++;
    if (this._size > this._stats.peakBuffered) {
      this._stats.peakBuffered = this._size;
    }
  }

  _shift() {
    const value = this._buffer[this._head];
    this._buffer[this._head] = undefined;
    this._head = (this._head + 1) % this.capacity;
    this._size--;
    return value;
  }

  // Non-blocking send. Wakes a waiting receiver directly if one exists.
  trySend(value) {
    if (this._closed) return { ok: false, reason: 'Closed' };
    if (this._recvWaiters.length > 0 && this._size === 0) {
      const waiter = this._recvWaiters.shift();
      this._stats.sent++;
      this._stats.received++;
      waiter.wake({ ok: true, value });
      return { ok: true, direct: true };
    }
    if (this._size >= this.capacity) {
      return { ok: false, reason: 'Full' };
    }
    this._push(value);
    this._stats.sent++;
    return { ok: true, direct: false };
  }

  // Non-blocking receive. Promotes a waiting sender into the freed slot.
  tryRecv() {
    if (this._size > 0) {
      const value = this._shift();
      this._stats.received++;
      if (this._sendWaiters.length > 0 && !this._closed) {
        const sender = this._sendWaiters.shift();
        this._push(sender.value);
        this._stats.sent++;
        sender.wake({ ok: true });
      }
      return { ok: true, value };
    }
    if (this._sendWaiters.length > 0 && !this._closed) {
      const sender = this._sendWaiters.shift();
      this._stats.sent++;
      this._stats.received++;
      sender.wake({ ok: true });
      return { ok: true, value: sender.value };
    }
    if (this._closed) return { ok: false, reason: 'Closed' };
    return { ok: false, reason: 'Empty' };
  }

  enqueueSender(taskId, value, wake) {
    if (this._closed) {
      wake({ ok: false, reason: 'Closed' });
      return null;
    }
    if (this._sendWaiters.length >= this.maxWaiters) {
      throw new ConcurrencyFault('ChannelLimit', { channel: this.name, taskId });
    }
    const entry = { taskId, value, wake };
    this._sendWaiters.push(entry);
    this._stats.blockedSends++;
    return entry;
  }

  enqueueReceiver(taskId, wake) {
    if (this._closed && this._size === 0) {
      wake({ ok: false, reason: 'Closed' });
      return null;
    }
    if (this._recvWaiters.length >= this.maxWaiters) {
      throw new ConcurrencyFault('ChannelLimit', { channel: this.name, taskId });
    }
    const entry = { taskId, wake };
    this._recvWaiters.push(entry);
    this._stats.blockedRecvs++;
    return entry;
  }

  cancelWaiter(target) {
    if (!target) return 0;
    const keep = typeof target === 'object'
      ? w => w !== target
      : w => w.taskId !== target;
    let removed = 0;
    const beforeSend = this._sendWaiters.length;
    this._sendWaiters = this._sendWaiters.filter(keep);
    removed += beforeSend - this._sendWaiters.length;
    const beforeRecv = this._recvWaiters.length;
    this._recvWaiters = this._recvWaiters.filter(keep);
    removed += beforeRecv - this._recvWaiters.length;
    this._stats.cancelledWaiters += removed;
    return removed;
  }

  close() {
    if (this._closed) return;
    this._closed = true;
    const senders = this._sendWaiters.splice(0);
    for (const s of senders) s.wake({ ok: false, reason: 'Closed' });
    if (this._size === 0) {
      const receivers = this._recvWaiters.splice(0);
      for (const r of receivers) r.wake({ ok: false, reason: 'Closed' });
    }
  }

  stats() {
    return {
      name: this.name,
      capacity: this.capacity,
      size: this._size,
      closed: this._closed,
      pendingSenders: this._sendWaiters.length,
      pendingReceivers: this._recvWaiters.length,
      ...this._stats,
    };
  }
}

module.exports = {
  BoundedChannel,
  ConcurrencyFault,
  MAX_CHANNEL_CAPACITY,
  MAX_CHANNEL_WAITERS,
};
