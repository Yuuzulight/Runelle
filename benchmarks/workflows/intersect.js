'use strict';
const fs = require('node:fs');
const assert = require('node:assert/strict');
const program = fs.readFileSync(__dirname + '/intersect.runelle', 'utf8');
const nativeScript = process.argv[2] === 'script';
let row, trace;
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

const runner = nativeScript ? null : require(process.cwd() + '/runelle').createRunner({
  authorize: op => !(op === 'compare' && row[2] === 'deny'),
  note: {read}, page: {snapshot}, compareDouble: compare, completion: cue,
});

async function run() {
  if (runner) {
    const out = await runner.run(program);
    await out.drained;
    assert.equal(out.stats.charged, 0);
    assert.equal(out.stats.calls, trace.length);
    assert.ok(out.stats.peak <= 80);
    return out.error ? ['error', out.error.code] : ['ok', out.value];
  }
  if (row[2] === 'deny') return ['error', 'Denied'];
  const note = read();
  if (note === null) return ['error', 'Missing'];
  const n = Buffer.byteLength(note);
  if (n > 32) return ['error', 'Limit'];
  const page = snapshot();
  const p = Buffer.byteLength(page);
  if (p > 32) return ['error', 'Limit'];
  let result;
  try { result = compare(page, note); }
  catch { return ['error', 'Engine']; }
  if (result.tokens > 3 || n + p + Buffer.byteLength(result.text) > 80)
    return ['error', 'Limit'];
  return cue() ? ['ok', result.text] : ['error', 'Protocol'];
}

(async () => {
  for (const input of JSON.parse(fs.readFileSync(0, 'utf8'))) {
    row = input;
    trace = '';
    console.log(JSON.stringify([...await run(), trace]));
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
