'use strict';

const { check, Fault } = require('./check');
const { performance } = require('node:perf_hooks');

const { addAbortListener } = require('node:events');

const caps = { live: 2 ** 21, calls: 16, tokens: 512, elapsed: 10000 };

// One host owns one pre-bound set of targets. Reuse it across submissions.
// authorize is synchronous and must attest the current targets and consent.
function createRunner({ page, note, compareDouble, completion, authorize,
  limits = {}, now = () => performance.now() } = {}) {
  const policy = {};
  for (const [key, cap] of Object.entries(caps)) {
    const n = Object.hasOwn(limits, key) ? limits[key] : cap;
    if (!Number.isSafeInteger(n) || n < 0) throw new TypeError(key);
    policy[key] = Math.min(n, cap);
  }
  const bound = { snapshot: page, read: note, compare: compareDouble, cue: completion };
  function clock() {
    const time = now();
    if (!Number.isFinite(time)) throw new TypeError('Invalid clock');
    return time;
  }
  let busy = false;
  async function run(source, { signal } = {}) {
    let start;
    try { start = clock(); }
    catch { return { error: { code: 'Engine' } }; }
    let job;
    try { job = check(source); }
    catch (e) { return { error: e instanceof Fault ? e.detail : { code: 'Syntax' } }; }
    const live = Math.min(job.live, policy.live);
    const elapsed = Math.min(job.elapsed, policy.elapsed);
    const deadline = start + elapsed;
    if (busy) return { error: { code: 'Unavailable' } };
    if (job.count > policy.calls || job.total > policy.tokens ||
        job.steps.some(s => s.max > live && ['snapshot','read','parallel'].includes(s.op)))
      return { error: { code: 'Limit' } };

    const controller = new AbortController();
    const values = new Map();
    const stats = { calls: 0, peak: 0, charged: 0 };
    let finish, terminal = false, at;
    const result = new Promise(resolve => { finish = resolve; });
    let release;
    const drained = new Promise(resolve => { release = resolve; });
    let timer, subscription;
    function settle(out) {
      if (terminal) return;
      terminal = true;
      clearTimeout(timer);
      subscription?.[Symbol.dispose]();
      // Each read snapshots the current ledger, including any pending drain.
      finish({ ...out, get stats() { return { ...stats }; }, drained });
      if (out.error) controller.abort();
    }
    function fail(code) { settle({ error: { code, line: at } }); }
    const cancel = () => fail('Cancelled');
    function guard() {
      if (signal?.aborted) cancel();
      if (clock() >= deadline) fail('Deadline');
      if (terminal) throw new Fault('Cancelled');
    }
    function permit(op) {
      guard();
      const method = op === 'snapshot' || op === 'read' ? bound[op]?.[op] : bound[op];
      if (typeof method !== 'function' || typeof authorize !== 'function' || authorize(op) !== true ||
          (job.legacyPage && op === 'snapshot' && page.backend !== 'Folio')) throw new Fault('Denied');
      guard();
    }
    function charge(n) {
      if (stats.charged + n > live) throw new Fault('Limit');
      stats.charged += n;
      stats.peak = Math.max(stats.peak, stats.charged);
    }
    function rejectCall(e) {
      const safe = ['Denied', 'Missing', 'Limit', 'Protocol', 'Unavailable'];
      fail(e instanceof Fault && safe.includes(e.message) ? e.message : 'Engine');
    }
    async function join(step) {
      charge(step.max);
      const results = await Promise.allSettled(step.children.map(async child => {
        try {
          for (const required of job.required) permit(required);
          stats.calls++;
          const options = { signal: controller.signal, maxBytes: child.max };
          let text;
          try {
            // Like native Ready, validate plain results before starting a sibling.
            // Only a pending adapter yields control to the next dispatch.
            text = child.op === 'snapshot' ? page.snapshot(options) : note.read(options);
            if (typeof text?.then === 'function') text = await text;
          } finally {
            for (const required of job.required) permit(required);
          }
          if (child.op === 'read' && text === null) throw new Fault('Missing');
          if (typeof text !== 'string') throw new Fault('Protocol');
          const size = Buffer.byteLength(text);
          if (size > child.max) throw new Fault('Limit');
          return { text, size };
        } catch (e) {
          if (!terminal) at = child.at;
          rejectCall(e);
          throw e;
        }
      }));
      guard();
      for (const required of job.required) permit(required);
      for (const [index, child] of step.children.entries()) {
        const value = results[index].value;
        charge(value.size - child.max);
        values.set(child.id, value);
      }
    }
    async function execute() {
      busy = true;
      try {
        // Setup shares the same cleanup path as dispatch, even if the clock throws.
        if (signal) subscription = addAbortListener(signal, cancel);
        const delay = Math.max(0, deadline - clock());
        if (terminal) return;
        timer = setTimeout(() => fail('Deadline'), delay);
        for (const op of job.required) permit(op);
        for (const step of job.steps) {
          const { op, id, args, max } = step;
          at = step.at;
          guard();
          if (op === 'parallel') {
            await join(step);
            continue;
          }
          if (op === 'drop') {
            charge(-values.get(id).size);
            values.delete(id);
            continue;
          }
          // Reserve all remaining space for the double's private answer.
          const reserve = op === 'compare' ? live - stats.charged : max;
          charge(reserve);
          for (const required of job.required) permit(required);
          stats.calls++;
          const options = { signal: controller.signal, maxBytes: reserve };
          let output;
          try {
            switch (op) {
              case 'snapshot':
                output = await page.snapshot(options);
                break;
              case 'read':
                output = await note.read(options);
                break;
              case 'compare':
                output = await compareDouble(values.get(args[0]).text,
                  values.get(args[1]).text, { ...options, maxTokens: max });
                break;
              case 'cue':
                output = await completion('Completion', options);
                break;
            }
          } finally {
            // Revocation and expiry take precedence over any adapter outcome.
            for (const required of job.required) permit(required);
          }
          if (op === 'read' && output === null) throw new Fault('Missing');
          if (op === 'cue' && output !== true) throw new Fault('Protocol');
          if (op === 'compare') {
            if (!Number.isSafeInteger(output?.tokens) || output.tokens < 0)
              throw new Fault('Protocol');
            if (output.tokens > max) throw new Fault('Limit');
          }
          if (id) {
            const text = op === 'compare' ? output.text : output;
            if (typeof text !== 'string') throw new Fault('Protocol');
            const size = Buffer.byteLength(text);
            if (size > reserve) throw new Fault('Limit');
            charge(size - reserve);
            values.set(id, { text, size });
          }
        }
        guard();
        settle({ value: values.get(job.result).text });
      } catch (e) {
        rejectCall(e);
      } finally {
        values.clear();
        stats.charged = 0;
        busy = false;
        release();
      }
    }
    void execute();
    return result;
  }
  return { run };
}

module.exports = { createRunner };
