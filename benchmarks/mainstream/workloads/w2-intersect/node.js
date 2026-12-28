'use strict';

const fs = require('node:fs');
const path = require('node:path');

const cases = JSON.parse(fs.readFileSync(path.join(__dirname, 'cases.json'), 'utf8'));

const LIVE_LIMIT = 1024;
const SNAPSHOT_MAX = 256;
const NOTE_MAX = 256;
const CALL_LIMIT = 4;
const TOKEN_LIMIT = 128;
const ELAPSED_MS = 8000;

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
  const stats = { calls: 0, peak: 0, charged: 0 };
  const deadline = logicalNow + ELAPSED_MS;

  const checkGuards = () => {
    if (logicalNow >= deadline) return 'Deadline';
    if (!allowed) return 'Denied';
    return null;
  };

  const charge = delta => {
    if (stats.charged + delta > LIVE_LIMIT) return 'Limit';
    stats.charged += delta;
    if (stats.charged > stats.peak) stats.peak = stats.charged;
    return null;
  };

  let out;
  try {
    let fault = checkGuards();
    if (fault) {
      out = { error: fault };
    } else {
      // Step 1: snapshot
      fault = charge(SNAPSHOT_MAX);
      if (fault) {
        out = { error: fault };
      } else {
        stats.calls++;
        if (entry.mode === 'revoke_midflight') allowed = false;
        if (entry.mode === 'expire_logical') logicalNow = 8001;
        const snapshot = await Promise.resolve(entry.snapshot);
        fault = checkGuards();
        if (!fault) {
          if (typeof snapshot !== 'string') fault = 'Protocol';
          else {
            const snapSize = Buffer.byteLength(snapshot, 'utf8');
            if (snapSize > SNAPSHOT_MAX) fault = 'Limit';
            else {
              charge(snapSize - SNAPSHOT_MAX);
              // Step 2: note.read
              fault = checkGuards() || charge(NOTE_MAX);
              if (!fault) {
                stats.calls++;
                const prior = await Promise.resolve(entry.note);
                fault = checkGuards();
                if (!fault) {
                  if (prior === null) fault = 'Missing';
                  else if (typeof prior !== 'string') fault = 'Protocol';
                  else {
                    const noteSize = Buffer.byteLength(prior, 'utf8');
                    if (noteSize > NOTE_MAX) fault = 'Limit';
                    else {
                      charge(noteSize - NOTE_MAX);
                      // Step 3: compare
                      const reserve = LIVE_LIMIT - stats.charged;
                      fault = checkGuards() || charge(reserve);
                      if (!fault) {
                        stats.calls++;
                        const answerText = computeIntersection(snapshot, prior);
                        const tokens = entry.mode === 'tokens_over' ? 129 : Math.max(1, answerText.length);
                        const cmp = await Promise.resolve({ text: answerText, tokens });
                        fault = checkGuards();
                        if (!fault) {
                          if (!Number.isSafeInteger(cmp.tokens) || cmp.tokens < 0) fault = 'Protocol';
                          else if (cmp.tokens > TOKEN_LIMIT) fault = 'Limit';
                          else {
                            const ansSize = Buffer.byteLength(cmp.text, 'utf8');
                            if (ansSize > reserve) fault = 'Limit';
                            else {
                              charge(ansSize - reserve);
                              // drop snapshot & prior
                              charge(-snapSize);
                              charge(-noteSize);
                              // Step 4: cue
                              fault = checkGuards();
                              if (!fault) {
                                if (stats.calls + 1 > CALL_LIMIT) fault = 'Limit';
                                else {
                                  stats.calls++;
                                  cued = await Promise.resolve(true);
                                  fault = checkGuards();
                                  if (!fault) out = { value: cmp.text };
                                }
                              }
                            }
                          }
                        }
                      }
                    }
                  }
                }
              }
            }
          }
        }
        if (fault) out = { error: fault };
      }
    }
  } finally {
    stats.charged = 0;
  }

  const exp = entry.expected;
  if (stats.calls !== exp.calls || cued !== exp.cued || stats.charged !== 0) {
    throw new Error(`Accounting mismatch on ${entry.id}: calls=${stats.calls} cued=${cued}`);
  }
  if (exp.status === 'ok') {
    if (out.error || out.value !== exp.value) {
      throw new Error(`Value mismatch on ${entry.id}: got ${out.error ?? out.value}`);
    }
    return `${entry.id}:ok:${out.value}`;
  }
  if (out.error !== exp.code) {
    throw new Error(`Fault mismatch on ${entry.id}: got ${out.error ?? out.value}`);
  }
  return `${entry.id}:fault:${out.error}`;
}

async function main() {
  const { order, iters } = parseArgs(process.argv.slice(2));
  const passes = order === 'both' ? ['forward', 'reversed'] : [order];
  let lastLines = [];
  for (let i = 0; i < iters; i++) {
    lastLines = [];
    for (const pass of passes) {
      const ordered = pass === 'reversed' ? [...cases].reverse() : cases;
      for (const entry of ordered) {
        lastLines.push(`${pass}:${await runCase(entry)}`);
      }
    }
  }
  process.stdout.write(lastLines.join('\n') + '\n');
}

main().catch(err => {
  console.error(err.message);
  process.exitCode = 1;
});
