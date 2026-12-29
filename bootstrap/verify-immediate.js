'use strict';

// Windows x64 bootstrap qualification. This is distinct from compiler/native.js.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');

if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Requires Windows x64');
const root = __dirname;
const linker = process.env.RUNELLE_LINK;
const sdk = process.env.RUNELLE_KERNEL32;
assert.ok(linker && path.isAbsolute(linker) && fs.statSync(linker).isFile(), 'Set RUNELLE_LINK');
assert.ok(sdk && path.isAbsolute(sdk) && fs.statSync(sdk).isFile(), 'Set RUNELLE_KERNEL32');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-immediate-'));
const compiler = path.join(root, 'compiler.runelle');
const compilerSource = fs.readFileSync(compiler);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function run(command, args, input, expected = 0) {
  const result = spawnSync(command, args, {
    cwd: dir, input, windowsHide: true, timeout: 120000, maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  assert.equal(result.status, expected, String(result.stderr));
  assert.equal(result.stderr.length, 0, String(result.stderr));
  return result.stdout;
}

function build(bin, exe) {
  run('pwsh', ['-NoProfile', '-File', path.join(root, 'runtime', 'package.ps1'),
    '-Blob', bin, '-Out', exe, '-ToolDir', path.dirname(linker), '-Kernel32', sdk]);
}

function compile(exe, source, invalid = false) {
  const raw = run(exe, [], Buffer.from(source), invalid ? 2 : 0);
  assert.equal(raw.length === 0, invalid, 'unexpected compile output length');
  return raw;
}

try {
  const stages = [1, 2, 3].map(n => ({
    bin: path.join(dir, 'stage' + n + '.bin'),
    exe: path.join(dir, 'stage' + n + '.exe'),
  }));
  run(process.execPath, [path.join(root, 'seed.js'), compiler, stages[0].bin]);
  build(stages[0].bin, stages[0].exe);
  for (let i = 1; i < stages.length; i++) {
    fs.writeFileSync(stages[i].bin, compile(stages[i - 1].exe, compilerSource));
    build(stages[i].bin, stages[i].exe);
  }
  assert.deepEqual(fs.readFileSync(stages[1].bin), fs.readFileSync(stages[2].bin));
  assert.deepEqual(fs.readFileSync(stages[1].exe), fs.readFileSync(stages[2].exe));
  console.log('Immediate emitter stage2 == stage3 raw / PE:',
    hash(fs.readFileSync(stages[2].bin)), hash(fs.readFileSync(stages[2].exe)));
  run('pwsh', ['-NoProfile', '-File', path.join(root, 'check-r14.ps1'), '-Directory', dir]);
  run('pwsh', ['-NoProfile', '-File', path.join(root, 'check-r14-controls.ps1'), '-Directory', dir]);
  // Preserve the established two-tick loop and all service wrapper checks.
  const limited = require('./fixtures/loops.json')[11];
  assert.equal(limited.status, 6);
  for (const n of [2, 3]) {
    fs.writeFileSync(path.join(dir, 'loops12-stage' + n + '.bin'), compile(stages[n - 1].exe, limited.source));
  }
  run('pwsh', ['-NoProfile', '-File', path.join(root, 'check-r14.ps1'), '-Directory', dir, '-Limited']);
  let checks = 0;
  for (const [i, item] of require('./fixtures/immediate.json').entries()) {
    const outputs = stages.slice(1).map(stage => compile(stage.exe, item.source, Boolean(item.invalid)));
    assert.deepEqual(outputs[0], outputs[1], item.source);
    if (!item.invalid) {
      if (item.bytes) assert.ok(outputs[1].includes(Buffer.from(item.bytes, 'hex')), item.source);
      const bin = path.join(dir, 'case' + i + '.bin');
      const exe = path.join(dir, 'case' + i + '.exe');
      fs.writeFileSync(bin, outputs[1]);
      build(bin, exe);
      const actual = run(exe, [], Buffer.from(item.input || '', 'hex'), item.status);
      assert.equal(actual.toString('hex'), item.output, item.source);
    }
    checks++;
    console.log('Immediate fixture', checks, item.invalid ? 'rejected' : 'status ' + item.status, 'OK');
  }
  console.log('Immediate RHS qualification:', checks + '/' + checks, 'fixtures, strict decoder and inert controls passed');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
