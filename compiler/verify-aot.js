'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createRunner } = require('../runelle');
const { Fault } = require('../runelle/check');
const { emitRust } = require('./aot');
const { modes, reverseReads, verifyRead } = require('./read-cases');

function rust(cwd, ...args) {
  execFileSync('rustc', ['--edition=2021', '-Ccodegen-units=1', '-Dwarnings', ...args],
    { cwd, timeout: 30000, windowsHide: true });
}

async function compareInterpreter(source, line, paired) {
  const [mode, order, expected] = line.split(':');
  const calls = [];
  const abort = new AbortController();
  let now = 0, allowed = mode !== 'deny', grants = 0;
  const host = createRunner({
    limits: { live: mode === 'small' ? 15 : mode === 'edge' ? 31 : 64, tokens: mode === 'budget' ? 127 : 128,
      calls: mode === 'calls' ? 3 : 4 },
    now: () => now,
    authorize: op => allowed && !(mode === 'unknown' && op === 'snapshot') &&
      !(mode.startsWith('joined') && op === 'snapshot' && ++grants === 6),
    page: {
      snapshot({ signal }) {
        calls.push('snapshot');
        if (mode === 'joined-snapshot') return Promise.resolve('page');
        if (mode === 'busy') throw new Fault('Unavailable');
        if (mode === 'refused') throw new Fault('Denied');
        if (paired && mode === 'ok') return Promise.resolve('page');
        if (mode === 'sibling') return new Promise(resolve => {
          signal.addEventListener('abort', () => resolve('late'), { once: true });
        });
        if (mode.startsWith('late')) {
          abort.abort();
          return mode === 'late-error' ? Promise.reject(Error('late')) : Promise.resolve('page');
        }
        if (mode === 'expired') now = 8001;
        if (mode === 'revoke') allowed = false;
        if (['expired', 'revoke', 'engine'].includes(mode)) throw Error('mock');
        if (mode === 'invalid') return false;
        if (mode === 'overflow') return 'x'.repeat(17);
        return 'page';
      },
    },
    note: { read() {
      calls.push('read');
      if (mode === 'joined-read') return Promise.resolve('note');
      return mode === 'sibling' ? null : 'note';
    } },
    compareDouble(page, note) {
      assert.deepEqual([page, note], ['page', 'note']);
      calls.push('compare');
      return { text: 'answer', tokens: mode === 'tokens' ? 129 : 1 };
    },
    completion() { calls.push('cue'); return true; },
  });
  const result = await host.run(source, { signal: abort.signal });
  assert.equal(result.error?.code ?? result.value, expected, mode);
  assert.equal(calls.join(','), order, mode);
  await result.drained;
  if (result.stats) assert.equal(result.stats.charged, 0);
  if (mode.startsWith('joined')) {
    assert.equal(result.value, undefined);
    assert.equal(result.stats.calls, 2);
    const retry = await host.run(source);
    await retry.drained;
    assert.equal(retry.value, 'note');
    assert.equal(retry.stats.charged, 0);
  }
}

async function verify(paired, reversed = false, reuse = false, readsOnly = false) {
  const original = fs.readFileSync(path.join(__dirname, readsOnly ? 'reads.runelle' : paired ? 'parallel.runelle' : 'compare.runelle'), 'utf8');
  // The 6-byte answer survives two compactions. Only dropping the moved
  // prior slot makes the entire remaining 58-byte reservation available.
  const source = reuse ? original.replace('await view.cue(Completion)?',
    'let extra = await page.snapshot(max = 58B)? drop extra')
    : reversed ? reverseReads(original) : original;
  const generated = emitRust(source);
  assert.equal(generated, emitRust(source.replaceAll('fn ', 'art ').replaceAll('let ', 'bind ')));
  assert.equal(generated, emitRust(source.replaceAll('snapshot =', 'snapshot = ')));
  assert.equal(generated, emitRust(source.replace(/\r?\n/g, '\r\n')));
  assert.equal(generated, emitRust(source.replaceAll('\r\n', '\n')));
  if (!readsOnly) assert.throws(() => emitRust(source.replace('let answer', 'drop snapshot let answer')), /OWN02/);
  assert.throws(() => emitRust(source + ' fn main() {}'), /Syntax/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-'));
  try {
    fs.writeFileSync(path.join(dir, 'job.rs'), generated);
    rust(dir, '--crate-type=rlib', 'job.rs');
    const library = fs.readFileSync(path.join(dir, 'libjob.rlib'));
    rust(dir, '--crate-type=rlib', 'job.rs');
    assert.deepEqual(fs.readFileSync(path.join(dir, 'libjob.rlib')), library);
    const exe = path.join(dir, process.platform === 'win32' ? 'mock.exe' : 'mock');
    rust(dir, path.join(__dirname, 'mock.rs'), '--extern', 'job=libjob.rlib', '-o', exe,
      ...(readsOnly ? ['--cfg', 'reads_only'] : []),
      ...(paired ? ['--cfg', 'paired'] : []), ...(reversed ? ['--cfg', 'reversed'] : []));
    const native = execFileSync(exe, [], { cwd: dir, encoding: 'utf8', timeout: 5000, windowsHide: true });
    if (reuse) assert.equal(native.trim().split('\n').at(-1), 'ok:snapshot,read,compare,snapshot:answer');
    if (readsOnly) assert.deepEqual(native.trim().split(/\r?\n/), [
      'busy:snapshot:Unavailable', 'refused:snapshot:Denied', 'edge::Limit',
      'joined:snapshot,read:Denied', 'joined-snapshot:snapshot,read:Denied',
      'joined-read:snapshot,read:Denied', 'ok:snapshot,read:note',
    ]);
    const seen = [];
    for (const line of native.trim().split(/\r?\n/)) {
      const mode = line.split(':')[0];
      if (modes.includes(mode)) {
        seen.push(mode);
        assert.equal(await verifyRead(source, reversed, mode), line);
      } else await compareInterpreter(source, line, paired);
    }
    assert.deepEqual(seen, paired && !readsOnly ? modes : []);
    process.stdout.write(native);
    if (process.argv.includes('--wasm')) require('./verify-wasm').verifyWasm(source, paired, native, reversed);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

verify(false).then(() => verify(true)).then(() => verify(true, true))
  .then(() => verify(false, false, true))
  .then(() => verify(true, false, false, true))
  .catch(error => { console.error(error); process.exitCode = 1; });
