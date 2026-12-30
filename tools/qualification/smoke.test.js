'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');

function smoke(status, ...args) {
  const p = spawnSync(process.execPath, [path.join(__dirname, 'smoke.js'), ...args],
    { timeout: 30000, encoding: 'utf8', maxBuffer: 65536 });
  assert.equal(p.status, status, p.stdout);
  assert.equal(p.stderr, '');
  const r = JSON.parse(p.stdout);
  assert.match(r.host.nodeSha256, /^[a-f0-9]{64}$/);
  if (status) {
    assert.equal(r.status, 'failed');
    assert.deepEqual(r.checks, []);
  }
  return r;
}

test('plan covers four host families without launching any package', () => {
  const r = smoke(0, '--plan');
  assert.equal(r.status, 'plan-only');
  assert.deepEqual(r.checks, []);
  assert.deepEqual(r.targets.map(t => [t.platform, t.arch, t.mode, t.files]), [
    ['linux', 'x64', 'source', 29], ['linux', 'x64', 'image', 31],
    ['win32', 'x64', 'source', 32], ['win32', 'x64', 'image', 34],
    ['darwin', 'x64', 'macos', 42], ['darwin', 'arm64', 'macos', 42],
  ]);
});

test('no forced target, custom executable or source build', () => {
  assert.equal(smoke(1, 'source', '.', '--native').phase, 'arguments');
  assert.equal(smoke(1, 'image', '.', '--exec').phase, 'arguments');
  assert.equal(smoke(1, process.platform === 'darwin' ? 'image' : 'macos', '.').phase, 'target');
});

const mac = process.platform === 'darwin';
if (mac ? ['arm64', 'x64'].includes(process.arch)
  : ['win32', 'linux'].includes(process.platform) && process.arch === 'x64') {
  test('real relocated interpreter package, exact inventory before launch', t => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'package smoke '));
    t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
    const mode = mac ? 'macos' : 'source';
    const dir = path.join(tmp, 'installed cli');
    const setup = path.resolve(__dirname, mac ? '../macos/setup.js' : '../statistics/stage.js');
    execFileSync(process.execPath, [setup, dir], { timeout: 15000 });
    const moved = path.join(tmp, 'moved cli');
    fs.renameSync(dir, moved);
    const r = smoke(0, mode, moved);
    assert.equal(r.status, 'passed');
    assert.equal(r.nativeRequested, false);
    assert.deepEqual(r.checks.map(c => c.status), [0, 0, 0, 0, 0, 1]);
    const extra = path.join(moved, 'unexpected');
    fs.writeFileSync(extra, '');
    assert.equal(smoke(1, mode, moved).phase, 'inventory');
    fs.unlinkSync(extra);
    const cli = path.join(moved, mac ? 'runelle-cli' : 'cli.js');
    fs.appendFileSync(cli, '\n');
    assert.equal(smoke(1, mode, moved).phase, 'inventory');
    fs.unlinkSync(cli);
    assert.equal(smoke(1, mode, moved).phase, 'inventory');
  });
}
