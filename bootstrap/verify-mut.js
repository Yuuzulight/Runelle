'use strict';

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
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-mut-'));
const compiler = path.join(root, 'compiler.runelle');
const compilerSource = fs.readFileSync(compiler);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function execute(command, args, input) {
  const result = spawnSync(command, args, {
    cwd: dir, input, windowsHide: true, timeout: 120000, maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  assert.ok(Number.isInteger(result.status), String(result.signal));
  return result;
}
function run(command, args, input, expected = 0) {
  const result = execute(command, args, input);
  // Windows process exit codes are 32-bit values; compare the signed Int32.
  assert.equal(result.status | 0, expected, String(result.stderr));
  assert.equal(result.stderr.length, 0, String(result.stderr));
  return result.stdout;
}
function build(bin, exe) {
  run('pwsh', ['-NoProfile', '-File', path.join(root, 'runtime', 'package.ps1'),
    '-Blob', bin, '-Out', exe, '-ToolDir', path.dirname(linker), '-Kernel32', sdk]);
}
function compile(exe, source, invalid = false) {
  let raw;
  try { raw = run(exe, [], Buffer.from(source), invalid ? 2 : 0); }
  catch (error) { error.message += '\nCompiling fixture: ' + source.slice(0, 300); throw error; }
  assert.equal(raw.length === 0, invalid, 'unexpected compile output length: ' + source);
  return raw;
}
function verifyDecoder(limited = false) {
  run('pwsh', ['-NoProfile', '-File', path.join(root, 'check-r14.ps1'),
    '-Directory', dir, ...(limited ? ['-Limited'] : [])]);
}

try {
  const stages = [1, 2, 3].map(n => ({
    bin: path.join(dir, 'stage' + n + '.bin'), exe: path.join(dir, 'stage' + n + '.exe'),
  }));
  run(process.execPath, [path.join(root, 'seed.js'), compiler, stages[0].bin]);
  build(stages[0].bin, stages[0].exe);
  for (let i = 1; i < stages.length; i++) {
    fs.writeFileSync(stages[i].bin, compile(stages[i - 1].exe, compilerSource));
    build(stages[i].bin, stages[i].exe);
  }
  assert.deepEqual(fs.readFileSync(stages[1].bin), fs.readFileSync(stages[2].bin));
  assert.deepEqual(fs.readFileSync(stages[1].exe), fs.readFileSync(stages[2].exe));
  console.log('Mutable-local emitter stage2 == stage3 raw / PE:',
    hash(fs.readFileSync(stages[2].bin)), hash(fs.readFileSync(stages[2].exe)));
  verifyDecoder();
  run('pwsh', ['-NoProfile', '-File', path.join(root, 'check-r14-controls.ps1'), '-Directory', dir]);

  const cases = require('./fixtures/mut.json');
  // Verify existing scope/type/loop/classic regression manifests as well as the
  // opt-in feature. These are trusted fixtures, not arbitrary submitted source.
  const suites = [
    ['mut', cases],
    ['immediate', require('./fixtures/immediate.json')],
    ['local-rhs', require('./fixtures/local-rhs.json')],
    ['overflow-trap', require('./fixtures/overflow-trap.json')],
    ['compare-branch', require('./fixtures/compare-branch.json')],
    ['register-cache', require('./fixtures/register-cache.json')],
    ...['locals', 'loops', 'results', 'classic'].map(name => [name, require('./fixtures/' + name + '.json')]),
  ];
  let total = 0;
  for (const [suite, items] of suites) {
    for (const [i, item] of items.entries()) {
      const label = suite + ' ' + (i + 1);
      const outputs = stages.slice(1).map(stage => compile(stage.exe, item.source, Boolean(item.invalid)));
      assert.deepEqual(outputs[0], outputs[1], label);
      if (!item.invalid) {
        if (item.bytes) assert.ok(outputs[1].includes(Buffer.from(item.bytes, 'hex')), label);
        if (item.absent) assert.ok(!outputs[1].includes(Buffer.from(item.absent, 'hex')), label);
        const bin = path.join(dir, suite + '-case' + i + '.bin');
        const exe = path.join(dir, suite + '-case' + i + '.exe');
        fs.writeFileSync(bin, outputs[1]);
        build(bin, exe);
        const actual = run(exe, [], Buffer.from(item.input || '', 'hex'), item.status);
        assert.equal(actual.toString('hex'), item.output, label);
      }
      total++;
    }
    console.log('Mutable-local qualification', suite + ':', items.length + '/' + items.length, 'passed');
  }

  // Strict decoder: existing -Limited fixture convention checks exactly two
  // ticks, the limited header, and all four service wrappers. The new fixture
  // also contains a store to the first verified live negative frame slot.
  const limited = require('./fixtures/register-cache.json').find(item => item.cacheStore);
  for (const n of [2, 3]) {
    fs.writeFileSync(path.join(dir, 'loops12-stage' + n + '.bin'),
      compile(stages[n - 1].exe, limited.source));
  }
  verifyDecoder(true);
  const stage2 = path.join(dir, 'loops12-stage2.bin');
  const original = fs.readFileSync(stage2);
  const store = original.indexOf(Buffer.from('8945e0', 'hex'));
  assert.ok(store >= 0, 'expected fourth mutable slot spill store');
  // These are inert byte buffers, never packaged or executed. Reject a
  // nonnegative and an unaligned RBP store displacement.
  try {
    for (const bad of [0x00, 0xf9]) {
      const bytes = Buffer.from(original);
      bytes[store + 2] = bad;
      fs.writeFileSync(stage2, bytes);
      const result = execute('pwsh', ['-NoProfile', '-File', path.join(root, 'check-r14.ps1'),
        '-Directory', dir, '-Limited']);
      assert.notEqual(result.status, 0, 'decoder accepted invalid store displacement');
      assert.match(String(result.stderr), /unsupported, truncated or unguarded instruction/);
    }
  } finally { fs.writeFileSync(stage2, original); }
  verifyDecoder(true);

  // Exercise the same two-tick/four-service decoder boundary with a direct
  // arithmetic memory operand in the limited profile. Keep these mutations
  // inert; aligned negative frame slots are the only new decoded addresses.
  const localLimited = require('./fixtures/register-cache.json').find(item => item.cacheMemory);
  for (const n of [2, 3]) {
    fs.writeFileSync(path.join(dir, 'loops12-stage' + n + '.bin'),
      compile(stages[n - 1].exe, localLimited.source));
  }
  verifyDecoder(true);
  const localRaw = fs.readFileSync(stage2);
  const memory = localRaw.indexOf(Buffer.from('0345d8', 'hex'));
  assert.ok(memory >= 0, 'expected direct RHS local load');
  try {
    for (const bad of [0x00, 0xf9]) {
      const bytes = Buffer.from(localRaw);
      bytes[memory + 2] = bad;
      fs.writeFileSync(stage2, bytes);
      const result = execute('pwsh', ['-NoProfile', '-File', path.join(root, 'check-r14.ps1'),
        '-Directory', dir, '-Limited']);
      assert.notEqual(result.status, 0, 'decoder accepted invalid arithmetic memory displacement');
      assert.match(String(result.stderr), /unsupported, truncated or unguarded instruction/);
    }
  } finally { fs.writeFileSync(stage2, localRaw); }
  verifyDecoder(true);

  // JO must immediately follow the checked memory arithmetic and may target
  // only the single full status-3 trap. Never execute any of these mutations.
  const jo = memory + 3;
  assert.equal(localRaw.subarray(jo, jo + 2).toString('hex'), '0f80');
  assert.equal(jo + 6 + localRaw.readInt32LE(jo + 2), 17);
  assert.equal(localRaw.subarray(17, 26).toString('hex'), 'b90300000041ff5720');
  assert.equal(localRaw[12], 0xe9);
  assert.ok(17 + localRaw.readInt32LE(13) >= 26);
  try {
    for (const [mutate, reason] of [
      [bytes => bytes.writeInt32LE(0 - (jo + 6), jo + 2), /invalid overflow target/],
      [bytes => bytes.writeInt32LE(22 - (jo + 6), jo + 2), /invalid overflow target/],
      [bytes => { bytes[18] = 4; }, /cache instruction requires mutable profile/],
      [bytes => bytes.writeInt32LE(0, 13), /invalid overflow entry target/],
    ]) {
      const bytes = Buffer.from(localRaw);
      mutate(bytes);
      fs.writeFileSync(stage2, bytes);
      const result = execute('pwsh', ['-NoProfile', '-File', path.join(root, 'check-r14.ps1'),
        '-Directory', dir, '-Limited']);
      assert.notEqual(result.status, 0, 'decoder accepted invalid shared overflow control');
      assert.match(String(result.stderr), reason);
    }
  } finally { fs.writeFileSync(stage2, localRaw); }
  verifyDecoder(true);
  // A direct conditional branch and its compare must be one decoded group.
  // Mutations remain inert and must never be packaged or executed.
  const branchLimited = require('./fixtures/compare-branch.json').find(item => item.branchLimited);
  for (const n of [2, 3]) {
    fs.writeFileSync(path.join(dir, 'loops12-stage' + n + '.bin'),
      compile(stages[n - 1].exe, branchLimited.source));
  }
  verifyDecoder(true);
  const branchRaw = fs.readFileSync(stage2);
  const eqBranch = branchRaw.indexOf(Buffer.from('39d00f85', 'hex'));
  const ltBranch = branchRaw.indexOf(Buffer.from('39d00f8d', 'hex'));
  assert.ok(eqBranch >= 0 && ltBranch >= 0, 'expected direct equality and signed compare branches');
  try {
    for (const [mutate, reason] of [
      [bytes => { bytes[eqBranch + 1] = 0xc0; }, /unsupported, truncated or unguarded instruction/],
      [bytes => { bytes[eqBranch + 3] = 0x86; }, /unsupported, truncated or unguarded instruction/],
      [bytes => bytes.writeInt32LE((ltBranch + 2) - (eqBranch + 8), eqBranch + 4), /invalid branch or call target/],
      [bytes => bytes.writeInt32LE((ltBranch + 1) - (eqBranch + 8), eqBranch + 4), /invalid branch or call target/],
    ]) {
      const bytes = Buffer.from(branchRaw);
      mutate(bytes);
      fs.writeFileSync(stage2, bytes);
      const result = execute('pwsh', ['-NoProfile', '-File', path.join(root, 'check-r14.ps1'),
        '-Directory', dir, '-Limited']);
      assert.notEqual(result.status, 0, 'decoder accepted invalid compare branch');
      assert.match(String(result.stderr), reason);
    }
  } finally { fs.writeFileSync(stage2, branchRaw); }
  verifyDecoder(true);
  // Cache declarations and returning services are indivisible. Exact
  // full-width saves/restores cover all three cache registers, including
  // live caches owned by callers, even if the callee has no local caches.
  const cacheLimited = require('./fixtures/register-cache.json').find(item => item.cacheLimited);
  for (const n of [2, 3]) {
    fs.writeFileSync(path.join(dir, 'loops12-stage' + n + '.bin'),
      compile(stages[n - 1].exe, cacheLimited.source));
  }
  verifyDecoder(true);
  const cacheRaw = fs.readFileSync(stage2);
  const wrapper = Buffer.from('5356574156415541ff5700415d415e5f5e5b', 'hex');
  const site = cacheRaw.indexOf(wrapper);
  const declaration = cacheRaw.indexOf(Buffer.from('5389c3', 'hex'));
  const arithmetic = cacheRaw.indexOf(Buffer.from('01f8', 'hex'));
  const branch = cacheRaw.indexOf(Buffer.from('39d00f85', 'hex'));
  assert.ok(site >= 0 && declaration >= 0 && arithmetic >= 0 && branch >= 0,
    'expected cache declaration, checked register arithmetic, guarded service and branch');
  assert.equal(cacheRaw.subarray(arithmetic + 2, arithmetic + 4).toString('hex'), '0f80');
  try {
    for (const [mutate, reason] of [
      [bytes => { bytes[site] = 0x52; }, /unsupported, truncated or unguarded instruction/],
      [bytes => { bytes[site + wrapper.length - 1] = 0x5a; }, /unsupported, truncated or unguarded instruction/],
      [bytes => { bytes[declaration + 2] = 0xc6; }, /unsupported, truncated or unguarded instruction/],
      [bytes => { bytes[arithmetic + 1] = 0xd9; }, /unsupported, truncated or unguarded instruction/],
      [bytes => bytes.writeInt32LE((site + 1) - (branch + 8), branch + 4), /invalid branch or call target/],
      [bytes => bytes.writeInt32LE((declaration + 1) - (branch + 8), branch + 4), /invalid branch or call target/],
    ]) {
      const bytes = Buffer.from(cacheRaw);
      mutate(bytes);
      fs.writeFileSync(stage2, bytes);
      const result = execute('pwsh', ['-NoProfile', '-File', path.join(root, 'check-r14.ps1'),
        '-Directory', dir, '-Limited']);
      assert.notEqual(result.status, 0, 'decoder accepted invalid cache control');
      assert.match(String(result.stderr), reason);
    }
  } finally { fs.writeFileSync(stage2, cacheRaw); }
  verifyDecoder(true);
  // Explicit abort is the historical one-argument service20 form. It
  // has the same exact full save/restore group, although it never returns.
  const abortLimited = require('./fixtures/register-cache.json').find(item => item.cacheAbortLimited);
  for (const n of [2, 3]) {
    fs.writeFileSync(path.join(dir, 'loops12-stage' + n + '.bin'),
      compile(stages[n - 1].exe, abortLimited.source));
  }
  verifyDecoder(true);
  const abortRaw = fs.readFileSync(stage2);
  const abortWrapper = Buffer.from('5356574156415541ff5720415d415e5f5e5b', 'hex');
  const abortSite = abortRaw.indexOf(abortWrapper);
  assert.ok(abortSite >= 0, 'expected full explicit abort wrapper');
  try {
    const bytes = Buffer.from(abortRaw);
    bytes[abortSite + abortWrapper.length - 1] = 0x5a;
    fs.writeFileSync(stage2, bytes);
    const result = execute('pwsh', ['-NoProfile', '-File', path.join(root, 'check-r14.ps1'),
      '-Directory', dir, '-Limited']);
    assert.notEqual(result.status, 0, 'decoder accepted malformed explicit abort wrapper');
    assert.match(String(result.stderr), /unsupported, truncated or unguarded instruction/);
  } finally { fs.writeFileSync(stage2, abortRaw); }
  verifyDecoder(true);
  console.log('Mutable-local total:', total + '/' + total,
    'fixtures, strict decoder, limited wrappers and all inert controls passed');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
