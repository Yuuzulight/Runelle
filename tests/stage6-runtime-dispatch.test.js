'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { bootstrapHostRc6 } = require('../tools/ci/package-stage6-release');

const skip = process.platform !== 'linux' || process.arch !== 'x64';
const env = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };
const fixture = path.join(__dirname, 'stage6-runtime', 'byte-dispatch');
const runtime = path.resolve(__dirname, '../bootstrap/linux/x64/stage6/runtime-stage6-vheap.c');

test('Stage 6 checked OS strings use only host-supported byte scans', { skip, timeout: 180000 }, t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'r6-simd-'));
  try {
    const run = (bin, args) => execFileSync(bin, args, { cwd: tmp, env, encoding: 'utf8', timeout: 30000 });
    const gcc = ['-std=c11', '-Wall', '-Wextra', '-Werror', '-Wpedantic', '-O2', '-march=x86-64'];
    const rc6 = bootstrapHostRc6(tmp, env, env);
    run(rc6, [fixture + '.runelle', '-o', 'app.o']);
    const name = 'a'.repeat(129);
    fs.writeFileSync(path.join(tmp, name), '');
    fs.writeFileSync(path.join(tmp, name.slice(0, 64)), '');
    for (const scalar of [true, false]) {
      const flags = scalar ? [...gcc, '-DR6_DISABLE_AVX'] : gcc;
      run('gcc', [...flags, fixture + '.c', '-o', 'probe']);
      const report = run('./probe', []).trim();
      t.diagnostic(report);
      assert.match(report, scalar ? /^width=1$/ : /^width=(1|32|64)$/);

      run('gcc', [...flags, '-c', runtime, '-o', 'runtime.o']);
      const asm = run('objdump', ['-d', 'runtime.o']);
      if (scalar) assert.doesNotMatch(asm, /xgetbv|%[yz]mm/);
      else {
        assert.match(asm, /xgetbv/);
        assert.match(asm, /%ymm/);
        assert.match(asm, /%zmm/);
      }
      run('gcc', ['app.o', 'runtime.o', '-Wl,-z,noexecstack', '-o', 'app']);
      assert.equal(run('./app', [name]), '1\n0\n0\n');
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
