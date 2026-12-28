'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createRunner } = require('../runelle');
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
  let now = 0, allowed = mode !== 'deny';
  const host = createRunner({
    limits: { live: mode === 'small' ? 15 : 64, tokens: mode === 'budget' ? 127 : 128,
      calls: mode === 'calls' ? 3 : 4 },
    now: () => now,
    authorize: op => allowed && !(mode === 'unknown' && op === 'snapshot'),
    page: {
      snapshot({ signal }) {
        calls.push('snapshot');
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
    note: { read() { calls.push('read'); return mode === 'sibling' ? null : 'note'; } },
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
}

async function verify(paired, reversed = false, reuse = false) {
  const original = fs.readFileSync(path.join(__dirname, paired ? 'parallel.runelle' : 'compare.runelle'), 'utf8');
  // The 6-byte answer survives two compactions. Only dropping the moved
  // prior slot makes the entire remaining 58-byte reservation available.
  const source = reuse ? original.replace('await view.cue(Completion)?',
    'let extra = await page.snapshot(max = 58B)? drop extra')
    : reversed ? reverseReads(original) : original;
  const generated = emitRust(source);
  assert.equal(generated, emitRust(source.replaceAll('snapshot =', 'snapshot = ')));
  assert.throws(() => emitRust(source.replace('let answer', 'drop snapshot let answer')), /OWN02/);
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
      ...(paired ? ['--cfg', 'paired'] : []), ...(reversed ? ['--cfg', 'reversed'] : []));
    const native = execFileSync(exe, [], { cwd: dir, encoding: 'utf8', timeout: 5000, windowsHide: true });
    if (reuse) assert.equal(native.trim().split('\n').at(-1), 'ok:snapshot,read,compare,snapshot:answer');
    const seen = [];
    for (const line of native.trim().split(/\r?\n/)) {
      const mode = line.split(':')[0];
      if (modes.includes(mode)) {
        seen.push(mode);
        assert.equal(await verifyRead(source, reversed, mode), line);
      } else await compareInterpreter(source, line, paired);
    }
    assert.deepEqual(seen, paired ? modes : []);
    process.stdout.write(native);
    if (process.argv.includes('--wasm')) require('./verify-wasm').verifyWasm(source, paired, native, reversed);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

verify(false).then(() => verify(true)).then(() => verify(true, true))
  .then(() => verify(false, false, true))
  .catch(error => { console.error(error); process.exitCode = 1; });
