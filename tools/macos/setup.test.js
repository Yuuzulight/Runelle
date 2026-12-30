'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { spawnSync } = require('node:child_process');

test('macOS offline source install and default package library', t => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'Runelle offline '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = path.join(dir, 'source');
  const prefix = path.join(dir, 'local install');
  const cli = path.join(prefix, 'runelle-cli');
  const setup = path.join(source, 'tools/macos/setup.js');
  const manifest = 'tools/macos/SHA256SUMS';
  const sums = fs.readFileSync(path.join(__dirname, 'SHA256SUMS'), 'utf8');
  for (const rel of [manifest, ...sums.trim().split('\n').map(line => line.slice(66))]) {
    const dest = path.join(source, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.resolve(__dirname, '../..', rel), dest);
  }
  function invoke(cmd, args, status = 0) {
    const p = spawnSync(cmd, args, { cwd: dir, encoding: 'utf8', timeout: 15000,
      env: { ...process.env, PATH: path.dirname(process.execPath) + ':' + process.env.PATH } });
    if (p.error) throw p.error;
    assert.equal(p.status, status, p.stdout + p.stderr);
    return (status ? p.stderr : p.stdout).trim();
  }
  const install = (dest, status) => invoke(process.execPath, [setup, dest], status);
  if (process.platform !== 'darwin') {
    assert.match(install(prefix, 1), /Requires macOS arm64 or x64/);
    assert.equal(fs.existsSync(prefix), false);
    return;
  }
  for (const rel of ['pkg/extra.js', 'runelle/extra.js', 'stdlib/extra.runelle']) {
    fs.writeFileSync(path.join(source, rel), 'unlisted');
  }
  install(prefix);
  assert.match(install(prefix, 1), /EEXIST/);
  for (const rel of ['pkg/extra.js', 'runelle/extra.js', 'stdlib/extra.runelle'])
    assert.equal(fs.existsSync(path.join(prefix, rel)), false);

  // Remove the staged source from resolution for the installed commands.
  const moved = path.join(dir, 'moved');
  fs.renameSync(source, moved);
  fs.mkdirSync(path.join(dir, 'demo'));
  fs.writeFileSync(path.join(dir, 'demo/runelle.pkg.json'), JSON.stringify({
    schemaVersion: 1, name: 'demo', version: '1.0.0', offline: true,
    entry: 'main.runelle', stdlib: ['math'],
  }));
  fs.writeFileSync(path.join(dir, 'demo/main.runelle'), 'program\nimport math.gcd\nreturn gcd(120,48)\n');
  assert.match(invoke(cli, ['pkg', 'lock', 'demo', '--write']), /^OK sha256:/);
  assert.equal(invoke(cli, ['pkg', 'check', 'demo']), 'OK');
  assert.equal(invoke(cli, ['pkg', 'run', 'demo']), '24');
  fs.appendFileSync(path.join(prefix, 'stdlib/math.runelle'), '\n');
  for (const command of ['check', 'run'])
    assert.match(invoke(cli, ['pkg', command, 'demo'], 1), /TamperedDigest/);
  fs.renameSync(moved, source);

  const fresh = path.join(dir, 'fresh');
  const stagedManifest = path.join(source, manifest);
  fs.writeFileSync(stagedManifest, sums.replace(/^.*  pkg\/runner\.js\n/m, ''));
  assert.match(install(fresh, 1), /Checksum mismatch: pkg\/runner.js/);
  fs.writeFileSync(stagedManifest, sums);
  // Force an exclusive-write failure after the prefix has been created.
  const preload = path.join(dir, 'fail-write.cjs');
  fs.writeFileSync(preload, `
    const fs = require('node:fs');
    const write = fs.writeFileSync;
    fs.writeFileSync = (file, ...args) => {
      if (file.endsWith('/runelle-cli')) throw new Error('simulated write failure');
      return write(file, ...args);
    };
  `);
  assert.match(invoke(process.execPath, ['-r', preload, setup, fresh], 1), /simulated write failure/);
  assert.equal(fs.existsSync(fresh), false);
  for (const rel of ['cli.js', 'tools/lsp/server.js', 'tools/token-positions.js', 'stdlib/math.runelle']) {
    const file = path.join(source, rel);
    const original = fs.readFileSync(file);
    fs.appendFileSync(file, '\n');
    assert.match(install(fresh, 1), /Checksum mismatch/);
    assert.equal(fs.existsSync(fresh), false);
    fs.writeFileSync(file, original);
  }
  const required = path.join(source, 'tools/lsp/definition.js');
  fs.renameSync(required, moved);
  assert.match(install(fresh, 1), /ENOENT/);
  assert.equal(fs.existsSync(fresh), false);
  fs.renameSync(moved, required);
  for (const rel of ['pkg/runner.js', 'stdlib']) {
    const file = path.join(source, rel);
    fs.renameSync(file, moved);
    fs.symlinkSync(moved, file);
    assert.match(install(fresh, 1), /Invalid source/);
    assert.equal(fs.existsSync(fresh), false);
    fs.unlinkSync(file);
    fs.renameSync(moved, file);
  }
  fs.symlinkSync(prefix, fresh);
  assert.match(install(fresh, 1), /EEXIST/);
  assert.match(install(path.join(fresh, 'child'), 1), /physical install parent/);
  assert.equal(fs.existsSync(path.join(prefix, 'child')), false);
  fs.unlinkSync(fresh);

  for (const rel of ['pkg', 'stdlib', 'bootstrap', 'tools/diagnostics', 'tools/lsp', 'tools/profiler'])
    fs.rmSync(path.join(source, rel), { recursive: true });
  install(fresh);
  assert.equal(invoke(path.join(fresh, 'runelle-cli'), ['run', 'source/span.runelle']), '13');
});
