'use strict';

const { performance } = require('node:perf_hooks');

const MAX_BYTES = 64;
const MAX_CALLS = 1;
const ELAPSED_MS = 2000;

function parseArgs(argv) {
  const opts = { mode: 'single', iters: 1, caseName: 'ok' };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--mode') opts.mode = argv[++i];
    else if (arg === '--iters') opts.iters = Number(argv[++i]);
    else if (arg === '--case') opts.caseName = argv[++i];
    else throw new Error('Unknown argument: ' + arg);
  }
  if (!Number.isInteger(opts.iters) || opts.iters < 1) {
    throw new Error('Invalid --iters');
  }
  return opts;
}

class HostWorkflow {
  constructor(caseName) {
    this.caseName = caseName;
    this.hostCalls = 0;
  }

  authorize(op) {
    return this.caseName !== 'denied' && op === 'read';
  }

  readNote() {
    this.hostCalls++;
    if (this.caseName === 'missing') return null;
    if (this.caseName === 'limit') return 'x'.repeat(65);
    return 'Hello, Runelle!';
  }

  async run() {
    const deadline = performance.now() + ELAPSED_MS;
    const stats = { calls: 0, peak: 0, charged: 0 };
    try {
      if (performance.now() >= deadline) return { error: 'Deadline', stats };
      if (!this.authorize('read')) return { error: 'Denied', stats };
      if (stats.calls + 1 > MAX_CALLS) return { error: 'Limit', stats };
      stats.charged += MAX_BYTES;
      stats.peak = Math.max(stats.peak, stats.charged);
      stats.calls++;
      const text = await Promise.resolve(this.readNote());
      if (performance.now() >= deadline) return { error: 'Deadline', stats };
      if (!this.authorize('read')) return { error: 'Denied', stats };
      if (text === null) return { error: 'Missing', stats };
      if (typeof text !== 'string') return { error: 'Protocol', stats };
      const size = Buffer.byteLength(text, 'utf8');
      if (size > MAX_BYTES) return { error: 'Limit', stats };
      stats.charged += size - MAX_BYTES;
      return { value: text, stats };
    } finally {
      stats.charged = 0;
    }
  }
}

async function main() {
  const { mode, iters, caseName } = parseArgs(process.argv.slice(2));
  if (mode === 'single') {
    const workflow = new HostWorkflow(caseName);
    const out = await workflow.run();
    if (out.error) {
      console.error(out.error);
      process.exitCode = 1;
      return;
    }
    console.log(out.value);
    return;
  }
  if (mode === 'loop') {
    const workflow = new HostWorkflow('ok');
    let last = '';
    for (let i = 0; i < iters; i++) {
      const out = await workflow.run();
      if (out.error) {
        console.error(out.error);
        process.exitCode = 1;
        return;
      }
      if (out.stats.charged !== 0 || out.stats.calls !== 1) {
        throw new Error('Unexpected stats in loop');
      }
      last = out.value;
    }
    if (workflow.hostCalls !== iters) {
      throw new Error('Host callback mismatch');
    }
    console.log(last);
    return;
  }
  throw new Error('Unknown mode: ' + mode);
}

main().catch(err => {
  console.error(err.message);
  process.exitCode = 1;
});
