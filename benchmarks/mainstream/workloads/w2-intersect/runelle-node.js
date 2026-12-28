'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createRunner } = require('../../../../runelle');

const source = fs.readFileSync(path.join(__dirname, 'intersect.runelle'), 'utf8');
const cases = JSON.parse(fs.readFileSync(path.join(__dirname, 'cases.json'), 'utf8'));

function parseArgs(argv) {
  const opts = { order: 'forward', iters: 1 };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--order') opts.order = argv[++i];
    else if (arg === '--iters') opts.iters = Number(argv[++i]);
    else throw new Error('Unknown argument: ' + arg);
  }
  if (!['forward', 'reversed', 'both'].includes(opts.order)) {
    throw new Error('Invalid --order');
  }
  if (!Number.isInteger(opts.iters) || opts.iters < 1) {
    throw new Error('Invalid --iters');
  }
  return opts;
}

function splitItems(text) {
  const out = new Set();
  for (const part of text.split(',')) {
    const trimmed = part.trim();
    if (trimmed.length > 0) out.add(trimmed);
  }
  return out;
}

function computeIntersection(left, right) {
  const a = splitItems(left);
  const b = splitItems(right);
  const shared = [];
  for (const item of a) {
    if (b.has(item)) shared.push(item);
  }
  shared.sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
  return shared.join(',');
}

async function runCase(entry) {
  let logicalNow = 0;
  let allowed = entry.mode !== 'deny_initial';
  let cued = false;
  let adapterCalls = 0;
  const host = createRunner({
    now: () => logicalNow,
    authorize: () => allowed,
    page: {
      snapshot() {
        adapterCalls++;
        if (entry.mode === 'revoke_midflight') allowed = false;
        if (entry.mode === 'expire_logical') logicalNow = 8001;
        return entry.snapshot;
      },
    },
    note: {
      read() {
        adapterCalls++;
        return entry.note;
      },
    },
    compareDouble(pageText, noteText) {
      adapterCalls++;
      const text = computeIntersection(pageText, noteText);
      const tokens = entry.mode === 'tokens_over' ? 129 : Math.max(1, text.length);
      return { text, tokens };
    },
    completion() {
      adapterCalls++;
      cued = true;
      return true;
    },
  });

  const out = await host.run(source);
  await out.drained;
  if (!out.stats || out.stats.charged !== 0) {
    throw new Error('Accounting leak on ' + entry.id);
  }
  const exp = entry.expected;
  if (out.stats.calls !== exp.calls || adapterCalls !== exp.calls || cued !== exp.cued) {
    throw new Error(
      `Accounting mismatch on ${entry.id}: calls=${out.stats.calls}/${adapterCalls} cued=${cued}`
    );
  }
  if (exp.status === 'ok') {
    if (out.error || out.value !== exp.value) {
      throw new Error(`Value mismatch on ${entry.id}: got ${out.error?.code ?? out.value}`);
    }
    return `${entry.id}:ok:${out.value}`;
  }
  if (!out.error || out.error.code !== exp.code) {
    throw new Error(`Fault mismatch on ${entry.id}: got ${out.error?.code ?? out.value}`);
  }
  return `${entry.id}:fault:${out.error.code}`;
}

async function runPass(ordered) {
  const lines = [];
  for (const entry of ordered) {
    lines.push(await runCase(entry));
  }
  return lines;
}

async function main() {
  const { order, iters } = parseArgs(process.argv.slice(2));
  const passes = order === 'both' ? ['forward', 'reversed'] : [order];
  let lastLines = [];
  for (let i = 0; i < iters; i++) {
    lastLines = [];
    for (const pass of passes) {
      const ordered = pass === 'reversed' ? [...cases].reverse() : cases;
      const lines = await runPass(ordered);
      for (const line of lines) lastLines.push(`${pass}:${line}`);
    }
  }
  process.stdout.write(lastLines.join('\n') + '\n');
}

main().catch(err => {
  console.error(err.message);
  process.exitCode = 1;
});
