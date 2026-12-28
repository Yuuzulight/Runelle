'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { createRunner } = require('../runelle');
const { Fault } = require('../runelle/check');
const { emitRust } = require('./aot');
const { modes, reverseReads, verifyRead } = require('./read-cases');

function remapArgs(...pairs) {
  const seen = new Set();
  const args = [];
  for (const [from, to] of pairs) {
    for (const candidate of [from, fs.realpathSync(from)]) {
      if (seen.has(candidate)) continue;
      seen.add(candidate);
      args.push('--remap-path-prefix', candidate + '=' + to);
    }
  }
  return args;
}

function rust(cwd, ...args) {
  execFileSync('rustc', ['--edition=2021', '-Ccodegen-units=1', '-Dwarnings',
    ...remapArgs([cwd, '/runelle'], [__dirname, '/runelle/compiler']), ...args],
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

async function terminalInterpreter(source, line) {
  const [mode, order] = line.split(':');
  const calls = [];
  let grants = 0, attestations = 0, retry = false, cancelledReads = 0;
  function immediate(signal, op, text) {
    // The runner aborts the scope on fault. Count only cancellation of live reads.
    if (signal.aborted) cancelledReads++;
    calls.push(op);
    return text;
  }
  const host = createRunner({
    now: () => 0,
    authorize(op) {
      if (op === 'snapshot') grants++;
      return retry || mode !== 'joined' || grants !== 6;
    },
    page: {
      get backend() {
        attestations++;
        return !retry && (mode === 'attest-denied' || (mode === 'attest-revoked' && attestations === 6))
          ? 'Other' : 'Folio';
      },
      snapshot({ signal }) { return immediate(signal, 'snapshot', 'page'); },
    },
    note: { read({ signal }) { return immediate(signal, 'read', 'note'); } },
  });
  const result = await host.run(source);
  await result.drained;
  assert.equal(result.error.code, 'Denied');
  assert.equal(result.value, undefined);
  assert.equal(grants, order ? 6 : 1);
  if (mode !== 'joined') assert.equal(attestations, grants);
  assert.equal(calls.join(','), order);
  assert.deepEqual(result.stats, { calls: order ? 2 : 0, peak: order ? 32 : 0, charged: 0 });
  retry = true;
  calls.length = 0;
  const next = await host.run(source);
  await next.drained;
  assert.equal(next.value, 'page');
  assert.equal(next.stats.charged, 0);
  assert.equal(calls.length, 2);
  assert.equal(cancelledReads, 0);
}

async function verify(paired, reversed = false, reuse = false, readsOnly = false, terminal = false, legacy = false) {
  const file = terminal ? 'terminal.runelle' : readsOnly ? 'reads.runelle' : paired ? 'parallel.runelle' : 'compare.runelle';
  const fixture = fs.readFileSync(path.join(__dirname, file), 'utf8');
  const original = legacy ? fixture.replace('Host.Read<Snapshot>', 'Arcana.Read<Folio,Fixture>') : fixture;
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
  if (!readsOnly && !terminal) assert.throws(() => emitRust(source.replace('let answer', 'drop snapshot let answer')), /OWN02/);
  assert.throws(() => emitRust(source + ' fn main() {}'), /Syntax/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-'));
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-repeat-'));
  try {
    fs.writeFileSync(path.join(dir, 'job.rs'), generated);
    rust(dir, '--crate-type=rlib', 'job.rs');
    const library = fs.readFileSync(path.join(dir, 'libjob.rlib'));
    fs.writeFileSync(path.join(dir2, 'job.rs'), generated);
    rust(dir2, '--crate-type=rlib', 'job.rs');
    const repeated = fs.readFileSync(path.join(dir2, 'libjob.rlib'));
    assert.deepEqual(repeated, library);
    assert.equal(library.includes(dir), false);
    assert.equal(library.includes(fs.realpathSync(dir)), false);
    const rlibSha = createHash('sha256').update(library).digest('hex');
    const exe = path.join(dir, process.platform === 'win32' ? 'mock.exe' : 'mock');
    rust(dir, path.join(__dirname, 'mock.rs'), '--extern', 'job=libjob.rlib', '-o', exe,
      ...(readsOnly ? ['--cfg', 'reads_only'] : []),
      ...(terminal ? ['--cfg', 'terminal'] : []), ...(legacy ? ['--cfg', 'legacy'] : []),
      ...(paired ? ['--cfg', 'paired'] : []), ...(reversed ? ['--cfg', 'reversed'] : []));
    const native = execFileSync(exe, [], { cwd: dir, encoding: 'utf8', timeout: 5000, windowsHide: true });
    if (reuse) assert.equal(native.trim().split('\n').at(-1), 'ok:snapshot,read,compare,snapshot:answer');
    if (readsOnly) assert.deepEqual(native.trim().split(/\r?\n/), [
      'busy:snapshot:Unavailable', 'refused:snapshot:Denied', 'edge::Limit',
      'joined:snapshot,read:Denied', 'joined-snapshot:snapshot,read:Denied',
      'joined-read:snapshot,read:Denied', 'ok:snapshot,read:note',
    ]);
    const seen = [];
    if (terminal) {
      const order = reversed ? 'read,snapshot' : 'snapshot,read';
      assert.deepEqual(native.trim().split(/\r?\n/), ['joined:' + order + ':Denied',
        ...(legacy ? ['attest-denied::Denied', 'attest-revoked:' + order + ':Denied'] : [])]);
    }
    for (const line of native.trim().split(/\r?\n/)) {
      const mode = line.split(':')[0];
      if (terminal) await terminalInterpreter(source, line);
      else if (modes.includes(mode)) {
        seen.push(mode);
        assert.equal(await verifyRead(source, reversed, mode), line);
      } else await compareInterpreter(source, line, paired);
    }
    assert.deepEqual(seen, paired && !readsOnly && !terminal ? modes : []);
    process.stdout.write(native);
    console.log('AOT rlib SHA-256', rlibSha);
    if (process.argv.includes('--wasm')) require('./verify-wasm').verifyWasm(source, paired, native, reversed, terminal, legacy);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(dir2, { recursive: true, force: true });
  }
}

verify(false).then(() => verify(true)).then(() => verify(true, true))
  .then(() => verify(false, false, true))
  .then(() => verify(true, false, false, true))
  .then(async () => {
    for (const legacy of [false, true]) for (const reversed of [false, true])
      await verify(true, reversed, false, false, true, legacy);
  })
  .catch(error => { console.error(error); process.exitCode = 1; });
