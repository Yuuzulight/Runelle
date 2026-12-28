'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { compileWasm } = require('./wasm');
const { modes } = require('./read-cases');

const operations = ['', 'snapshot', 'read', 'compare', 'cue'];
const faults = ['', 'Denied', 'Limit', 'Deadline', 'Cancelled', 'Missing', 'Protocol', 'Engine', 'Unavailable'];

// Synchronous, synthetic imports. Only the generated module chooses operations,
// owns the storage, checks grants and joins pending children.
function verifyWasm(source, paired, native, reversed, terminal = false, legacy = false) {
  const order = reversed ? ['read', 'snapshot'] : ['snapshot', 'read'];
  const bytes = compileWasm(source);
  assert.deepEqual(compileWasm(source), bytes);
  const module = new WebAssembly.Module(bytes);
  assert.deepEqual(WebAssembly.Module.imports(module).map(i => [i.module, i.name, i.kind].join('.')).sort(),
    ['aborted', ...(legacy ? ['attest'] : []), 'clock_ms', 'deliver', 'dispatch', 'grant', 'stop']
      .map(n => 'runelle.' + n + '.function'));
  let mode, calls, cancels, polls, delivered, ranges, drained, grants, attestations;
  function view(ptr, len) { return Buffer.from(memory.buffer, ptr, len); }
  const { exports: { execute, memory } } = new WebAssembly.Instance(module, { runelle: {
    clock_ms: () => mode === 'expired' && polls ? 8001n : 0n,
    aborted: () => Number(mode.startsWith('late') && polls > 0),
    grant: kind => Number(!!operations[kind] && mode !== 'deny' && !(mode === 'unknown' && kind === 1) &&
      !(mode === 'revoke' && polls) &&
      !(mode.startsWith('joined') && kind === 1 && ++grants >= (mode === 'joined' ? 6 : 7))),
    attest() {
      attestations++;
      return Number(mode !== 'unknown' && mode !== 'attest-denied' &&
        !(mode === 'attest-revoked' && attestations === 6));
    },
    stop() { cancels++; },
    deliver(ptr, len) { delivered.push(view(ptr, len).toString()); },
    dispatch(kind, first, p, pl, n, nl, max, dst, cap, deadline) {
      polls++;
      assert.equal(deadline, 8000n);
      const op = operations[kind];
      assert.ok(op);
      if (first) calls.push(op);
      const out = view(dst, cap);
      ranges.push(out);
      if (first && mode === 'joined-' + op) return -1n;
      if (mode === 'busy') return -5n;
      if (mode === 'refused') return -6n;
      if (modes.includes(mode)) {
        if (!mode.startsWith(op)) {
          if (!cancels) { out[0] = 42; return -1n; }
          assert.equal(first, 0);
          assert.equal(out[0], 42);
          drained++;
          return -3n;
        }
        if (first && mode.endsWith('-later')) return -1n;
        out[0] = 255;
        return mode.includes('invalid') ? 1n : BigInt(cap + 1);
      }
      if (paired && ['ok', 'sibling'].includes(mode)) {
        if (op === 'snapshot') {
          if (first) return -1n;
          assert.deepEqual(calls, order);
          assert.equal(cancels, Number(mode === 'sibling'));
        }
        if (op === 'read' && mode === 'sibling') return -2n;
      }
      if (mode.startsWith('late')) {
        if (first) { out[0] = 42; return -1n; }
        assert.equal(cancels, 1);
        assert.equal(out[0], 42);
        if (polls === 2) return -1n;
      }
      if (['late-error', 'expired', 'revoke', 'engine'].includes(mode)) return -3n;
      if (mode === 'invalid') { out[0] = 255; return 1n; }
      if (mode === 'overflow') return BigInt(cap + 1);
      if (op === 'compare') {
        assert.deepEqual([view(p, pl).toString(), view(n, nl).toString(), max], ['page', 'note', 128]);
      }
      const text = ['', 'page', 'note', 'answer', ''][kind];
      const tokens = op === 'compare' ? (mode === 'tokens' ? 129n : 1n) : 0n;
      return (tokens << 32n) | BigInt(out.write(text));
    },
  } });
  assert.equal(memory.buffer.byteLength, 5242880);
  assert.throws(() => memory.grow(1), RangeError);
  for (const line of native.trim().split(/\r?\n/)) {
    mode = line.split(':')[0];
    calls = [];
    delivered = [];
    ranges = [];
    cancels = polls = drained = grants = attestations = 0;
    const code = execute(mode === 'small' ? 15 : mode === 'edge' ? 31 : 64, mode === 'calls' ? 3 : 4,
      mode === 'budget' ? 127 : 128, 8000);
    assert.equal(delivered.length, code ? 0 : 1);
    if (modes.includes(mode)) {
      const both = mode.endsWith('-later') || mode.startsWith(order[1]);
      assert.deepEqual([cancels, drained], [Number(both), Number(both)]);
    }
    assert.equal([mode, calls.join(','), code ? faults[code] : delivered[0]].join(':'), line);
    assert.ok(ranges.every(bytes => bytes.every(byte => byte === 0)), mode + ' cleanup');
    if (terminal) {
      const count = mode === 'attest-denied' ? 0 : 2;
      assert.deepEqual([code, polls, cancels, delivered.length], [1, count, 0, 0]);
      assert.equal(mode === 'joined' ? grants : attestations, count ? 6 : 1);
      assert.equal(ranges.reduce((sum, bytes) => sum + bytes.length, 0), count * 16);
      mode = 'retry';
      calls = [];
      ranges = [];
      assert.equal(execute(32, 2, 0, 8000), 0);
      assert.deepEqual(delivered, ['page']);
      assert.deepEqual(calls, order);
      assert.equal(cancels, 0);
      assert.ok(ranges.every(bytes => bytes.every(byte => byte === 0)));
    }
  }
  console.log('Wasm SHA-256', createHash('sha256').update(bytes).digest('hex'));
}

if (require.main === module) {
  const { spawnSync } = require('node:child_process');
  const path = require('node:path');
  const result = spawnSync(process.execPath, [path.join(__dirname, 'verify-aot.js'), '--wasm'], {
    stdio: 'inherit',
    windowsHide: true,
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}

module.exports = { verifyWasm };
