'use strict';
const fs = require('node:fs');
const assert = require('node:assert/strict');

const nativeScript = process.argv[2] === 'script';
const program = nativeScript ? null : fs.readFileSync(__dirname + '/intersect.runelle', 'utf8');
let row, trace, permits;
function allowed() {
  return row[2] !== 'deny' && !(row[2] === 'revoke' && trace.includes('s'));
}
function expired() { return row[2] === 'expire' && trace.includes('c'); }
function guard() {
  if (expired()) throw Error('Deadline');
  if (!allowed()) throw Error('Denied');
}
function read() { trace += 'r'; return row[0]; }
function snapshot() { trace += 's'; return row[1]; }
function compare(page, note) {
  trace += 'c';
  if (row[2] === 'throw') throw Error('fixture');
  const wanted = new Set(note.split(','));
  const hits = page.split(',').filter(x => wanted.has(x));
  return {text: hits.join(','), tokens: hits.length};
}
function cue() { trace += 'q'; return row[2] !== 'bad-cue'; }

const runner = nativeScript ? null : require('../runelle/index.js').createRunner({
  now: () => expired() ? 2000 : 0,
  authorize: op => { permits.push(op); return op !== 'compare' || allowed(); },
  note: {read}, page: {snapshot}, compareDouble: compare, completion: cue,
});

async function run() {
  if (runner) {
    const out = await runner.run(program);
    await out.drained;
    assert.equal(out.stats.charged, 0);
    assert.equal(out.stats.calls, trace.length);
    const peak = trace.includes('c') ? 80 : trace.includes('s') ?
      Buffer.byteLength(row[0]) + 32 : trace ? 32 : 0;
    assert.equal(out.stats.peak, peak);
    if (!row[2] && !out.error) {
      for (const op of ['read', 'snapshot', 'compare', 'cue'])
        assert.equal(permits.filter(x => x === op).length, 9);
    }
    return out.error ? ['error', out.error.code] : ['ok', out.value];
  }
  guard();
  const note = read();
  guard();
  if (note === null) return ['error', 'Missing'];
  const n = Buffer.byteLength(note);
  if (n > 32) return ['error', 'Limit'];
  const page = snapshot();
  guard();
  const p = Buffer.byteLength(page);
  if (p > 32) return ['error', 'Limit'];
  let result;
  try { result = compare(page, note); }
  catch { return ['error', 'Engine']; }
  guard();
  if (result.tokens > 3 || n + p + Buffer.byteLength(result.text) > 80)
    return ['error', 'Limit'];
  const ok = cue();
  guard();
  return ok ? ['ok', result.text] : ['error', 'Protocol'];
}

(async () => {
  for (const input of JSON.parse(fs.readFileSync(0, 'utf8'))) {
    row = input;
    trace = '';
    permits = [];
    let result;
    try { result = await run(); }
    catch (error) {
      if (!nativeScript || !['Denied', 'Deadline'].includes(error.message)) throw error;
      result = ['error', error.message];
    }
    console.log(JSON.stringify([...result, trace]));
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
