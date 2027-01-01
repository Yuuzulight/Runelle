'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { bootstrapHostRc6 } = require('../tools/ci/package-stage6-release');

test('Stage 6 nested vector pressure preserves shared handles and checked accesses', {
  skip: process.platform !== 'linux' || process.arch !== 'x64', timeout: 180000
}, () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'r6-loop-pressure-'));
  const env = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };
  const run = (cmd, ...args) => execFileSync(cmd, args, { cwd, env, encoding: 'utf8', timeout: 15000 });
  try {
    const rc6 = bootstrapHostRc6(cwd, env, env);
    const source = path.resolve(__dirname, '../stdlib/stage6/linalg.runelle');
    const oracle = path.resolve(__dirname, '../tools/bench/r7bounds/alias.c');
    for (const flags of [['-O0'], []]) {
      run(rc6, source, '--lib', ...flags, '-o', 'matrix.o');
      run('cc', '-std=c11', '-O2', '-ffp-contract=off', '-Wall', '-Wextra', '-Werror',
        oracle, 'matrix.o', 'rt6.o', '-Wl,-z,noexecstack', '-o', 'probe');
      run('./probe');
    }
    const symbols = run('nm', '-S', '--defined-only', 'matrix.o');
    for (const [fn, guards] of [['linalg_matmul', 6], ['linalg_matvec', 4]]) {
      const match = symbols.match(new RegExp('^([0-9a-f]+) +([0-9a-f]+) T ' + fn + '$', 'm'));
      assert.ok(match, fn);
      const start = parseInt(match[1], 16);
      const end = start + parseInt(match[2], 16);
      const asm = run('objdump', '-d', '-Mintel', '--no-show-raw-insn', '-j', '.text',
        '--start-address=' + start, '--stop-address=' + end, 'matrix.o');
      // Find the pair loop via the backedge, independent of register numbering.
      const back = asm.slice(asm.indexOf('mulpd')).match(/\bjmp\s+([0-9a-f]+)\b/);
      assert.ok(back, asm);
      const loop = asm.slice(asm.indexOf(back[1] + ':'), asm.indexOf(back[0]));
      assert.match(loop, /\bmulpd\b/);
      assert.match(loop, /\badd\s+r\w+,0x2\b/, loop);
      assert.equal((loop.match(/\bjae\b/g) || []).length, guards, loop);
    }
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});
