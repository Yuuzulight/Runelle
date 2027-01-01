'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { bootstrapHostRc6 } = require('../tools/ci/package-stage6-release');

const skip = process.platform !== 'linux' || process.arch !== 'x64';
const env = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };
const fixture = path.join(__dirname, 'stage6-pair');
const runtime = path.resolve(__dirname, '../bootstrap/linux/x64/stage6/runtime-stage6-vheap.c');
const names = ['adjacent', 'reversed', 'strided', 'shorter', 'overwritten', 'separate', 'ordered'];

test('Stage 6 SSE2 pair loads preserve raw lanes, aliasing and bounds order', { skip, timeout: 180000 }, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'r6-pair-'));
  try {
    const opts = { cwd: tmp, env, encoding: 'utf8', timeout: 30000 };
    const rc6 = bootstrapHostRc6(tmp, env, env);
    const args = [path.join(fixture, 'loads.runelle'), '--lib', '-o', 'loads.o'];
    execFileSync(rc6, args, opts);
    const object = fs.readFileSync(path.join(tmp, 'loads.o'));
    execFileSync(rc6, args, opts);
    assert.deepEqual(fs.readFileSync(path.join(tmp, 'loads.o')), object);
    execFileSync('gcc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic',
      '-DR6_NO_MAIN', '-no-pie', '-Wl,-z,noexecstack', path.join(fixture, 'oracle.c'), runtime,
      'loads.o', '-o', 'probe'], opts);
    assert.equal(execFileSync('./probe', [], opts), '6144\n');

    const trap = (k, bytes, index, expected = 2) => {
      const args = [k, bytes, index].map(String);
      const r = spawnSync('./probe', args, opts);
      assert.ifError(r.error);
      assert.equal(r.status, expected, names[k] + ' ' + args.join(' ') + ' ' + (r.signal || r.stderr));
    };
    for (let k = 0; k < 6; ++k) {
      for (const [n, i] of [[0, 0], [7, 0], [8, 0], [15, 0], [32, 3], [32, 4],
        [32, 1n << 61n], [32, (1n << 64n) - 1n]]) trap(k, n, i);
    }
    trap(2, 16, 0); // Adjacent would fit, stride two does not.
    trap(3, 24, 0); // High lane has a tighter bound.
    trap(6, 0, 0);  // Low lane fails first.
    trap(6, 16, 0, 3); // Low lane succeeds, then division by zero.

    // Symbol-name selection on some objdump versions includes neighboring functions.
    const symbols = execFileSync('nm', ['-S', '--defined-only', 'loads.o'], opts);
    for (const name of names) {
      const matches = symbols.split('\n').filter(line => line.endsWith(' T ' + name));
      assert.equal(matches.length, 1, name);
      const [, address, size] = matches[0].match(/^([0-9a-f]+) +([0-9a-f]+) T /);
      const start = parseInt(address, 16);
      const end = start + parseInt(size, 16);
      assert.ok(Number.isSafeInteger(end) && end > start && end <= object.length, name);
      const asm = execFileSync('objdump', ['-d', '-j', '.text', '--start-address=' + start,
        '--stop-address=' + end, 'loads.o'], opts);
      assert.deepEqual([...asm.matchAll(/^[0-9a-f]+ <([^>]+)>:$/gm)].map(m => m[1]), [name]);
      const last = asm.trimEnd().split('\n').pop().match(/^\s*([0-9a-f]+):\s+c3\s+retq?$/);
      assert.ok(last && parseInt(last[1], 16) + 1 === end, name);
      // Ignore register moves and stack spills. Count actual memory reads.
      const pairs = asm.match(/\bmovupd\s+\(%r\w+,%r\w+,8\),%xmm/g) || [];
      assert.equal(pairs.length, name === 'adjacent' ? 1 : 0, asm);
      if (name === 'adjacent') {
        assert.match(asm, /\bjae\b[\s\S]*\bjae\b[\s\S]*\bmovupd\s+\(%r/, asm);
        assert.doesNotMatch(asm, /\bunpcklpd\b/, asm);
      } else {
        assert.match(asm, /\bunpcklpd\b/, asm);
      }
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
