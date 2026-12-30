'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '../..');
const files = [
  'runtime/tensor/index.js', 'runtime/tensor/tensor.js', 'runtime/tensor/README.md',
  'runtime/wav/index.js', 'runtime/wav/cli.js', 'runtime/wav/sum-block.runelle',
  'runtime/wav/README.md'
];
const pins = fs.readFileSync(path.join(__dirname, 'SHA256SUMS.txt'), 'utf8').trimEnd().split('\n');
function verify(base) {
  const rows = files.map(name => {
    const file = path.join(base, name);
    assert(fs.lstatSync(file).isFile());
    return createHash('sha256').update(fs.readFileSync(file)).digest('hex') + '  ' + name;
  });
  assert.deepEqual(rows, pins);
}

test('the offline CPU and PCM examples work from the seven pinned files alone', t => {
  verify(root);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'Runelle library test '));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }));
  const fresh = path.join(tmp, 'fresh copy');
  for (const name of files) {
    const dest = path.join(fresh, name);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(root, name), dest, fs.constants.COPYFILE_EXCL);
  }
  const moved = path.join(tmp, 'moved libraries');
  fs.renameSync(fresh, moved);
  function inventory() {
    const names = fs.readdirSync(moved, {recursive:true}).filter(name =>
      !fs.lstatSync(path.join(moved, name)).isDirectory());
    assert.deepEqual(names.map(name => name.split(path.sep).join('/')).sort(), [...files].sort());
    verify(moved);
  }
  inventory();
  const env = { PATH:tmp, TMP:tmp, TEMP:tmp, TMPDIR:tmp };
  if (process.platform === 'win32') env.WINDIR = env.SystemRoot = process.env.SystemRoot;
  function run(args, input, status=0) {
    const p = spawnSync(process.execPath, ['--permission', '--allow-fs-read=.', '--no-global-search-paths', ...args],
      { cwd:moved, env, input, timeout:15000, maxBuffer:65536 });
    if (p.error) throw p.error;
    assert.equal(p.status, status, String(p.stderr));
    if (status) assert.equal(p.stdout.length, 0);
    return p;
  }
  const example = `
    const {Tensor, scaledDotProductAttention} = require('./runtime/tensor');
    const q = Tensor.ones([1,3,1]);
    const v = Tensor.from([3,9,15], [1,3,1]);
    console.log(JSON.stringify(scaledDotProductAttention(q,q,v,{causal:true,maxFuel:36}).toArray()));
  `;
  assert.equal(String(run(['-e', example]).stdout).trim(), '[3,6,9]');
  const cli = 'runtime/wav/cli.js';
  for (const [hex, profile] of [['0080ffff00000100ff7f', ''], ['0080ff7f0000ffff', '48000-stereo']]) {
    const raw = Buffer.from(hex, 'hex');
    const args = mode => profile ? [cli, mode+'-pcm16', profile] : [cli, mode];
    const wav = run(args('encode'), raw).stdout;
    assert.equal(wav.length, 44 + raw.length);
    const decoded = run(args('decode'), wav).stdout;
    assert.deepEqual(decoded, raw);
    if (!profile) {
      // Only the source example needs a separate trusted interpreter.
      const data = path.join(tmp, 'decoded block.pcm');
      fs.writeFileSync(data, decoded, {flag:'wx'});
      const cliArgs = ['--allow-fs-read='+root, '--allow-fs-read='+data,
        path.join(root,'cli.js'), 'run', 'runtime/wav/sum-block.runelle', data];
      assert.equal(String(run(cliArgs).stdout).trim(), '-1');
    }
    assert.match(String(run([cli, 'decode-pcm16', '44100-mono'], wav, 1).stderr), /^UnsupportedFormat\r?\n$/);
  }
  inventory();
  // Verify tamper and omission detection without executing a modified payload.
  const entry = path.join(moved, cli);
  fs.appendFileSync(entry, '\n');
  assert.throws(() => verify(moved), assert.AssertionError);
  fs.unlinkSync(entry);
  assert.throws(() => verify(moved), {code:'ENOENT'});
});
